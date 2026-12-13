import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
  EVAL_CASES,
  EvalSetError,
  type EvalSetField,
  type EvalSetIssue,
  parseEvalSet,
} from "@/lib/ai/eval-cases";

/**
 * Acceptance tests of the eval set: the properties of the committed
 * cases, and what `parseEvalSet` rejects. No model is involved. Every `describe` has a 1000 ms timeout per
 * test.
 */

const PER_TEST_TIMEOUT = { timeout: 1000 } as const;

/** The words that state a due date relative to the reference date. */
const RELATIVE_DATE_WORDS =
  /\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;

/**
 * A real calendar date written as `YYYY-MM-DD`, checked without the schema under test: a day that does not
 * exist either does not parse or comes back as another day. Only the given string is read, not the clock.
 */
function isRealDate(value: string): boolean {
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** A valid raw case. `overrides` replaces keys of the case, `expected` replaces keys of `expected`. */
function rawCase(overrides: Record<string, unknown> = {}, expected: Record<string, unknown> = {}) {
  return {
    id: "first-case",
    text: "  Send the quote by Friday. It is urgent.  ",
    referenceDate: "2026-12-07",
    expected: { priority: "high", dueDate: "2026-12-11", titleWords: ["quote"], ...expected },
    ...overrides,
  };
}

/** A second valid case with another ID and a `null` due date. */
function otherCase(overrides: Record<string, unknown> = {}) {
  return rawCase({ id: "second-case", ...overrides }, { dueDate: null });
}

function without(object: object, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(object).filter(([name]) => name !== key));
}

function issue(caseLabel: string, field: EvalSetField): EvalSetIssue {
  return { caseLabel, field };
}

function rejectionOf(raw: unknown): EvalSetError {
  try {
    parseEvalSet(raw);
  } catch (error) {
    if (error instanceof EvalSetError) return error;
    throw error;
  }
  throw new Error("parseEvalSet accepted the set");
}

describe("the committed eval set (2.1 to 2.4)", PER_TEST_TIMEOUT, () => {
  it("passes its own validation", () => {
    expect(parseEvalSet(EVAL_CASES)).toEqual(EVAL_CASES);
  });

  it("holds 6 to 10 cases", () => {
    const { length } = parseEvalSet(EVAL_CASES);

    expect(length).toBeGreaterThanOrEqual(6);
    expect(length).toBeLessThanOrEqual(10);
  });

  it.each(["low", "medium", "high"])("expects the priority %s in at least one case", (priority) => {
    const priorities = parseEvalSet(EVAL_CASES).map((evalCase) => evalCase.expected.priority);

    expect(priorities).toContain(priority);
  });

  it("expects a due date in at least one case and no due date in at least one", () => {
    const dueDates = parseEvalSet(EVAL_CASES).map((evalCase) => evalCase.expected.dueDate);

    expect(dueDates.filter((dueDate) => dueDate === null)).not.toHaveLength(0);
    expect(dueDates.filter((dueDate) => dueDate !== null)).not.toHaveLength(0);
  });

  it("states at least one expected due date relative to the reference date", () => {
    const relative = parseEvalSet(EVAL_CASES).filter(
      (evalCase) => evalCase.expected.dueDate !== null && RELATIVE_DATE_WORDS.test(evalCase.text),
    );

    expect(relative).not.toHaveLength(0);
  });

  it("gives every case its own ID", () => {
    const ids = parseEvalSet(EVAL_CASES).map((evalCase) => evalCase.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives every case a reference date that exists", () => {
    const unreal = parseEvalSet(EVAL_CASES)
      .map((evalCase) => evalCase.referenceDate)
      .filter((date) => !isRealDate(date));

    expect(unreal).toEqual([]);
  });
});

describe("parseEvalSet: accepted sets (2.5)", PER_TEST_TIMEOUT, () => {
  it("returns the cases as they are written", () => {
    const set = [rawCase(), otherCase()];

    expect(parseEvalSet(set)).toEqual([rawCase(), otherCase()]);
  });

  // The 6 to 10 cases are a property of the committed set, not a rule of the schema: a learner can add cases.
  it.each([1, 11])("accepts a set whatever its size: %i", (size) => {
    const set = Array.from({ length: size }, (_, index) => rawCase({ id: `case-${index}` }));

    expect(parseEvalSet(set)).toHaveLength(size);
  });
});

interface Rejection {
  readonly condition: string;
  readonly raw: unknown;
  readonly issues: readonly EvalSetIssue[];
}

/** One broken thing per set. The valid case in front shows that positions are counted from 0. */
function secondCaseWith(
  condition: string,
  broken: unknown,
  label: string,
  field: EvalSetField,
): Rejection {
  return { condition, raw: [rawCase(), broken], issues: [issue(label, field)] };
}

const REJECTED_SETS: readonly Rejection[] = [
  { condition: "an object instead of an array", raw: {}, issues: [issue("set", "shape")] },
  { condition: "null instead of an array", raw: null, issues: [issue("set", "shape")] },
  { condition: "an empty set", raw: [], issues: [issue("set", "shape")] },
];

const REJECTED_CASES: readonly Rejection[] = [
  secondCaseWith("a case that is not an object", 42, "#1", "shape"),
  secondCaseWith("a missing id", without(otherCase(), "id"), "#1", "id"),
  secondCaseWith("a missing text", without(otherCase(), "text"), "second-case", "text"),
  secondCaseWith(
    "a missing referenceDate",
    without(otherCase(), "referenceDate"),
    "second-case",
    "referenceDate",
  ),
  secondCaseWith("a missing expected", without(otherCase(), "expected"), "second-case", "shape"),
  secondCaseWith(
    "an expected that is not an object",
    otherCase({ expected: "high" }),
    "second-case",
    "shape",
  ),
  secondCaseWith(
    "a missing expected.priority",
    otherCase({ expected: without(rawCase().expected, "priority") }),
    "second-case",
    "expected.priority",
  ),
  secondCaseWith(
    "a missing expected.dueDate",
    otherCase({ expected: without(rawCase().expected, "dueDate") }),
    "second-case",
    "expected.dueDate",
  ),
  secondCaseWith(
    "a missing expected.titleWords",
    otherCase({ expected: without(rawCase().expected, "titleWords") }),
    "second-case",
    "expected.titleWords",
  ),
  secondCaseWith(
    "an unknown key in the case",
    otherCase({ note: "x" }),
    "second-case",
    "extra-field",
  ),
  secondCaseWith(
    "an unknown key in expected",
    otherCase({ expected: { ...rawCase().expected, title: "x" } }),
    "second-case",
    "extra-field",
  ),
  secondCaseWith("an empty text", otherCase({ text: "" }), "second-case", "text"),
  secondCaseWith("a text of whitespace only", otherCase({ text: " \n\t " }), "second-case", "text"),
  secondCaseWith(
    "a reference date that does not exist",
    otherCase({ referenceDate: "2026-02-30" }),
    "second-case",
    "referenceDate",
  ),
  secondCaseWith(
    "a reference date that is not YYYY-MM-DD",
    otherCase({ referenceDate: "2026/12/07" }),
    "second-case",
    "referenceDate",
  ),
  secondCaseWith(
    "an expected due date that does not exist",
    otherCase({ expected: { ...rawCase().expected, dueDate: "2026-02-30" } }),
    "second-case",
    "expected.dueDate",
  ),
  secondCaseWith(
    "an unknown priority",
    otherCase({ expected: { ...rawCase().expected, priority: "urgent" } }),
    "second-case",
    "expected.priority",
  ),
  secondCaseWith(
    "no title words",
    otherCase({ expected: { ...rawCase().expected, titleWords: [] } }),
    "second-case",
    "expected.titleWords",
  ),
  secondCaseWith(
    "an empty title word",
    otherCase({ expected: { ...rawCase().expected, titleWords: [""] } }),
    "second-case",
    "expected.titleWords",
  ),
  secondCaseWith(
    "a title word with a space in it",
    otherCase({ expected: { ...rawCase().expected, titleWords: ["tax return"] } }),
    "second-case",
    "expected.titleWords",
  ),
  secondCaseWith(
    "a title word with surrounding space",
    otherCase({ expected: { ...rawCase().expected, titleWords: [" quote"] } }),
    "second-case",
    "expected.titleWords",
  ),
];

const ILL_FORMED_IDS: readonly unknown[] = [
  "",
  "Quote",
  "quote by friday",
  "quote_friday",
  "-quote",
  "quote-",
  "quote--friday",
  42,
];

describe("parseEvalSet: rejected sets (2.5, 2.6)", PER_TEST_TIMEOUT, () => {
  it.each([...REJECTED_SETS, ...REJECTED_CASES])("rejects $condition", ({ raw, issues }) => {
    expect(rejectionOf(raw).issues).toEqual(issues);
  });

  it.each(ILL_FORMED_IDS)("labels a case whose id is %j by its position", (id) => {
    expect(rejectionOf([rawCase(), otherCase({ id })]).issues).toEqual([issue("#1", "id")]);
  });

  it("uses the position for every issue of a case without a well-formed id", () => {
    const raw = [rawCase({ id: "Not An Id", text: " " })];

    expect(rejectionOf(raw).issues).toEqual([issue("#0", "id"), issue("#0", "text")]);
  });

  it("is an EvalSetError whose message lists the labels and fields, with no cause", () => {
    const error = rejectionOf([rawCase({ text: " ", referenceDate: "2026-02-30" })]);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("EvalSetError");
    expect(error.message).toBe(
      "The eval set is invalid: first-case:text, first-case:referenceDate",
    );
    expect(error.cause).toBeUndefined();
  });
});

describe("parseEvalSet: duplicate IDs and the order of issues (2.4, 2.5)", PER_TEST_TIMEOUT, () => {
  it("rejects a repeated ID", () => {
    expect(rejectionOf([rawCase(), rawCase()]).issues).toEqual([issue("first-case", "id")]);
  });

  it("reports the second and later cases of a repeated ID, each at its own place in the set", () => {
    const raw = [rawCase(), otherCase({ referenceDate: "2026-02-30" }), rawCase(), rawCase()];

    expect(rejectionOf(raw).issues).toEqual([
      issue("second-case", "referenceDate"),
      issue("first-case", "id"),
      issue("first-case", "id"),
    ]);
  });

  // A wrong type stops a Zod refinement by default, which would hide the repeated ID until the next run.
  it("reports a repeated ID beside a value of the wrong kind in another case", () => {
    const raw = [
      rawCase(),
      otherCase({ expected: { ...rawCase().expected, priority: "urgent" } }),
      rawCase(),
    ];

    expect(rejectionOf(raw).issues).toEqual([
      issue("second-case", "expected.priority"),
      issue("first-case", "id"),
    ]);
  });

  // The repeated ID is found after every case has been read, so it arrives last and has to be moved up.
  it("lists the issues in the order of the set, whenever they were found", () => {
    const raw = [rawCase(), rawCase(), otherCase({ referenceDate: "2026-02-30" })];

    expect(rejectionOf(raw).issues).toEqual([
      issue("first-case", "id"),
      issue("second-case", "referenceDate"),
    ]);
  });

  // `text` comes before `referenceDate` in the field order, and after it in the order of the names.
  it("orders the issues of one case by the field order, not by name", () => {
    const raw = [rawCase({ referenceDate: "2026-02-30", text: " " })];

    expect(rejectionOf(raw).issues).toEqual([
      issue("first-case", "text"),
      issue("first-case", "referenceDate"),
    ]);
  });

  it("puts the repeated ID in front of the other issues of the same case", () => {
    const raw = [rawCase(), rawCase({ text: " " })];

    expect(rejectionOf(raw).issues).toEqual([
      issue("first-case", "id"),
      issue("first-case", "text"),
    ]);
  });

  it("puts the fields of a case in the field order, whatever order they were found in", () => {
    const raw = [rawCase({ expected: "high", note: "x" })];

    expect(rejectionOf(raw).issues).toEqual([
      issue("first-case", "extra-field"),
      issue("first-case", "shape"),
    ]);
  });

  it("names a field once, however many things are wrong with it", () => {
    const raw = [rawCase({ note: "x" }, { titleWords: ["a b", "c d"], title: "x" })];

    expect(rejectionOf(raw).issues).toEqual([
      issue("first-case", "expected.titleWords"),
      issue("first-case", "extra-field"),
    ]);
  });
});

describe("parseEvalSet: the error holds no input (2.6, 9.5)", PER_TEST_TIMEOUT, () => {
  // One marker per place a value or a name could be copied from.
  const MARKERS = {
    text: "TEXT-MARKER-5c1e",
    otherText: "OTHER-TEXT-MARKER-08b2",
    referenceDate: "DATE-MARKER-41aa",
    priority: "PRIORITY-MARKER-9f30",
    dueDate: "DUE-MARKER-77c4",
    titleWord: "WORD-MARKER-2d6b",
    extraKey: "EXTRA-KEY-MARKER-b815",
    extraValue: "EXTRA-VALUE-MARKER-6e09",
    id: "ID-MARKER-c3f7",
  } as const;

  it("keeps labels and field names only", () => {
    const error = rejectionOf([
      rawCase(
        {
          text: `Send it. ${MARKERS.text}`,
          referenceDate: MARKERS.referenceDate,
          [MARKERS.extraKey]: MARKERS.extraValue,
        },
        {
          priority: MARKERS.priority,
          dueDate: MARKERS.dueDate,
          titleWords: [`two ${MARKERS.titleWord}`],
        },
      ),
      otherCase({ id: MARKERS.id, text: MARKERS.otherText, referenceDate: "2026-02-30" }),
    ]);

    expect(error.issues).toEqual([
      issue("first-case", "referenceDate"),
      issue("first-case", "expected.priority"),
      issue("first-case", "expected.dueDate"),
      issue("first-case", "expected.titleWords"),
      issue("first-case", "extra-field"),
      issue("#1", "id"),
      issue("#1", "referenceDate"),
    ]);
    expect(error.cause).toBeUndefined();
    const everything = [
      inspect(error, { depth: null, showHidden: true, getters: true }),
      JSON.stringify(error),
      error.message,
    ].join("\n");
    for (const marker of Object.values(MARKERS)) {
      expect(everything).not.toContain(marker);
    }
  });
});
