import type { RunStatus } from "./runner";
import type { EvalReport, TaskReport, Trial } from "./types";

/** A final text longer than this is cut: the sheet is read by a person, not replayed. */
const MAX_FINAL_TEXT_CHARS = 2000;
/** A task id or tool name longer than this is cut before it reaches the Markdown. */
const MAX_LABEL_CHARS = 200;

/**
 * Makes a value safe inside one Markdown table cell or one line of prose: task ids, tool names and
 * the like come from files and models, so a pipe, a line break or a leading `#` must not change the
 * structure of the page.
 */
function inline(value: string): string {
	const flat = value.replace(/\s+/g, " ").trim();
	const cut = flat.length > MAX_LABEL_CHARS ? `${flat.slice(0, MAX_LABEL_CHARS)}...` : flat;
	return cut.replace(/[\\|`]/g, (char) => `\\${char}`);
}

function percent(rate: number): string {
	return `${Math.round(rate * 100)}%`;
}

const COLUMNS = [
	"Task",
	"Verdict",
	"Passed",
	"Success rate",
	"Score",
	"Duration (ms)",
	"Tokens",
	"Over-trigger",
	"Unknown",
] as const;

function row(task: TaskReport): string {
	const cells = [
		inline(task.taskId),
		task.verdict,
		`${task.passed}/${task.trials}`,
		percent(task.successRate),
		task.score === undefined ? "-" : String(task.score),
		String(task.durationMs),
		String(task.tokens),
		task.overTrigger ? "OVER-TRIGGER" : "-",
		String(task.unknown),
	];
	return `| ${cells.join(" | ")} |`;
}

/** The report as Markdown: one table row per task, and a warning when the category is saturated. */
export function renderReportMarkdown(report: EvalReport & { readonly status?: RunStatus }): string {
	const lines = [`# Evaluation report: ${report.category}`, "", `Started at: ${report.startedAt}`];
	const { status } = report;
	if (status !== undefined && status !== "completed") {
		lines.push("", `Run status: ${status}. Some tasks may not have run all their trials.`);
	}
	if (report.saturated) {
		lines.push(
			"",
			"> WARNING: this category is saturated. Every task passed in the last consecutive runs, so it no longer separates a good change from a bad one. Graduate the tasks to the regression set and add harder ones.",
		);
	}
	lines.push("");
	if (report.tasks.length === 0) {
		lines.push("No tasks were run.");
	} else {
		lines.push(
			`| ${COLUMNS.join(" | ")} |`,
			`| ${COLUMNS.map(() => "---").join(" | ")} |`,
			...report.tasks.map(row),
		);
	}
	return `${lines.join("\n")}\n`;
}

/** A code fence longer than any backtick run in `text`, so the text cannot close it early. */
function fenced(text: string): string {
	const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(Math.max(4, longest + 1));
	return `${fence}\n${text}\n${fence}`;
}

function summarizeFinalText(text: string): string {
	if (text.length <= MAX_FINAL_TEXT_CHARS) return text;
	return `${text.slice(0, MAX_FINAL_TEXT_CHARS)}\n[truncated: ${text.length - MAX_FINAL_TEXT_CHARS} more characters]`;
}

/**
 * Tool names and risks only: the inputs can hold credentials or private data, and the sheet is a
 * file a person shares.
 */
function renderTranscript(trial: Trial<unknown>): string[] {
	const calls = trial.transcript.steps.flatMap((step) => step.toolCalls);
	if (calls.length === 0) return ["Tool calls: no tool calls."];
	return [
		"Tool calls:",
		...calls.map((call, i) => `${i + 1}. \`${inline(call.name)}\` (${call.risk})`),
	];
}

function renderTrial(trial: Trial<unknown>): string[] {
	return [
		`#### Trial ${trial.index + 1}`,
		"",
		`Stop reason: ${trial.stopReason}`,
		"",
		...renderTranscript(trial),
		"",
		"Outcome (final text):",
		"",
		fenced(summarizeFinalText(trial.outcome.finalText)),
		"",
	];
}

/**
 * The sheet a Human SME fills in: per task the automatic verdict, each trial's tool-call sequence
 * and outcome summary, and blank lines for the SME's own judgment.
 */
export function renderReviewSheet(report: EvalReport, trials: readonly Trial<unknown>[]): string {
	const lines = [`# Review sheet: ${report.category}`, "", `Started at: ${report.startedAt}`, ""];
	for (const task of report.tasks) {
		lines.push(`## ${inline(task.taskId)}`, "", `Automatic verdict: ${task.verdict}`, "");
		const own = trials
			.filter((trial) => trial.taskId === task.taskId)
			.sort((a, b) => a.index - b.index);
		if (own.length === 0) lines.push("No trials recorded.", "");
		for (const trial of own) lines.push(...renderTrial(trial));
		lines.push(
			"SME verdict (pass / fail): ______________________",
			"",
			"SME notes: ______________________________________",
			"",
		);
	}
	return `${lines.join("\n")}`;
}
