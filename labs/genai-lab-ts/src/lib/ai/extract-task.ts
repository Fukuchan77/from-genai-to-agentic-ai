// Stage 4: structured output. One generateText call that asks the model for a task, and a schema that
// is used twice: it tells the model the shape of the reply, and the SDK checks the reply against it.
// Only erasable syntax: the extract script runs this file through Node's type stripping, and
// tsconfig.json (`erasableSyntaxOnly`, `verbatimModuleSyntax`) makes `mise run typecheck` enforce it.
// The only imports are `server-only`, `ai`, `zod`, `./basics.ts` and `./limits.ts`.
import "server-only";
import {
  generateText,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  TypeValidationError,
} from "ai";
import { z } from "zod";
import {
  type CallFailedError,
  type CallUsage,
  DEFAULT_MAX_RETRIES,
  type ModelObject,
  toCallFailedError,
} from "./basics.ts";
import { EXTRACT_MAX_TEXT_CHARS } from "./limits.ts";

export const TASK_PRIORITIES = ["low", "medium", "high"] as const;

/** The fields of a task, in the order of the schema. A test checks that this list matches the schema. */
export const TASK_FIELDS = ["title", "priority", "dueDate"] as const;
export type TaskField = (typeof TASK_FIELDS)[number];

/** Narrows a key of a schema issue path to a task field without a type assertion. */
function isTaskField(key: PropertyKey): key is TaskField {
  return TASK_FIELDS.some((field) => field === key);
}

/** A real calendar date as `YYYY-MM-DD`. The due date of a task and the reference date use this one rule. */
const CALENDAR_DATE = z.iso.date();

/**
 * The shape of one task. The rules reach the model as a JSON schema and the SDK enforces them on the reply:
 * no keys besides these three, a `title` with a character that is not whitespace (its value is kept as the
 * model wrote it), one of the three priorities, and a real calendar date or `null`.
 */
export const TASK_SCHEMA = z.strictObject({
  title: z.string().regex(/\S/),
  priority: z.enum(TASK_PRIORITIES),
  dueDate: CALENDAR_DATE.nullable(),
});
export type Task = z.infer<typeof TASK_SCHEMA>;

export interface ExtractConfig {
  /** The sentence to read: it needs a character that is not whitespace. It is sent as the user message, unchanged. */
  readonly text: string;
  /** Today's date as a real calendar date, `YYYY-MM-DD`. The caller supplies it: the function never reads the clock. */
  readonly referenceDate: string;
  /** How many times a failed call is tried again: an integer of 0 or more. Omitted: DEFAULT_MAX_RETRIES. */
  readonly maxRetries?: number;
}

export interface ExtractResult {
  readonly task: Task;
  readonly usage: CallUsage;
}

export type ExtractConfigField = "text" | "referenceDate" | "maxRetries";

/** `unparsable`: the reply could not be read as JSON. `schema-mismatch`: it was JSON but not a task. */
export type ExtractFailureReason = "unparsable" | "schema-mismatch";

/**
 * What did not match: a task field, `extra-field` (a key besides the three; its name is not kept) or `shape`
 * (the reply as a whole is not a task object, or its issues could not be read).
 */
export type ExtractViolation = TaskField | "extra-field" | "shape";

/** The fixed order of `violations`. */
const VIOLATION_ORDER: readonly ExtractViolation[] = [...TASK_FIELDS, "extra-field", "shape"];

/**
 * The reply was not a task. It has no `cause`: the SDK error holds the raw reply, the values the model wrote
 * and the names of extra keys (ADR 4-4). The message is built from `reason` and `violations` only.
 */
export class ExtractFailedError extends Error {
  override readonly name = "ExtractFailedError";
  readonly reason: ExtractFailureReason;
  readonly violations: readonly ExtractViolation[];

  constructor(reason: ExtractFailureReason, violations: readonly ExtractViolation[] = []) {
    super(
      reason === "unparsable"
        ? "The model's reply could not be read as JSON"
        : `The model's reply did not match the task schema: ${violations.join(", ")}`,
    );
    this.reason = reason;
    this.violations = violations;
  }
}

/**
 * Maps a validation failure to violations: each issue becomes `extra-field`, the field at the start of its
 * path, or `shape`. Only `code` and `path[0]` are read, never the message, the keys or the input.
 */
function violationsOf(error: TypeValidationError): ExtractViolation[] {
  if (!(error.cause instanceof z.ZodError)) return ["shape"];
  const found = new Set<ExtractViolation>();
  for (const issue of error.cause.issues) {
    const key = issue.path[0];
    if (issue.code === "unrecognized_keys") found.add("extra-field");
    else if (key !== undefined && isTaskField(key)) found.add(key);
    else found.add("shape");
  }
  return VIOLATION_ORDER.filter((violation) => found.has(violation));
}

/**
 * Turns what `generateText` threw into one of the two errors that `extractTask` reports after a call. An SDK
 * error about the reply is checked first: it is never wrapped in a RetryError, so stage 2's rule would call it
 * a failed call (ADR 4-3). Everything else is a failed call, classified by stage 2's rule.
 */
function toExtractError(error: unknown, maxRetries: number): ExtractFailedError | CallFailedError {
  if (NoObjectGeneratedError.isInstance(error)) {
    return TypeValidationError.isInstance(error.cause)
      ? new ExtractFailedError("schema-mismatch", violationsOf(error.cause))
      : new ExtractFailedError("unparsable");
  }
  if (NoOutputGeneratedError.isInstance(error)) return new ExtractFailedError("unparsable");
  return toCallFailedError(error, maxRetries);
}

/**
 * A setting was invalid. The model was not called. The message is `<field> must be <requirement>` and never
 * contains the value or the text. It is its own class: stage 2's `CallConfigError` has no `text` or
 * `referenceDate` field (ADR 4-5).
 */
export class ExtractConfigError extends Error {
  override readonly name = "ExtractConfigError";
  readonly field: ExtractConfigField;

  constructor(field: ExtractConfigField, requirement: string) {
    super(`${field} must be ${requirement}`);
    this.field = field;
  }
}

/** Checks the settings in a fixed order and throws for the first invalid one. `maxRetries` may be omitted. */
function validate(config: ExtractConfig): void {
  if (!/\S/.test(config.text)) {
    throw new ExtractConfigError("text", "a string with a character that is not whitespace");
  }
  if (config.text.length > EXTRACT_MAX_TEXT_CHARS) {
    throw new ExtractConfigError("text", `at most ${EXTRACT_MAX_TEXT_CHARS} characters`);
  }
  if (!CALENDAR_DATE.validate(config.referenceDate)) {
    throw new ExtractConfigError("referenceDate", "a real calendar date written as YYYY-MM-DD");
  }
  if (
    config.maxRetries !== undefined &&
    !(Number.isInteger(config.maxRetries) && config.maxRetries >= 0)
  ) {
    throw new ExtractConfigError("maxRetries", "an integer of 0 or more");
  }
}

/** The fixed system text. Only the reference date is filled in: the sentence to read never goes here. */
function systemText(referenceDate: string): string {
  return [
    "Extract exactly one task from the user's sentence.",
    "Reply with a JSON object that has these three fields:",
    '- "title": a short summary of the task.',
    '- "priority": one of "low", "medium" or "high".',
    '- "dueDate": the due date as YYYY-MM-DD, or null when the sentence names no due date.',
    `The reference date is ${referenceDate}. Count relative dates such as "tomorrow" or "next Friday" from it.`,
  ].join("\n");
}

/** Asks `model` once for the task in `config.text` and returns it with the token usage. */
export async function extractTask(
  model: ModelObject,
  config: ExtractConfig,
): Promise<ExtractResult> {
  validate(config);
  const maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
  try {
    // Only these settings are passed, one by one: nothing else in `config` can reach the SDK.
    const result = await generateText({
      model,
      instructions: systemText(config.referenceDate),
      prompt: config.text,
      output: Output.object({ schema: TASK_SCHEMA }),
      maxRetries,
    });
    // Read inside the same `try`: an empty reply that did not finish with `stop` throws here.
    const { title, priority, dueDate } = result.output;
    return {
      task: { title, priority, dueDate },
      usage: {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
      },
    };
  } catch (error) {
    throw toExtractError(error, maxRetries);
  }
}
