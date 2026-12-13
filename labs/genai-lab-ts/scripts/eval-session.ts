// Stage 7: the eval script as a function that takes everything it touches as an argument (ADR 7-8).
// It gets the model, runs the evaluation, prints one line for each case and
// the totals, and gives the exit code. The pass rate never changes that code: it is a figure to compare, not
// a gate. The unit tests wire it to fakes.
//
// It reads no environment variable. Nothing printed here holds the sentence, the title, the reply, a key or
// an error object: a report holds only IDs, rule and field names, reasons, priorities, dates and counts.
// Only erasable syntax and `import type`, because Node runs this file with its type stripping.

import type { ModelObject } from "../src/lib/ai/basics.ts";
import { EvalSetError } from "../src/lib/ai/eval-cases.ts";
import { type CaseResult, EvalCallFailedError, type EvalReport } from "../src/lib/ai/eval-run.ts";
import type { RuleResult } from "../src/lib/ai/eval-score.ts";
import type { SelectedModel } from "../src/lib/ai/model.ts";
import { chooseModel, connectionHelp } from "./model-choice.ts";

export interface EvalSessionDeps {
  /** The script passes `selectModelFromEnv`. */
  readonly select: () => SelectedModel;
  /** The script passes `runEval`, which runs the committed eval set. */
  readonly evaluate: (model: ModelObject) => Promise<EvalReport>;
  /** One line of the standard output. */
  readonly out: (line: string) => void;
  /** One line of the standard error. */
  readonly err: (line: string) => void;
}

/** The name of a failed rule. The two exact-match rules add what was expected and what came back. */
function describeRule(result: RuleResult): string {
  if (result.rule === "title-words") return result.rule;
  // A due date can be `null`, which is shown as `none`.
  return `${result.rule} (expected ${result.expected ?? "none"}, actual ${result.actual ?? "none"})`;
}

/** One line for one case: it passed, or which rules failed, or why the reply was not a task. */
function describeCase(result: CaseResult): string {
  if (result.passed) return `PASS ${result.caseId}`;
  if (result.kind === "not-a-task") {
    const fields = result.violations.length > 0 ? `: ${result.violations.join(", ")}` : "";
    return `FAIL ${result.caseId}: not a task (${result.reason}${fields})`;
  }
  // The rules of a result are already in the order of `RULE_NAMES`.
  const failed = result.rules.filter((rule) => !rule.passed).map(describeRule);
  return `FAIL ${result.caseId}: ${failed.join(", ")}`;
}

function printReport(report: EvalReport, out: (line: string) => void): void {
  for (const result of report.results) out(describeCase(result));
  const percent = Math.round(report.passRate * 100);
  out(`passed: ${report.passedCount}/${report.caseCount} (${percent}%)`);
  out(`inputTokens: ${report.usage.inputTokens}`);
  out(`outputTokens: ${report.usage.outputTokens}`);
}

/**
 * Describes a failure for a person. It never prints an error object, and of an error that it does not know it
 * prints only the name (or the type), never the message or the cause.
 */
function explainFailure(
  error: unknown,
  selected: SelectedModel | null,
  err: (line: string) => void,
): void {
  if (error instanceof EvalSetError) {
    // Its message names only case labels and field names.
    err(error.message);
    return;
  }
  if (error instanceof EvalCallFailedError && selected !== null) {
    // The lines that help for the chosen provider, or else where the run stopped and why.
    const help = connectionHelp(selected, error.statusCode);
    if (help.length > 0) {
      for (const line of help) err(line);
      return;
    }
    err(
      `The call failed at case ${error.caseId}: ${error.reason} after ${error.attempts} attempt(s)`,
    );
    return;
  }
  err(`Unexpected error: ${error instanceof Error ? error.name : typeof error}`);
}

/**
 * Gets the model, runs the evaluation and prints the result. Resolves to the exit code: 0 when the evaluation
 * reached the last case, whatever the pass rate; 1 for invalid settings and for any failure. A failure is
 * reported here rather than thrown, so that Node does not print the error object.
 */
export async function runEvalSession(deps: EvalSessionDeps): Promise<number> {
  let selected: SelectedModel | null = null;
  try {
    // Shows the provider and the model ID before any call, or the fixed message of invalid settings.
    selected = chooseModel(deps);
    if (selected === null) return 1;
    printReport(await deps.evaluate(selected.model), deps.out);
    return 0;
  } catch (error) {
    explainFailure(error, selected, deps.err);
    return 1;
  }
}
