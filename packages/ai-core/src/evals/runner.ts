import { STOP_REASONS } from "../agents/stop-reason";
import { PlatformError } from "../errors";
import { raceWithAbort } from "../ports/abort";
import type { Clock } from "../ports/clock";
import { gradeTrial } from "./graders";
import {
	EVAL_CATEGORIES,
	type EvalCategory,
	type EvalReport,
	type EvalTask,
	type TaskReport,
	type Trial,
} from "./types";

/** Upper bound for a trial count: a typo such as 1e9 must not turn into a model bill. */
export const MAX_TRIALS = 100;

/** What `execute` returns for one run; the runner adds the task id and the attempt number. */
export type TrialResult<S> = Omit<Trial<S>, "taskId" | "index">;

export interface RunEvalSuiteParams<I, S> {
	readonly tasks: readonly EvalTask<I, S>[];
	readonly category: EvalCategory;
	/** Runs the agent once. `signal` is the caller's abort signal; a run in progress must honor it. */
	readonly execute: (
		task: EvalTask<I, S>,
		trialIndex: number,
		signal: AbortSignal,
	) => Promise<TrialResult<S>>;
	/** Trials for a task that sets no `trials` of its own. A regression task always runs once. */
	readonly trials: number;
	/** Cumulative input + output tokens; a run that has used it up starts nothing new. Unset: unlimited. */
	readonly budgetTokens?: number;
	readonly clock: Clock;
	readonly signal: AbortSignal;
}

/**
 * Why a trial did not pass. A fixed vocabulary on purpose: the text of an error from the agent, a
 * provider or a grader can carry secrets, so none of it reaches the report.
 */
export type TrialFailureReason =
	| "execute-error"
	| "invalid-trial"
	| "aborted"
	| "grading-error"
	| "grader-failed"
	| "over-trigger"
	| "run-error"
	| "run-aborted"
	| "run-timeout";

export interface TrialFailure {
	readonly trial: number;
	readonly reason: TrialFailureReason;
}

export interface RunTaskReport extends TaskReport {
	readonly failures: readonly TrialFailure[];
}

/** `completed`: every selected task ran all its trials. The other two say why the run stopped early. */
export type RunStatus = "completed" | "budget-exhausted" | "aborted";

export interface RunEvalReport extends EvalReport {
	readonly tasks: readonly RunTaskReport[];
	readonly status: RunStatus;
}

function invalid(message: string, details: Record<string, unknown>): PlatformError {
	return new PlatformError("invalid-request", message, details);
}

function assertTrialCount(name: string, value: number): void {
	if (!Number.isInteger(value) || value < 1 || value > MAX_TRIALS) {
		throw invalid(`${name} must be an integer from 1 to ${MAX_TRIALS}.`, { name, max: MAX_TRIALS });
	}
}

function validate<I, S>(params: RunEvalSuiteParams<I, S>): readonly EvalTask<I, S>[] {
	if (!EVAL_CATEGORIES.includes(params.category)) {
		throw invalid("The category must be capability or regression.", {});
	}
	assertTrialCount("trials", params.trials);
	const { budgetTokens } = params;
	if (budgetTokens !== undefined && !(Number.isSafeInteger(budgetTokens) && budgetTokens >= 1)) {
		throw invalid("budgetTokens must be a positive integer.", { name: "budgetTokens" });
	}
	const seen = new Set<string>();
	for (const task of params.tasks) {
		if (seen.has(task.id)) {
			throw invalid("Task ids must not be duplicated (duplicate task id).", { taskId: task.id });
		}
		seen.add(task.id);
	}
	const selected = params.tasks.filter((task) => task.category === params.category);
	for (const task of selected) {
		if (task.trials !== undefined) assertTrialCount(`trials of task ${task.id}`, task.trials);
	}
	return selected;
}

function plannedTrials<I, S>(task: EvalTask<I, S>, category: EvalCategory, fallback: number) {
	// A regression task is a gate check: it passes on one clean run, so extra trials would only
	// let a flaky task hide behind a majority.
	return category === "regression" ? 1 : (task.trials ?? fallback);
}

/**
 * `raceWithAbort` with the loser's rejection always handled: a run that is already aborted when the
 * race starts would otherwise leave the original promise's later rejection unobserved.
 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	promise.catch(() => undefined);
	return raceWithAbort(promise, signal);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** True when `raw` has the shape of a `TrialResult` with usable numbers. */
function isValidTrialResult(raw: unknown): raw is TrialResult<unknown> {
	if (
		!isRecord(raw) ||
		!isRecord(raw.usage) ||
		!isRecord(raw.outcome) ||
		!isRecord(raw.transcript)
	) {
		return false;
	}
	return (
		Array.isArray(raw.transcript.steps) &&
		typeof raw.durationMs === "number" &&
		Number.isFinite(raw.durationMs) &&
		raw.durationMs >= 0 &&
		isCount(raw.usage.inputTokens) &&
		isCount(raw.usage.outputTokens) &&
		(STOP_REASONS as readonly unknown[]).includes(raw.stopReason)
	);
}

interface TrialRecord {
	readonly pass: boolean;
	readonly failure: TrialFailureReason | undefined;
	readonly durationMs: number;
	readonly tokens: number;
	/** False when the trial reported numbers that cannot be added up; the budget then has no basis. */
	readonly spendKnown: boolean;
	readonly score: number | undefined;
	readonly unknown: number;
	readonly overTrigger: boolean;
	readonly aborted: boolean;
}

const NOTHING: Omit<TrialRecord, "pass" | "failure" | "aborted"> = {
	durationMs: 0,
	tokens: 0,
	spendKnown: true,
	score: undefined,
	unknown: 0,
	overTrigger: false,
};

function failedRecord(
	failure: TrialFailureReason,
	aborted: boolean,
	extra: Partial<TrialRecord> = {},
): TrialRecord {
	return { ...NOTHING, pass: false, failure, aborted, ...extra };
}

function failureOf(grade: {
	readonly runFailure: string | undefined;
	readonly overTrigger: boolean;
}): TrialFailureReason {
	if (grade.runFailure !== undefined) return `run-${grade.runFailure}` as TrialFailureReason;
	return grade.overTrigger ? "over-trigger" : "grader-failed";
}

async function runTrial<I, S>(
	task: EvalTask<I, S>,
	index: number,
	execute: RunEvalSuiteParams<I, S>["execute"],
	signal: AbortSignal,
): Promise<TrialRecord> {
	let raw: unknown;
	try {
		// `new Promise` turns a synchronous throw into a rejection; the race frees the runner from a
		// run that ignores the signal.
		raw = await raceAbort(
			new Promise<TrialResult<S>>((resolve) => resolve(execute(task, index, signal))),
			signal,
		);
	} catch {
		return failedRecord(signal.aborted ? "aborted" : "execute-error", signal.aborted);
	}
	if (!isValidTrialResult(raw)) {
		return failedRecord("invalid-trial", signal.aborted, { spendKnown: false });
	}
	const result = raw as TrialResult<S>;
	const spent = {
		durationMs: result.durationMs,
		tokens: result.usage.inputTokens + result.usage.outputTokens,
	};
	// A trial that ended after the stop signal is not evidence of success, even if its state is right.
	if (signal.aborted) return failedRecord("aborted", true, spent);

	try {
		const grade = await raceAbort(
			gradeTrial(task, { ...result, taskId: task.id, index }, { signal }),
			signal,
		);
		return {
			...NOTHING,
			...spent,
			pass: grade.pass,
			failure: grade.pass ? undefined : failureOf(grade),
			score: grade.score !== undefined && Number.isFinite(grade.score) ? grade.score : undefined,
			unknown: grade.unknown,
			overTrigger: grade.overTrigger,
			aborted: false,
		};
	} catch {
		return failedRecord(signal.aborted ? "aborted" : "grading-error", signal.aborted, spent);
	}
}

/** Capability: 2/3 or more of the trials pass, in integers so 2 of 3 is exact. Regression: all. */
function meetsPassRule(category: EvalCategory, passed: number, trials: number): boolean {
	return category === "regression" ? passed === trials : passed * 3 >= trials * 2;
}

function mean(values: readonly number[]): number | undefined {
	return values.length === 0 ? undefined : values.reduce((a, b) => a + b, 0) / values.length;
}

function summarize<I, S>(
	task: EvalTask<I, S>,
	category: EvalCategory,
	planned: number,
	records: readonly TrialRecord[],
	cutOffBy: "budget" | "abort" | undefined,
): RunTaskReport {
	const passed = records.filter((record) => record.pass).length;
	const interrupted = records.some((record) => record.aborted) || cutOffBy === "abort";
	const complete = records.length === planned;
	const verdict =
		cutOffBy === "budget" && !complete
			? "budget-exhausted"
			: !interrupted && complete && meetsPassRule(category, passed, records.length)
				? "pass"
				: "fail";
	return {
		taskId: task.id,
		trials: records.length,
		passed,
		successRate: records.length === 0 ? 0 : passed / records.length,
		score: mean(records.flatMap((record) => (record.score === undefined ? [] : [record.score]))),
		durationMs: records.reduce((sum, record) => sum + record.durationMs, 0),
		tokens: records.reduce((sum, record) => sum + record.tokens, 0),
		verdict,
		overTrigger: records.some((record) => record.overTrigger),
		unknown: records.reduce((sum, record) => sum + record.unknown, 0),
		failures: records.flatMap((record, trial) =>
			record.failure === undefined ? [] : [{ trial, reason: record.failure }],
		),
	};
}

function startTime(clock: Clock): string {
	const date = new Date(clock.now());
	if (Number.isNaN(date.getTime())) throw invalid("The clock returned an invalid time.", {});
	return date.toISOString();
}

/**
 * Runs the tasks of one category, sequentially so the token budget is exact: every trial of a task,
 * graded, then the next task. A trial that throws, breaks off, reports unusable numbers or fails a
 * grader is a failed trial with a fixed reason; it never passes and never stops the run. The run
 * stops early only for the abort signal (what was graded so far is returned) or for the token
 * budget (the trial that crossed it still counts; what did not get to run is `budget-exhausted`).
 */
export async function runEvalSuite<I, S>(params: RunEvalSuiteParams<I, S>): Promise<RunEvalReport> {
	const selected = validate(params);
	const { category, signal, budgetTokens } = params;
	const startedAt = startTime(params.clock);
	const tasks: RunTaskReport[] = [];
	let tokens = 0;
	let spendKnown = true;
	let aborted = false;

	// Reaching the budget leaves nothing to start with; unknown spend is treated as no budget left.
	const budgetUsed = () => budgetTokens !== undefined && (!spendKnown || tokens >= budgetTokens);

	for (const task of selected) {
		const planned = plannedTrials(task, category, params.trials);
		const records: TrialRecord[] = [];
		let cutOffBy: "budget" | "abort" | undefined;
		while (records.length < planned) {
			if (signal.aborted) {
				cutOffBy = "abort";
				break;
			}
			if (budgetUsed()) {
				cutOffBy = "budget";
				break;
			}
			const record = await runTrial(task, records.length, params.execute, signal);
			records.push(record);
			tokens += record.tokens;
			spendKnown = spendKnown && record.spendKnown;
			if (record.aborted) {
				cutOffBy = "abort";
				break;
			}
		}
		aborted = cutOffBy === "abort";
		// An abort before the task's first trial leaves nothing to report for it.
		if (aborted && records.length === 0) break;
		tasks.push(summarize(task, category, planned, records, cutOffBy));
		if (aborted) break;
	}

	const budgetCut = tasks.some((task) => task.verdict === "budget-exhausted");
	return {
		category,
		startedAt,
		tasks,
		saturated: false,
		status: aborted ? "aborted" : budgetCut ? "budget-exhausted" : "completed",
	};
}
