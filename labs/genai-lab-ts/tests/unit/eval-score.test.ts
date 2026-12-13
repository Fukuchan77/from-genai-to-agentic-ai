import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import type { EvalCase } from "@/lib/ai/eval-cases";
import { RULE_NAMES, type RuleName, type ScoredCase, scoreTask } from "@/lib/ai/eval-score";
import type { Task } from "@/lib/ai/extract-task";

/**
 * Acceptance tests of the scoring rules (ADR 7-7): each rule with an
 * input that passes and one that fails, the verdict of the case, and what the result may not hold. No model
 * is involved. Every `describe` has a 1000 ms timeout per test.
 */

const PER_TEST_TIMEOUT = { timeout: 1000 } as const;

/** A task that passes every rule of `evalCase()`. */
function task(overrides: Partial<Task> = {}): Task {
  return {
    title: "Send the quote to the new client",
    priority: "high",
    dueDate: "2026-12-11",
    ...overrides,
  };
}

function evalCase(expected: Partial<EvalCase["expected"]> = {}): EvalCase {
  return {
    id: "quote-by-friday",
    text: "Send the quote to the new client by Friday. It is urgent.",
    referenceDate: "2026-12-07",
    expected: {
      priority: "high",
      dueDate: "2026-12-11",
      titleWords: ["quote", "client"],
      ...expected,
    },
  };
}

function ruleOf(scored: ScoredCase, name: RuleName) {
  return scored.rules.find((result) => result.rule === name);
}

function deepFreeze<Value>(value: Value): Value {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("scoreTask: the result (1.1)", PER_TEST_TIMEOUT, () => {
  it("names the three rules in a fixed order", () => {
    expect(RULE_NAMES).toEqual(["priority-match", "due-date-match", "title-words"]);
  });

  it("reports the case, its verdict and the three rules of a task that passes", () => {
    expect(scoreTask(task(), evalCase())).toEqual({
      caseId: "quote-by-friday",
      passed: true,
      rules: [
        { rule: "priority-match", passed: true, expected: "high", actual: "high" },
        { rule: "due-date-match", passed: true, expected: "2026-12-11", actual: "2026-12-11" },
        { rule: "title-words", passed: true, missingWords: 0 },
      ],
    });
  });

  it("keeps the expected and the actual values apart in a task that fails every rule", () => {
    const wrong = task({ title: "Water the plants", priority: "low", dueDate: null });

    expect(scoreTask(wrong, evalCase())).toEqual({
      caseId: "quote-by-friday",
      passed: false,
      rules: [
        { rule: "priority-match", passed: false, expected: "high", actual: "low" },
        { rule: "due-date-match", passed: false, expected: "2026-12-11", actual: null },
        { rule: "title-words", passed: false, missingWords: 2 },
      ],
    });
  });
});

describe("scoreTask: the priority rule (1.2)", PER_TEST_TIMEOUT, () => {
  it.each(["low", "medium", "high"] as const)("passes the expected priority %s", (priority) => {
    const scored = scoreTask(task({ priority }), evalCase({ priority }));

    expect(ruleOf(scored, "priority-match")).toEqual({
      rule: "priority-match",
      passed: true,
      expected: priority,
      actual: priority,
    });
  });

  it.each([
    ["low", "medium"],
    ["low", "high"],
    ["medium", "low"],
    ["medium", "high"],
    ["high", "low"],
    ["high", "medium"],
  ] as const)("fails when %s is expected and the task says %s", (expected, actual) => {
    const scored = scoreTask(task({ priority: actual }), evalCase({ priority: expected }));

    expect(ruleOf(scored, "priority-match")).toEqual({
      rule: "priority-match",
      passed: false,
      expected,
      actual,
    });
  });
});

describe("scoreTask: the due date rule (1.3, 1.4)", PER_TEST_TIMEOUT, () => {
  it.each([
    { name: "the same date", expected: "2026-12-11", actual: "2026-12-11", passed: true },
    { name: "no date on both sides", expected: null, actual: null, passed: true },
    { name: "another date", expected: "2026-12-11", actual: "2026-12-12", passed: false },
    { name: "a date where none is expected", expected: null, actual: "2026-12-11", passed: false },
    { name: "no date where one is expected", expected: "2026-12-11", actual: null, passed: false },
  ])("judges $name", ({ expected, actual, passed }) => {
    const scored = scoreTask(task({ dueDate: actual }), evalCase({ dueDate: expected }));

    expect(ruleOf(scored, "due-date-match")).toEqual({
      rule: "due-date-match",
      passed,
      expected,
      actual,
    });
  });
});

describe("scoreTask: the title rule (1.5, 1.6)", PER_TEST_TIMEOUT, () => {
  function titleRule(title: string, titleWords: readonly string[]) {
    return ruleOf(scoreTask(task({ title }), evalCase({ titleWords })), "title-words");
  }

  const PASSED = { rule: "title-words", passed: true, missingWords: 0 };

  function failedWith(missingWords: number) {
    return { rule: "title-words", passed: false, missingWords };
  }

  it("passes a title that has every word, in any order", () => {
    expect(titleRule("Client needs a quote", ["quote", "client"])).toEqual(PASSED);
  });

  it("ignores capitals in the title", () => {
    expect(titleRule("SEND THE QUOTE TO THE Client", ["quote", "client"])).toEqual(PASSED);
  });

  it("ignores capitals in the words of the case", () => {
    expect(titleRule("send the quote to the client", ["Quote", "CLIENT"])).toEqual(PASSED);
  });

  // Models change the form of a word, so a word counts inside a longer one (ADR 7-7).
  it("finds a word inside a longer word", () => {
    expect(titleRule("Send the quotes to the clients", ["quote", "client"])).toEqual(PASSED);
  });

  it("fails a title that lacks one of the words", () => {
    expect(titleRule("Send the quote", ["quote", "client"])).toEqual(failedWith(1));
  });

  it("counts each word that is missing", () => {
    expect(titleRule("Send the quote", ["quote", "client", "friday"])).toEqual(failedWith(2));
  });

  it("counts all the words of a title that has none of them", () => {
    expect(titleRule("Water the plants", ["quote", "client", "friday"])).toEqual(failedWith(3));
  });
});

describe("scoreTask: the verdict of the case (1.7)", PER_TEST_TIMEOUT, () => {
  // The all-pass verdict is in "the result". Here exactly one rule fails and the other two pass.
  it.each([
    { rule: "priority-match", wrong: { priority: "low" }, rules: [false, true, true] },
    { rule: "due-date-match", wrong: { dueDate: null }, rules: [true, false, true] },
    { rule: "title-words", wrong: { title: "Send the quote" }, rules: [true, true, false] },
  ] as const)("fails the case when only $rule fails", ({ wrong, rules }) => {
    const scored = scoreTask(task(wrong), evalCase());

    expect(scored.rules.map((result) => result.passed)).toEqual(rules);
    expect(scored.passed).toBe(false);
  });
});

describe("scoreTask: the same result and untouched inputs (1.8)", PER_TEST_TIMEOUT, () => {
  it("returns the same result for the same input", () => {
    const input = task({ title: "Send the QUOTE" });
    const against = evalCase();

    const first = scoreTask(input, against);
    const second = scoreTask(input, against);

    expect(second).toEqual(first);
  });

  // A write to a frozen object throws, even a write of the value it already has.
  it("does not write to the task or the case", () => {
    const input = deepFreeze(task({ title: "Send the QUOTE" }));
    const against = deepFreeze(evalCase({ titleWords: ["Quote", "client"] }));

    expect(() => scoreTask(input, against)).not.toThrow();
  });
});

describe("scoreTask: no title, word or sentence in the result (1.9, 9.5)", PER_TEST_TIMEOUT, () => {
  // One marker per thing that may not be copied: the title, the sentence, a word found and a word missed.
  const TITLE_MARKER = "TITLE-MARKER-3b7a";
  const TEXT_MARKER = "TEXT-MARKER-91cd";
  const FOUND_WORD = "FOUND-WORD-MARKER-5e02";
  const MISSING_WORD = "MISSING-WORD-MARKER-c8f4";
  const MARKERS = [TITLE_MARKER, TEXT_MARKER, FOUND_WORD, MISSING_WORD];

  it.each([
    { verdict: "passes", titleWords: [FOUND_WORD], passed: true, missingWords: 0 },
    { verdict: "fails", titleWords: [FOUND_WORD, MISSING_WORD], passed: false, missingWords: 1 },
  ])("holds only the allowed values when the title rule $verdict", (row) => {
    const input = task({ title: `${TITLE_MARKER} ${FOUND_WORD}` });
    const against = { ...evalCase({ titleWords: row.titleWords }), text: TEXT_MARKER };

    const scored = scoreTask(input, against);

    // inspect also reaches what JSON.stringify and toEqual skip (hidden keys, getters). Both texts are
    // compared without regard to capitals, so that a lowercased copy of a title is found as well.
    const everything = [
      JSON.stringify(scored),
      inspect(scored, { depth: null, showHidden: true, getters: true }),
    ]
      .join("\n")
      .toLowerCase();
    for (const marker of MARKERS) {
      expect(everything).not.toContain(marker.toLowerCase());
    }
    expect(scored).toEqual({
      caseId: "quote-by-friday",
      passed: row.passed,
      rules: [
        { rule: "priority-match", passed: true, expected: "high", actual: "high" },
        { rule: "due-date-match", passed: true, expected: "2026-12-11", actual: "2026-12-11" },
        { rule: "title-words", passed: row.passed, missingWords: row.missingWords },
      ],
    });
  });
});
