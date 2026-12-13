// Stage 7: the eval run. Every case of the eval set goes through `extractTask` with the model that the caller
// passes, one case at a time and in the order of the set, and each task is scored by rules (ADR 7-10).
// The clock is never read: each case brings its own reference date.
// Only erasable syntax: Node runs this file through its type stripping, and tsconfig.json
// (`erasableSyntaxOnly`, `verbatimModuleSyntax`) makes `mise run typecheck` enforce it.
import "server-only";
import { APICallError } from "ai";
import {
  CallFailedError,
  type CallFailureReason,
  type CallUsage,
  type ModelObject,
} from "./basics.ts";
import { EVAL_CASES, type EvalCase, parseEvalSet } from "./eval-cases.ts";
import { type ScoredCase, scoreTask } from "./eval-score.ts";
import {
  ExtractFailedError,
  type ExtractFailureReason,
  type ExtractViolation,
  extractTask,
} from "./extract-task.ts";

/** The tokens of the scored cases. A count that the model did not report is counted as 0. */
export interface EvalUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/**
 * What happened to one case. Neither kind holds the sentence, the title or the reply, so a result may be
 * shown as it is.
 */
export type CaseResult =
  | (ScoredCase & { readonly kind: "scored"; readonly usage: CallUsage })
  | {
      readonly kind: "not-a-task";
      readonly caseId: string;
      readonly passed: false;
      readonly reason: ExtractFailureReason;
      readonly violations: readonly ExtractViolation[];
    };

export interface EvalReport {
  /** One result for each case, in the order of the set. */
  readonly results: readonly CaseResult[];
  readonly passedCount: number;
  readonly caseCount: number;
  /** `passedCount / caseCount`, from 0 to 1. */
  readonly passRate: number;
  readonly usage: EvalUsage;
}

/**
 * The model could not be called, so the run stopped at `caseId`. It has no `cause`: the SDK error holds the
 * request and the response. `statusCode` is `undefined` when no response came back.
 */
export class EvalCallFailedError extends Error {
  override readonly name = "EvalCallFailedError";
  readonly caseId: string;
  readonly reason: CallFailureReason;
  readonly attempts: number;
  readonly statusCode: number | undefined;

  constructor(caseId: string, failed: CallFailedError) {
    const why = failed.reason === "retries-exhausted" ? "retries exhausted" : "not retryable";
    super(`The model call failed at case ${caseId} after ${failed.attempts} attempt(s): ${why}`);
    this.caseId = caseId;
    this.reason = failed.reason;
    this.attempts = failed.attempts;
    this.statusCode = APICallError.isInstance(failed.cause) ? failed.cause.statusCode : undefined;
  }
}

/**
 * Runs one case. A reply that is not a task fails the case; a failed call ends the run; any other error is
 * thrown as it is.
 */
async function runCase(model: ModelObject, evalCase: EvalCase): Promise<CaseResult> {
  const { id, text, referenceDate } = evalCase;
  try {
    const { task, usage } = await extractTask(model, { text, referenceDate });
    return { kind: "scored", ...scoreTask(task, evalCase), usage };
  } catch (error) {
    if (error instanceof ExtractFailedError) {
      const { reason, violations } = error;
      return { kind: "not-a-task", caseId: id, passed: false, reason, violations };
    }
    if (error instanceof CallFailedError) throw new EvalCallFailedError(id, error);
    throw error;
  }
}

/**
 * Runs every case of `cases` (the committed set when omitted) with `model`. The set is checked first, so an
 * unusable set, `null` included, throws `EvalSetError` before the model is called.
 */
export async function runEval(
  model: ModelObject,
  cases: unknown = EVAL_CASES,
): Promise<EvalReport> {
  const checked = parseEvalSet(cases);
  const results: CaseResult[] = [];
  // One at a time: a local model serves one request at a time, and a failed call must stop the rest.
  for (const evalCase of checked) {
    results.push(await runCase(model, evalCase));
  }
  let inputTokens = 0;
  let outputTokens = 0;
  for (const result of results) {
    if (result.kind !== "scored") continue;
    inputTokens += result.usage.inputTokens ?? 0;
    outputTokens += result.usage.outputTokens ?? 0;
  }
  const passedCount = results.filter(({ passed }) => passed).length;
  return {
    results,
    passedCount,
    caseCount: checked.length,
    passRate: passedCount / checked.length,
    usage: { inputTokens, outputTokens },
  };
}
