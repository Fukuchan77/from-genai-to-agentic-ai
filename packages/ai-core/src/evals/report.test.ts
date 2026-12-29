import { describe, expect, it } from "vitest";
import { renderReportMarkdown, renderReviewSheet } from "./report";
import type { EvalReport, TaskReport, Trial } from "./types";

function taskReport(overrides: Partial<TaskReport> & { taskId: string }): TaskReport {
	return {
		trials: 3,
		passed: 3,
		successRate: 1,
		score: undefined,
		durationMs: 1200,
		tokens: 4567,
		verdict: "pass",
		overTrigger: false,
		unknown: 0,
		...overrides,
	};
}

function report(tasks: readonly TaskReport[], saturated = false): EvalReport {
	return { category: "capability", startedAt: "2026-12-17T00:00:00.000Z", tasks, saturated };
}

function trial(
	taskId: string,
	index: number,
	overrides: Partial<Trial<unknown>> = {},
): Trial<unknown> {
	return {
		taskId,
		index,
		transcript: {
			steps: [
				{ toolCalls: [{ name: "searchDocs", input: { q: "x" }, risk: "read-only" }], text: "" },
				{
					toolCalls: [{ name: "deleteFile", input: { path: "/a" }, risk: "destructive" }],
					text: "done",
				},
			],
		},
		outcome: { state: { files: [] }, finalText: "All finished." },
		durationMs: 10,
		usage: { inputTokens: 1, outputTokens: 2 },
		stopReason: "completed",
		...overrides,
	};
}

/** The table row that starts with the given task id cell. */
function rowOf(markdown: string, taskId: string): string[] {
	const line = markdown.split("\n").find((l) => l.startsWith(`| ${taskId} |`));
	if (line === undefined) throw new Error(`no row for ${taskId}`);
	return line
		.slice(1, -1)
		.split(/(?<!\\)\|/)
		.map((cell) => cell.trim());
}

function headerOf(markdown: string): string[] {
	const line = markdown.split("\n").find((l) => l.startsWith("| Task |"));
	if (line === undefined) throw new Error("no header");
	return line
		.slice(1, -1)
		.split("|")
		.map((cell) => cell.trim());
}

describe("renderReportMarkdown", () => {
	const markdown = renderReportMarkdown(
		report([
			taskReport({ taskId: "t-a", score: 0.75, unknown: 2 }),
			taskReport({
				taskId: "t-b",
				verdict: "fail",
				passed: 1,
				successRate: 1 / 3,
				overTrigger: true,
				tokens: 99,
				durationMs: 5,
			}),
		]),
	);

	it("has one column per measure, including the token usage", () => {
		expect(headerOf(markdown)).toEqual([
			"Task",
			"Verdict",
			"Passed",
			"Success rate",
			"Score",
			"Duration (ms)",
			"Tokens",
			"Over-trigger",
			"Unknown",
		]);
	});

	it("fills each row from the task report", () => {
		expect(rowOf(markdown, "t-a")).toEqual([
			"t-a",
			"pass",
			"3/3",
			"100%",
			"0.75",
			"1200",
			"4567",
			"-",
			"2",
		]);
		expect(rowOf(markdown, "t-b")).toEqual([
			"t-b",
			"fail",
			"1/3",
			"33%",
			"-",
			"5",
			"99",
			"OVER-TRIGGER",
			"0",
		]);
	});

	it("shows the category and start time", () => {
		expect(markdown).toContain("capability");
		expect(markdown).toContain("2026-12-17T00:00:00.000Z");
	});

	it("warns that the category is saturated only when it is", () => {
		const saturated = renderReportMarkdown(report([taskReport({ taskId: "t-a" })], true));
		expect(saturated).toMatch(/saturated/i);
		expect(markdown).not.toMatch(/saturated/i);
	});

	it("keeps a task id from breaking the table or the heading structure", () => {
		const out = renderReportMarkdown(report([taskReport({ taskId: "a|b\n# evil" })]));
		const rows = out.split("\n").filter((l) => l.startsWith("| a"));
		expect(rows).toHaveLength(1);
		expect(out).not.toContain("\n# evil");
	});

	it("says so when no task ran", () => {
		expect(renderReportMarkdown(report([]))).toMatch(/no tasks/i);
	});

	it("notes a run that stopped early", () => {
		const out = renderReportMarkdown({
			...report([taskReport({ taskId: "t" })]),
			status: "aborted",
		});
		expect(out).toMatch(/aborted/);
	});
});

describe("renderReviewSheet", () => {
	const rep = report([
		taskReport({ taskId: "t-a", verdict: "pass" }),
		taskReport({ taskId: "t-b", verdict: "fail", passed: 0, successRate: 0 }),
	]);
	const trials = [trial("t-a", 0), trial("t-a", 1), trial("t-b", 0, { stopReason: "step-limit" })];
	const sheet = renderReviewSheet(rep, trials);

	it("lists the tool calls of each trial in order", () => {
		const first = sheet.indexOf("searchDocs");
		const second = sheet.indexOf("deleteFile");
		expect(first).toBeGreaterThan(-1);
		expect(second).toBeGreaterThan(first);
		expect(sheet).toContain("read-only");
		expect(sheet).toContain("destructive");
	});

	it("does not copy tool inputs into the sheet", () => {
		const secret = renderReviewSheet(rep, [
			trial("t-a", 0, {
				transcript: {
					steps: [
						{
							toolCalls: [{ name: "call", input: { token: "sk-live-123" }, risk: "write" }],
							text: "",
						},
					],
				},
			}),
		]);
		expect(secret).toContain("call");
		expect(secret).not.toContain("sk-live-123");
	});

	it("summarizes the outcome", () => {
		expect(sheet).toContain("All finished.");
		expect(sheet).toContain("step-limit");
	});

	it("gives every task a blank judgment for the SME", () => {
		expect(sheet.match(/SME verdict \(pass \/ fail\): _{3,}/g)).toHaveLength(2);
		expect(sheet.match(/SME notes: _{3,}/g)).toHaveLength(2);
	});

	it("shows the automatic verdict of each task", () => {
		expect(sheet).toMatch(/t-a[\s\S]*Automatic verdict: pass[\s\S]*t-b/);
		expect(sheet).toMatch(/t-b[\s\S]*Automatic verdict: fail/);
	});

	it("keeps a final text with code fences inside its own block", () => {
		const out = renderReviewSheet(rep, [
			trial("t-a", 0, { outcome: { state: null, finalText: "x\n```\n# Injected heading\n" } }),
		]);
		const line = out.split("\n").find((l) => l.includes("# Injected heading"));
		expect(line).toBeDefined();
		const open = out.split("\n").filter((l) => /^`{4,}$/.test(l));
		expect(open.length).toBeGreaterThanOrEqual(2);
	});

	it("truncates a long final text", () => {
		const out = renderReviewSheet(rep, [
			trial("t-a", 0, { outcome: { state: null, finalText: "z".repeat(50_000) } }),
		]);
		expect(out.length).toBeLessThan(10_000);
		expect(out).toMatch(/truncated/);
	});

	it("says when a task has no trials", () => {
		const out = renderReviewSheet(rep, []);
		expect(out.match(/No trials recorded/g)).toHaveLength(2);
		expect(out.match(/SME verdict/g)).toHaveLength(2);
	});

	it("says when a trial made no tool calls", () => {
		const out = renderReviewSheet(rep, [
			trial("t-a", 0, { transcript: { steps: [{ toolCalls: [], text: "hi" }] } }),
		]);
		expect(out).toMatch(/no tool calls/i);
	});

	it("ignores trials of tasks that are not in the report", () => {
		const out = renderReviewSheet(rep, [trial("other", 0)]);
		expect(out).not.toContain("other");
	});
});
