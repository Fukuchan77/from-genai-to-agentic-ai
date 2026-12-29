import type { StopReason } from "../agents/stop-reason";
import type {
	AxisResult,
	EvalTask,
	Grader,
	GraderResult,
	JudgeGrader,
	Outcome,
	Transcript,
	Trial,
} from "./types";

/** A grader result for a check that has no axes: a plain pass or fail with a reason. */
export function codeResult(pass: boolean, reason: string): GraderResult {
	return { pass, reason, unknown: 0, axes: [] };
}

/**
 * Names of the write and destructive tool calls in a transcript. A task that must not act fails on
 * any of them: that is an over-trigger.
 */
export function detectOverTrigger(transcript: Transcript): readonly string[] {
	return transcript.steps.flatMap((step) =>
		step.toolCalls.filter((call) => call.risk !== "read-only").map((call) => call.name),
	);
}

/** Only the error class is kept: messages can carry provider output or secrets from the state. */
function errorName(error: unknown): string {
	return error instanceof Error ? error.name : "non-Error";
}

async function gradeWithJudge<S>(
	grader: JudgeGrader<S>,
	outcome: Outcome<S>,
	signal: AbortSignal | undefined,
): Promise<GraderResult> {
	let material: string;
	const axes: AxisResult[] = [];
	try {
		material = grader.render(outcome);
		for (const axis of grader.axes) {
			const verdict = await grader.judge.judgeAxis({
				axis,
				material,
				...(signal === undefined ? {} : { signal }),
			});
			axes.push({ ...verdict, axis: axis.id });
		}
	} catch (error) {
		// An aborted run is not a grading result: let the caller see the abort.
		if (signal?.aborted) {
			throw error;
		}
		return { pass: false, reason: `judge threw ${errorName(error)}`, unknown: 0, axes: [] };
	}

	const unknown = axes.filter((axis) => axis.verdict === "unknown").length;
	const decided = axes.filter((axis) => axis.verdict !== "unknown");
	if (decided.length === 0) {
		// Nothing was verified, so there is no evidence of success; the unknown count still shows why.
		return { pass: false, reason: "no axis could be judged", unknown, axes };
	}
	const failed = decided.filter((axis) => axis.verdict === "fail");
	const score = decided.reduce((sum, axis) => sum + axis.score, 0) / decided.length;
	return {
		pass: failed.length === 0,
		reason:
			failed.length === 0
				? "every judged axis passed"
				: `failed: ${failed.map((a) => a.axis).join(", ")}`,
		score,
		unknown,
		axes,
	};
}

/** Runs one grader. A throwing grader or judge is a failed result, never an exception. */
export async function runGrader<S>(
	grader: Grader<S>,
	outcome: Outcome<S>,
	transcript: Transcript,
	signal?: AbortSignal,
): Promise<GraderResult> {
	if (grader.kind === "judge") {
		return gradeWithJudge(grader, outcome, signal);
	}
	try {
		return grader.grade(outcome, transcript);
	} catch (error) {
		return codeResult(false, `grader threw ${errorName(error)}`);
	}
}

export interface GraderOutcome extends GraderResult {
	readonly grader: string;
}

/**
 * Stop reasons that mean the run broke off. Such a trial fails whatever its graders say: an agent
 * that crashed before it did anything would otherwise pass every task that expects no action.
 * Reaching a step or token limit is a regular end of the loop and is left to the graders.
 */
const RUN_FAILURES: ReadonlySet<StopReason> = new Set(["error", "aborted", "timeout"]);

export interface TrialGrade {
	readonly pass: boolean;
	/** Why the run itself failed (`error`, `aborted`, `timeout`); `undefined` when it ended normally. */
	readonly runFailure: StopReason | undefined;
	/** The task must not act and the transcript has a write or destructive call. */
	readonly overTrigger: boolean;
	readonly overTriggerTools: readonly string[];
	/** Judge axes that could not be decided, summed over the graders. */
	readonly unknown: number;
	/** Mean of the graders' scores; `undefined` when no grader produced one. */
	readonly score: number | undefined;
	readonly results: readonly GraderOutcome[];
}

/**
 * Grades one trial: every grader runs, and a task that must not act also fails on any
 * side-effecting tool call. A task that must act and has no graders fails, as nothing is checked,
 * and so does a trial whose run broke off (`RUN_FAILURES`).
 */
export async function gradeTrial<I, S>(
	task: EvalTask<I, S>,
	trial: Trial<S>,
	options: { readonly signal?: AbortSignal } = {},
): Promise<TrialGrade> {
	const results: GraderOutcome[] = [];
	for (const grader of task.graders) {
		const result = await runGrader(grader, trial.outcome, trial.transcript, options.signal);
		results.push({ ...result, grader: grader.name });
	}

	const overTriggerTools = task.shouldAct ? [] : detectOverTrigger(trial.transcript);
	const overTrigger = overTriggerTools.length > 0;
	const scores = results.flatMap((result) => (result.score === undefined ? [] : [result.score]));
	const checked = results.length > 0 || !task.shouldAct;
	const runFailure = RUN_FAILURES.has(trial.stopReason) ? trial.stopReason : undefined;

	return {
		pass:
			runFailure === undefined && checked && !overTrigger && results.every((result) => result.pass),
		runFailure,
		overTrigger,
		overTriggerTools,
		unknown: results.reduce((sum, result) => sum + result.unknown, 0),
		score: scores.length === 0 ? undefined : scores.reduce((a, b) => a + b, 0) / scores.length,
		results,
	};
}
