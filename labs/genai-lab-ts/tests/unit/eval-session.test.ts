import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { CallFailedError, type CallFailureReason, type ModelObject } from "@/lib/ai/basics";
import { EvalSetError } from "@/lib/ai/eval-cases";
import { type CaseResult, EvalCallFailedError, type EvalReport } from "@/lib/ai/eval-run";
import type { ScoredCase } from "@/lib/ai/eval-score";
import {
  ExtractConfigError,
  type ExtractFailureReason,
  type ExtractViolation,
  type Task,
} from "@/lib/ai/extract-task";
import { type ModelEnvName, type SelectedModel, selectModel } from "@/lib/ai/model";
import { MODEL_ALLOWLIST } from "@/lib/ai/model-allowlist";
import { type EvalSessionDeps, runEvalSession } from "../../scripts/eval-session.ts";

/**
 * Behavior of `scripts/eval-session.ts`. The session takes the model
 * choice, the evaluation and the two output lines as arguments, so a fake of each is enough: no model call, no
 * Ollama, no cloud provider, no network. The model object of a choice is a `MockLanguageModelV4` that is never
 * called. Model IDs come from MODEL_ALLOWLIST, never typed here. The expected lines are written out from plan
 * C4 and the stage 6 guidance, not computed from the implementation.
 *
 * Threat scope: the leak checks stop an ordinary change from printing the message,
 * the cause or the value of an error. They do not try to stop a rewrite written to evade them.
 */

const PER_TEST_TIMEOUT = { timeout: 1000 } as const;

// Markers that no other value contains: each one travels through a place that must not be printed.
const MESSAGE_MARKER = "MESSAGE_MARKER_5a1c";
const CAUSE_MARKER = "CAUSE_MARKER_e07b";

function ollamaChoice(): SelectedModel {
  return {
    provider: "ollama",
    modelId: MODEL_ALLOWLIST.ollama[0],
    model: new MockLanguageModelV4(),
  };
}

function openaiChoice(): SelectedModel {
  return {
    provider: "openai",
    modelId: MODEL_ALLOWLIST.openai[0],
    model: new MockLanguageModelV4(),
  };
}

/** The two lines that stage 6 shows before any call. */
function choiceLines(selected: SelectedModel): string[] {
  return [`provider: ${selected.provider}`, `model: ${selected.modelId}`];
}

type Priority = Task["priority"];

/** What a scored case saw, as `[expected, actual]` pairs. An omitted rule passes. */
interface Seen {
  readonly priority?: readonly [Priority, Priority];
  readonly dueDate?: readonly [string | null, string | null];
  readonly missingWords?: number;
}

function scored(caseId: string, seen: Seen = {}): CaseResult {
  const [priority, actualPriority] = seen.priority ?? ["high", "high"];
  const [dueDate, actualDueDate] = seen.dueDate ?? ["2026-12-11", "2026-12-11"];
  const missingWords = seen.missingWords ?? 0;
  const rules: ScoredCase["rules"] = [
    {
      rule: "priority-match",
      passed: priority === actualPriority,
      expected: priority,
      actual: actualPriority,
    },
    {
      rule: "due-date-match",
      passed: dueDate === actualDueDate,
      expected: dueDate,
      actual: actualDueDate,
    },
    { rule: "title-words", passed: missingWords === 0, missingWords },
  ];
  return {
    kind: "scored",
    caseId,
    passed: rules.every((rule) => rule.passed),
    rules,
    usage: { inputTokens: 3, outputTokens: 5 },
  };
}

function notATask(
  caseId: string,
  reason: ExtractFailureReason,
  violations: readonly ExtractViolation[] = [],
): CaseResult {
  return { kind: "not-a-task", caseId, passed: false, reason, violations };
}

function reportOf(results: readonly CaseResult[]): EvalReport {
  const passedCount = results.filter((result) => result.passed).length;
  return {
    results,
    passedCount,
    caseCount: results.length,
    passRate: passedCount / results.length,
    usage: { inputTokens: 1234, outputTokens: 456 },
  };
}

/** A report in which the first `passed` of `total` cases passed. */
function reportWith(passed: number, total: number): EvalReport {
  return reportOf(
    Array.from({ length: total }, (_, position) =>
      position < passed
        ? scored(`case-${position}`)
        : scored(`case-${position}`, { missingWords: 1 }),
    ),
  );
}

/** Fake dependencies that record the output lines and the calls of `evaluate`, in the order they happen. */
function harness({
  select = ollamaChoice,
  evaluate = async () => reportWith(1, 1),
}: {
  readonly select?: () => SelectedModel;
  readonly evaluate?: () => Promise<EvalReport>;
} = {}) {
  const events: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const evaluated: ModelObject[] = [];
  const deps: EvalSessionDeps = {
    select,
    evaluate: (model) => {
      events.push("evaluate");
      evaluated.push(model);
      return evaluate();
    },
    out: (line) => {
      events.push(`out: ${line}`);
      out.push(line);
    },
    err: (line) => {
      events.push(`err: ${line}`);
      err.push(line);
    },
  };
  return { deps, events, out, err, evaluated };
}

/** An evaluation that rejects with `thrown`, whatever kind of value it is. */
function rejectingWith(thrown: unknown): () => Promise<EvalReport> {
  return () => Promise.reject(thrown);
}

describe("the choice is shown before the evaluation (4.1)", PER_TEST_TIMEOUT, () => {
  it("prints the provider and the model ID, then evaluates the chosen model once", async () => {
    const selected = ollamaChoice();
    const { deps, events, evaluated } = harness({ select: () => selected });

    await runEvalSession(deps);

    expect(events.slice(0, 3), "the first three things that happen").toEqual([
      `out: provider: ollama`,
      `out: model: ${MODEL_ALLOWLIST.ollama[0]}`,
      "evaluate",
    ]);
    expect(evaluated, "the calls of evaluate").toHaveLength(1);
    expect(evaluated[0], "the model that is evaluated").toBe(selected.model);
  });
});

describe("the lines of a finished run (4.2)", PER_TEST_TIMEOUT, () => {
  it("prints one line for each case in order, then the totals and the usage", async () => {
    const selected = ollamaChoice();
    const report = reportOf([
      scored("quote-by-friday"),
      scored("dentist-tomorrow", { dueDate: ["2026-12-11", "2026-12-12"] }),
      scored("groceries-today"),
      scored("report-on-date", { priority: ["high", "medium"], missingWords: 1 }),
      scored("invoice-on-date"),
      notATask("water-plants-no-date", "schema-mismatch", ["dueDate"]),
      scored("read-book-no-date"),
      scored("backup-urgent-no-date"),
    ]);
    const { deps, out, err } = harness({ select: () => selected, evaluate: async () => report });

    const code = await runEvalSession(deps);

    expect(out, "the standard output lines").toEqual([
      ...choiceLines(selected),
      "PASS quote-by-friday",
      "FAIL dentist-tomorrow: due-date-match (expected 2026-12-11, actual 2026-12-12)",
      "PASS groceries-today",
      "FAIL report-on-date: priority-match (expected high, actual medium), title-words",
      "PASS invoice-on-date",
      "FAIL water-plants-no-date: not a task (schema-mismatch: dueDate)",
      "PASS read-book-no-date",
      "PASS backup-urgent-no-date",
      // 5 of 8 is 62.5%, which rounds to 63.
      "passed: 5/8 (63%)",
      "inputTokens: 1234",
      "outputTokens: 456",
    ]);
    expect(err, "the standard error lines").toEqual([]);
    expect(code, "the exit code").toBe(0);
  });

  it.each([
    {
      name: "a date where none was expected",
      result: scored("a-case", { dueDate: [null, "2026-12-12"] }),
      line: "FAIL a-case: due-date-match (expected none, actual 2026-12-12)",
    },
    {
      name: "no date where one was expected",
      result: scored("a-case", { dueDate: ["2026-12-08", null] }),
      line: "FAIL a-case: due-date-match (expected 2026-12-08, actual none)",
    },
    {
      name: "the title words alone",
      result: scored("a-case", { missingWords: 2 }),
      line: "FAIL a-case: title-words",
    },
    {
      name: "all three rules",
      result: scored("a-case", {
        priority: ["low", "high"],
        dueDate: ["2027-01-15", null],
        missingWords: 1,
      }),
      line: "FAIL a-case: priority-match (expected low, actual high), due-date-match (expected 2027-01-15, actual none), title-words",
    },
    {
      name: "a reply that does not match in several fields",
      result: notATask("a-case", "schema-mismatch", ["title", "extra-field"]),
      line: "FAIL a-case: not a task (schema-mismatch: title, extra-field)",
    },
    {
      name: "a reply that cannot be read",
      result: notATask("a-case", "unparsable"),
      line: "FAIL a-case: not a task (unparsable)",
    },
  ])("describes the failed case: $name", async ({ result, line }) => {
    const { deps, out } = harness({ evaluate: async () => reportOf([result]) });

    await runEvalSession(deps);

    // The two choice lines come first, then the one case.
    expect(out[2]).toBe(line);
  });

  it.each([
    { passed: 1, total: 3, line: "passed: 1/3 (33%)" },
    { passed: 2, total: 3, line: "passed: 2/3 (67%)" },
    { passed: 8, total: 8, line: "passed: 8/8 (100%)" },
  ])("rounds the pass rate of $passed of $total", async ({ passed, total, line }) => {
    const { deps, out } = harness({ evaluate: async () => reportWith(passed, total) });

    await runEvalSession(deps);

    expect(out.at(-3)).toBe(line);
  });
});

describe("the pass rate does not change the exit code (4.3)", PER_TEST_TIMEOUT, () => {
  it.each([
    { passed: 0, line: "passed: 0/8 (0%)" },
    { passed: 7, line: "passed: 7/8 (88%)" },
    { passed: 8, line: "passed: 8/8 (100%)" },
  ])("returns 0 when $passed of 8 cases passed", async ({ passed, line }) => {
    const { deps, out, err } = harness({ evaluate: async () => reportWith(passed, 8) });

    const code = await runEvalSession(deps);

    expect(code, "the exit code").toBe(0);
    expect(out.at(-3), "the total line").toBe(line);
    expect(err, "the standard error lines").toEqual([]);
  });
});

describe("invalid model settings (4.4)", PER_TEST_TIMEOUT, () => {
  it("prints the fixed message of stage 6 and returns 1 without evaluating", async () => {
    const select = () =>
      selectModel((name: ModelEnvName) =>
        name === "AI_PROVIDER" ? "no-such-provider" : undefined,
      );
    // The message that `selectModel` gives for these values; the session must show exactly that.
    let expectedMessage = "";
    try {
      select();
    } catch (error) {
      expectedMessage = error instanceof Error ? error.message : "";
    }
    expect(expectedMessage, "the message of the invalid settings").toContain("AI_PROVIDER");
    const { deps, out, err, evaluated } = harness({ select });

    const code = await runEvalSession(deps);

    expect(evaluated, "the calls of evaluate").toEqual([]);
    expect(code, "the exit code").toBe(1);
    expect(err, "the standard error lines").toEqual([expectedMessage]);
    expect(out, "the standard output lines").toEqual([]);
  });
});

describe("an unusable eval set", PER_TEST_TIMEOUT, () => {
  it("prints the message of the error, which names cases and fields only, and returns 1", async () => {
    const selected = ollamaChoice();
    const { deps, out, err } = harness({
      select: () => selected,
      evaluate: rejectingWith(
        new EvalSetError([
          { caseLabel: "quote-by-friday", field: "text" },
          { caseLabel: "#1", field: "id" },
        ]),
      ),
    });

    const code = await runEvalSession(deps);

    expect(err, "the standard error lines").toEqual([
      "The eval set is invalid: quote-by-friday:text, #1:id",
    ]);
    expect(out, "the standard output lines").toEqual(choiceLines(selected));
    expect(code, "the exit code").toBe(1);
  });
});

/** The error of `runEval` for a call that failed. `statusCode` is `undefined` when no response came back. */
function callFailure(
  statusCode: number | undefined,
  attempts: number,
  reason: CallFailureReason,
): EvalCallFailedError {
  const cause =
    statusCode === undefined
      ? new Error(CAUSE_MARKER)
      : new APICallError({
          message: MESSAGE_MARKER,
          url: "https://provider.invalid/v1",
          requestBodyValues: { prompt: CAUSE_MARKER },
          statusCode,
        });
  return new EvalCallFailedError("report-on-date", new CallFailedError(reason, attempts, cause));
}

describe("a failed model call (4.5)", PER_TEST_TIMEOUT, () => {
  it.each([
    {
      name: "Ollama cannot be reached",
      choice: ollamaChoice,
      error: callFailure(undefined, 3, "retries-exhausted"),
      lines: [
        "Could not connect to Ollama.",
        "Start it (open the Ollama app, or run `ollama serve`), then pull the model:",
        `  ollama pull ${MODEL_ALLOWLIST.ollama[0]}`,
      ],
    },
    {
      name: "Ollama has not pulled the model",
      choice: ollamaChoice,
      error: callFailure(404, 1, "not-retryable"),
      lines: [
        "Ollama is running, but the model is not pulled yet. Pull it:",
        `  ollama pull ${MODEL_ALLOWLIST.ollama[0]}`,
      ],
    },
    {
      name: "a cloud provider refuses the key",
      choice: openaiChoice,
      error: callFailure(401, 1, "not-retryable"),
      lines: ["openai refused the API key. Check OPENAI_API_KEY in .env.local."],
    },
    {
      name: "Ollama answers with another status",
      choice: ollamaChoice,
      error: callFailure(500, 1, "not-retryable"),
      lines: ["The call failed at case report-on-date: not-retryable after 1 attempt(s)"],
    },
    {
      name: "a cloud provider stays busy",
      choice: openaiChoice,
      error: callFailure(429, 3, "retries-exhausted"),
      lines: ["The call failed at case report-on-date: retries-exhausted after 3 attempt(s)"],
    },
  ])("prints the help or the general line and returns 1: $name", async (row) => {
    const selected = row.choice();
    const { deps, out, err } = harness({
      select: () => selected,
      evaluate: rejectingWith(row.error),
    });

    const code = await runEvalSession(deps);

    expect(err, "the standard error lines").toEqual(row.lines);
    expect(out, "the standard output lines").toEqual(choiceLines(selected));
    expect(code, "the exit code").toBe(1);
  });
});

describe("any other error", PER_TEST_TIMEOUT, () => {
  it.each([
    { name: "a TypeError", thrown: new TypeError("broken"), shown: "TypeError" },
    {
      name: "an error of the extraction",
      thrown: new ExtractConfigError("referenceDate", "a date"),
      shown: "ExtractConfigError",
    },
    { name: "a string", thrown: "broken", shown: "string" },
    { name: "a plain object", thrown: { message: "broken" }, shown: "object" },
    { name: "nothing", thrown: undefined, shown: "undefined" },
  ])("prints the name or the type of $name and returns 1", async ({ thrown, shown }) => {
    const selected = ollamaChoice();
    const { deps, out, err } = harness({
      select: () => selected,
      evaluate: rejectingWith(thrown),
    });

    const code = await runEvalSession(deps);

    expect(err, "the standard error lines").toEqual([`Unexpected error: ${shown}`]);
    expect(out, "the standard output lines").toEqual(choiceLines(selected));
    expect(code, "the exit code").toBe(1);
  });

  it("treats a failure of the model choice that is not a settings problem the same way", async () => {
    const { deps, out, err, evaluated } = harness({
      select: () => {
        throw new RangeError(MESSAGE_MARKER, { cause: new Error(CAUSE_MARKER) });
      },
    });

    const code = await runEvalSession(deps);

    expect(err, "the standard error lines").toEqual(["Unexpected error: RangeError"]);
    expect(out, "the standard output lines").toEqual([]);
    expect(evaluated, "the calls of evaluate").toEqual([]);
    expect(code, "the exit code").toBe(1);
  });
});

describe("what an error holds is not printed (4.6, 9.5)", PER_TEST_TIMEOUT, () => {
  it.each([
    {
      name: "the message and the cause of an error",
      thrown: new Error(MESSAGE_MARKER, { cause: new Error(CAUSE_MARKER) }),
      shown: "Error",
    },
    { name: "a thrown string", thrown: MESSAGE_MARKER, shown: "string" },
    {
      name: "a thrown object",
      thrown: { message: MESSAGE_MARKER, cause: CAUSE_MARKER },
      shown: "object",
    },
  ])("keeps $name out of every line", async ({ thrown, shown }) => {
    const { deps, out, err } = harness({ evaluate: rejectingWith(thrown) });

    await runEvalSession(deps);

    const printed = [...out, ...err].join("\n");
    expect(printed, "the message").not.toContain(MESSAGE_MARKER);
    expect(printed, "the cause").not.toContain(CAUSE_MARKER);
    expect(err, "the standard error lines").toEqual([`Unexpected error: ${shown}`]);
  });
});
