// Stage 7: the eval set. The committed cases, the Zod schema that fixes their shape, and `parseEvalSet`,
// which turns raw data into checked cases before any model is called.
// Only erasable syntax: Node runs this file through its type stripping, and tsconfig.json
// (`erasableSyntaxOnly`, `verbatimModuleSyntax`) makes `mise run typecheck` enforce it.
// The only imports are `zod` and the priorities of `./extract-task.ts`.
import { z } from "zod";
import { TASK_PRIORITIES } from "./extract-task.ts";

/** One case: a sentence, the date it is read on, and what the task extracted from it should say. */
export type EvalCase = {
  readonly id: string;
  readonly text: string;
  readonly referenceDate: string;
  readonly expected: {
    readonly priority: (typeof TASK_PRIORITIES)[number];
    readonly dueDate: string | null;
    /** Words that the title must contain. Each is one word, without whitespace. */
    readonly titleWords: readonly string[];
  };
};

/** What can be wrong with a case. The issues of one case are listed in this order. */
const EVAL_SET_FIELDS = [
  "id",
  "text",
  "referenceDate",
  "expected.priority",
  "expected.dueDate",
  "expected.titleWords",
  "extra-field",
  "shape",
] as const;
export type EvalSetField = (typeof EVAL_SET_FIELDS)[number];

export interface EvalSetIssue {
  /** The ID of the case if it is well formed, else `#<position from 0>`; `set` for the whole set. */
  readonly caseLabel: string;
  readonly field: EvalSetField;
}

/**
 * The eval set is not usable. It has no `cause` and holds only labels and field names: no sentence, no value
 * and no name of an unknown key.
 */
export class EvalSetError extends Error {
  override readonly name = "EvalSetError";
  readonly issues: readonly EvalSetIssue[];

  constructor(issues: readonly EvalSetIssue[]) {
    const list = issues.map(({ caseLabel, field }) => `${caseLabel}:${field}`).join(", ");
    super(`The eval set is invalid: ${list}`);
    this.issues = issues;
  }
}

/** Kebab-case. */
const CASE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const EVAL_CASE_SCHEMA = z.strictObject({
  id: z.string().regex(CASE_ID),
  text: z.string().regex(/\S/),
  referenceDate: z.iso.date(),
  expected: z.strictObject({
    priority: z.enum(TASK_PRIORITIES),
    dueDate: z.iso.date().nullable(),
    titleWords: z.array(z.string().regex(/^\S+$/)).min(1),
  }),
});

/** The ID of a raw case if it is well formed. Any other value of `id` is never used. */
function wellFormedId(rawCase: unknown): string | undefined {
  if (typeof rawCase !== "object" || rawCase === null || !("id" in rawCase)) return undefined;
  return typeof rawCase.id === "string" && CASE_ID.test(rawCase.id) ? rawCase.id : undefined;
}

export const EVAL_SET_SCHEMA: z.ZodType<readonly EvalCase[]> = z
  .array(EVAL_CASE_SCHEMA)
  .min(1)
  .superRefine(
    (cases, context) => {
      const seen = new Set<string>();
      for (const [position, rawCase] of cases.entries()) {
        const id = wellFormedId(rawCase);
        if (id === undefined) continue;
        if (seen.has(id)) context.addIssue({ code: "custom", path: [position, "id"] });
        seen.add(id);
      }
    },
    // By default a value of the wrong kind in any case skips this check and hides a repeated ID.
    { when: ({ value }) => Array.isArray(value) },
  );

/** The field an issue is about, from its `code` and the keys that follow the position in its `path`. */
function fieldOf(code: string, path: readonly PropertyKey[]): EvalSetField {
  if (code === "unrecognized_keys") return "extra-field";
  const [, key, nested] = path;
  const name = key === "expected" ? `expected.${String(nested)}` : String(key);
  return EVAL_SET_FIELDS.find((field) => field === name) ?? "shape";
}

/**
 * Turns Zod issues into labels and field names, in the order of the set. Only `code` and `path` of an issue
 * are read, never its message or the input value it holds (the rule of `extractTask`).
 */
function toIssues(
  raw: unknown,
  zodIssues: readonly { readonly code: string; readonly path: readonly PropertyKey[] }[],
): readonly EvalSetIssue[] {
  // Position of a case (-1: the set itself) to what is wrong there.
  const found = new Map<number, Set<EvalSetField>>();
  for (const { code, path } of zodIssues) {
    const position = typeof path[0] === "number" ? path[0] : -1;
    const fields = found.get(position) ?? new Set<EvalSetField>();
    found.set(position, fields.add(fieldOf(code, path)));
  }
  const rawCases: readonly unknown[] = Array.isArray(raw) ? raw : [];
  return [...found]
    .sort(([first], [second]) => first - second)
    .flatMap(([position, fields]) => {
      const caseLabel = position < 0 ? "set" : (wellFormedId(rawCases[position]) ?? `#${position}`);
      return EVAL_SET_FIELDS.filter((field) => fields.has(field)).map((field) => ({
        caseLabel,
        field,
      }));
    });
}

/**
 * The committed cases as raw data. The type is `unknown`, so nothing can use them without `parseEvalSet`.
 * To try a sentence of your own, add a case with an ID that no other case has and the date it is read on.
 */
export const EVAL_CASES: unknown = [
  {
    id: "quote-by-friday",
    text: "Send the quote to the new client by Friday. It is urgent.",
    referenceDate: "2026-12-07",
    expected: { priority: "high", dueDate: "2026-12-11", titleWords: ["quote"] },
  },
  {
    id: "dentist-tomorrow",
    text: "Call the dentist tomorrow to book a check-up. It has normal priority.",
    referenceDate: "2026-12-10",
    expected: { priority: "medium", dueDate: "2026-12-11", titleWords: ["dentist"] },
  },
  {
    id: "groceries-today",
    text: "Buy groceries today, with normal priority.",
    referenceDate: "2026-12-08",
    expected: { priority: "medium", dueDate: "2026-12-08", titleWords: ["groceries"] },
  },
  {
    id: "report-on-date",
    text: "Finish the quarterly report by 18 December 2026, as soon as possible.",
    referenceDate: "2026-12-09",
    expected: { priority: "high", dueDate: "2026-12-18", titleWords: ["report"] },
  },
  {
    id: "invoice-on-date",
    text: "Pay the electricity invoice on 15 January 2027. There is no rush.",
    referenceDate: "2026-12-14",
    expected: { priority: "low", dueDate: "2027-01-15", titleWords: ["invoice"] },
  },
  {
    id: "water-plants-no-date",
    text: "Water the plants on the balcony. There is no rush.",
    referenceDate: "2026-12-07",
    expected: { priority: "low", dueDate: null, titleWords: ["plants"] },
  },
  {
    id: "read-book-no-date",
    text: "Read the book about gardening whenever you have time.",
    referenceDate: "2026-12-15",
    expected: { priority: "low", dueDate: null, titleWords: ["book"] },
  },
  {
    id: "backup-urgent-no-date",
    text: "Back up the family photos. This is urgent.",
    referenceDate: "2026-12-16",
    expected: { priority: "high", dueDate: null, titleWords: ["family", "photos"] },
  },
];

/** Checks raw data and returns the cases. Throws `EvalSetError` for a set that is not usable. */
export function parseEvalSet(raw: unknown): readonly EvalCase[] {
  const parsed = EVAL_SET_SCHEMA.safeParse(raw);
  if (!parsed.success) throw new EvalSetError(toIssues(raw, parsed.error.issues));
  return parsed.data;
}
