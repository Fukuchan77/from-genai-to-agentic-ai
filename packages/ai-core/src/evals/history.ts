import { PlatformError } from "../errors";
import type { CapabilityHistory, EvalReport, HistoryRun, TaskVerdict } from "./types";

/** Consecutive passing runs that make a category saturated and a task ready to graduate. */
export const DEFAULT_STREAK_RUNS = 3;

/**
 * The file keeps this many runs at most: older ones are dropped on append so the versioned file
 * cannot grow forever. A streak is never longer than this, so dropping them cannot change a verdict.
 */
export const MAX_HISTORY_RUNS = 200;

const MAX_TASKS_PER_RUN = 100;
const MAX_TASK_ID_LENGTH = 100;
/** Larger than a full file (`MAX_HISTORY_RUNS` runs of `MAX_TASKS_PER_RUN` tasks) with room to spare. */
const MAX_TEXT_LENGTH = 4 * 1024 * 1024;

const VERDICTS: ReadonlySet<string> = new Set<TaskVerdict>(["pass", "fail", "budget-exhausted"]);

export const EMPTY_HISTORY: CapabilityHistory = Object.freeze({ runs: Object.freeze([]) });

/**
 * Error messages and warnings are fixed strings: the history is read from a versioned file that
 * anyone can edit, so no part of it is echoed.
 */
function invalid(reason: string): never {
	throw new PlatformError("invalid-request", `The evaluation history is invalid: ${reason}.`);
}

const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Only the canonical `toISOString` form, so comparing the strings compares the times. */
function isTimestamp(value: unknown): value is string {
	if (typeof value !== "string" || !TIMESTAMP_PATTERN.test(value)) return false;
	const time = Date.parse(value);
	return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when `value` has exactly these own keys: an unknown key, `__proto__` included, is a defect. */
function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
	const own = Object.keys(value);
	return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function compareCodeUnits(a: string, b: string): number {
	if (a < b) return -1;
	return a > b ? 1 : 0;
}

/**
 * Builds a clean run from untrusted parts, or throws. Tasks are written in id order so a re-run
 * changes few lines of the file.
 */
function buildRun(at: unknown, tasks: unknown, taskKind: "history" | "report"): HistoryRun {
	if (!isTimestamp(at)) invalid("a run has no canonical UTC start time");
	if (!Array.isArray(tasks) || tasks.length === 0) invalid("a run has no tasks");
	if (tasks.length > MAX_TASKS_PER_RUN) invalid("a run has too many tasks");
	const seen = new Set<string>();
	const built = tasks.map((task: unknown) => {
		if (!isRecord(task)) invalid("a task entry is not an object");
		const { taskId, verdict } = task;
		if (taskKind === "history" && !hasExactKeys(task, ["taskId", "verdict"])) {
			invalid("a task entry has unexpected fields");
		}
		if (typeof taskId !== "string" || taskId.length === 0 || taskId.length > MAX_TASK_ID_LENGTH) {
			invalid("a task id is not a short non-empty string");
		}
		if (typeof verdict !== "string" || !VERDICTS.has(verdict)) invalid("a verdict is not known");
		if (seen.has(taskId)) invalid("a run lists a task twice");
		seen.add(taskId);
		return Object.freeze({ taskId, verdict: verdict as TaskVerdict });
	});
	built.sort((a, b) => compareCodeUnits(a.taskId, b.taskId));
	return Object.freeze({ at, tasks: Object.freeze(built) });
}

function freezeHistory(runs: readonly HistoryRun[]): CapabilityHistory {
	return Object.freeze({ runs: Object.freeze([...runs]) });
}

/** Sorts by time; runs with the same time keep their array order (the sort is stable). */
function inTimeOrder(runs: readonly HistoryRun[]): HistoryRun[] {
	return [...runs].sort((a, b) => compareCodeUnits(a.at, b.at));
}

/** Validates an untrusted list of runs into a frozen, time-ordered history, or throws. */
function buildHistory(runs: unknown): CapabilityHistory {
	if (!Array.isArray(runs)) invalid("runs is not a list");
	if (runs.length > MAX_HISTORY_RUNS) invalid("there are too many runs");
	const built = runs.map((run: unknown) => {
		if (!isRecord(run) || !hasExactKeys(run, ["at", "tasks"]))
			invalid("a run has unexpected fields");
		return buildRun(run.at, run.tasks, "history");
	});
	const ordered = inTimeOrder(built);
	for (let i = 1; i < ordered.length; i++) {
		if (ordered[i]?.at === ordered[i - 1]?.at) invalid("two runs share a start time");
	}
	return freezeHistory(ordered);
}

function assertRuns(runs: number): void {
	if (!Number.isInteger(runs) || runs < 1 || runs > MAX_HISTORY_RUNS) {
		throw new PlatformError(
			"invalid-request",
			`The number of runs must be an integer from 1 to ${MAX_HISTORY_RUNS}.`,
		);
	}
}

/** Task id -> whether every entry for it in the run passed. A repeated id with one failure fails. */
function passByTask(run: HistoryRun): Map<string, boolean> {
	const result = new Map<string, boolean>();
	for (const { taskId, verdict } of run.tasks) {
		result.set(taskId, (result.get(taskId) ?? true) && verdict === "pass");
	}
	return result;
}

/**
 * The tasks of the newest run that passed in each of the last `runs` runs. A task absent from a run
 * of the window, or `fail`, or `budget-exhausted` there, has no streak: only a pass counts. Runs are
 * ordered by time, not array position. Returns the size of the newest run too, so the caller can
 * tell "all" from "some".
 */
function streak(
	history: CapabilityHistory,
	runs: number,
): { readonly tasks: readonly string[]; readonly current: number } {
	assertRuns(runs);
	const ordered = inTimeOrder(history.runs);
	const newest = ordered.at(-1);
	if (newest === undefined) return { tasks: [], current: 0 };
	const current = passByTask(newest);
	if (ordered.length < runs) return { tasks: [], current: current.size };
	const window = ordered.slice(-runs).map(passByTask);
	const tasks = [...current.keys()].filter((id) => window.every((run) => run.get(id) === true));
	return { tasks, current: current.size };
}

/**
 * True when every task of the current capability set (the tasks of the newest run) passed in each
 * of the last `runs` runs. False for an empty history, for fewer than `runs` runs, and for an
 * empty newest run: nothing proves saturation there. A task that is new in the newest run has no
 * streak, so it blocks saturation until it has passed `runs` times.
 */
export function detectSaturation(history: CapabilityHistory, runs = DEFAULT_STREAK_RUNS): boolean {
	const { tasks, current } = streak(history, runs);
	return current > 0 && tasks.length === current;
}

/** Task ids that passed in each of the last `runs` runs, in code-unit order, without duplicates. */
export function proposeGraduation(
	history: CapabilityHistory,
	runs = DEFAULT_STREAK_RUNS,
): readonly string[] {
	return [...streak(history, runs).tasks].sort(compareCodeUnits);
}

/**
 * Returns a new history with this capability report added. Only capability runs belong here: a
 * regression run says nothing about saturation. The oldest runs are dropped beyond the cap.
 */
export function appendHistory(history: CapabilityHistory, report: EvalReport): CapabilityHistory {
	if (report.category !== "capability") invalid("only capability reports are recorded");
	const existing = buildHistory(history.runs);
	const run = buildRun(
		report.startedAt,
		Array.isArray(report.tasks)
			? report.tasks.map((task) => ({ taskId: task.taskId, verdict: task.verdict }))
			: report.tasks,
		"report",
	);
	if (existing.runs.some((other) => other.at === run.at))
		invalid("a run with this start time exists");
	const ordered = inTimeOrder([...existing.runs, run]);
	return freezeHistory(ordered.slice(-MAX_HISTORY_RUNS));
}

/** Stable key order, tab indentation and a trailing newline, as the formatter writes the file. */
export function serializeHistory(history: CapabilityHistory): string {
	const plain = {
		runs: history.runs.map((run) => ({
			at: run.at,
			tasks: run.tasks.map((task) => ({ taskId: task.taskId, verdict: task.verdict })),
		})),
	};
	return `${JSON.stringify(plain, null, "\t")}\n`;
}

export interface ParsedHistory {
	readonly history: CapabilityHistory;
	/** Set when the text could not be used; the caller keeps running and does not judge saturation. */
	readonly warning?: string;
}

function unusable(reason: string): ParsedHistory {
	return {
		history: EMPTY_HISTORY,
		warning: `The capability history ${reason}; saturation is not judged and the file is ignored.`,
	};
}

/**
 * Reads the history file's text. A broken file never throws: it gives an empty history and a
 * warning that names the kind of defect but quotes nothing from the file.
 */
export function parseHistory(text: string): ParsedHistory {
	if (typeof text !== "string") return unusable("could not be read");
	if (text.length > MAX_TEXT_LENGTH) return unusable("is too large");
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return unusable("is not valid JSON");
	}
	try {
		if (!isRecord(json) || !hasExactKeys(json, ["runs"])) invalid("the top level is not { runs }");
		return { history: buildHistory(json.runs) };
	} catch (error) {
		if (error instanceof PlatformError) return unusable("does not have the expected format");
		throw error;
	}
}
