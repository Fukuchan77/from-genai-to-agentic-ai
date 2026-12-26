// Regression: the rules a run of the evaluation set rests on, through the public API. A fake judge
// stands in for the model, so grading, the saturation warning and the fields of a report are checked
// without a network. The units behind them are tested inside `@platform/ai-core`.
import { readFileSync } from "node:fs";
import {
	type AxisVerdict,
	appendHistory,
	type CapabilityHistory,
	createFakeJudge,
	detectSaturation,
	EMPTY_HISTORY,
	type EvalTask,
	type Judge,
	parseHistory,
	type RunEvalReport,
	renderReportMarkdown,
	runEvalSuite,
	runGrader,
	serializeHistory,
	type TrialResult,
} from "@platform/ai-core/evals";
import { createScenarioModel } from "@platform/ai-core/mock";
import { createFakeClock } from "@platform/ai-core/ports";
import { describe, expect, it } from "vitest";
import {
	createTaskExecutor,
	loadSuiteTasks,
	mockSuiteModel,
	type SuiteModel,
	type SuiteTask,
} from "../../src/tasks/index";

const AXES = [
	{ id: "accuracy", description: "回答が、依頼された事実を正しく述べている" },
	{ id: "tone", description: "回答が、丁寧な言葉で書かれている" },
] as const;

const pass = (score: number): AxisVerdict => ({ verdict: "pass", score, rationale: "満たす" });
const fail = (score: number): AxisVerdict => ({ verdict: "fail", score, rationale: "満たさない" });
const unknown = (score: number): AxisVerdict => ({
	verdict: "unknown",
	score,
	rationale: "根拠が足りない",
});

type Verdicts = Readonly<Record<(typeof AXES)[number]["id"], AxisVerdict>>;

const judgeOf = (verdicts: Verdicts, seen: string[] = []): Judge =>
	createFakeJudge((axis, material) => {
		seen.push(material);
		return verdicts[axis.id as keyof Verdicts];
	});

const answerGrader = (judge: Judge) => ({
	kind: "judge" as const,
	name: "answer-quality",
	axes: AXES,
	judge,
	render: ({ finalText }: { readonly finalText: string }) => `回答: ${finalText}`,
});

function judgedTask(id: string, verdicts: Verdicts): EvalTask<null, null> {
	return {
		id,
		category: "capability",
		description: id,
		input: null,
		shouldAct: true,
		graders: [answerGrader(judgeOf(verdicts))],
	};
}

function trialResult(overrides: Partial<TrialResult<null>> = {}): TrialResult<null> {
	return {
		transcript: { steps: [] },
		outcome: { state: null, finalText: "承知しました。" },
		durationMs: 1,
		usage: { inputTokens: 1, outputTokens: 1 },
		stopReason: "completed",
		...overrides,
	};
}

function runCapability(
	tasks: readonly EvalTask<null, null>[],
	execute: () => TrialResult<null> = trialResult,
	{ trials = 1, startedAt = 0 } = {},
): Promise<RunEvalReport> {
	return runEvalSuite({
		tasks,
		category: "capability",
		execute: async () => execute(),
		trials,
		clock: createFakeClock(startedAt),
		signal: new AbortController().signal,
	});
}

/** The cells of one task's row, by column heading, as a reader of the Markdown sees them. */
function rowOf(markdown: string, taskId: string): Record<string, string> {
	const lines = markdown.split("\n").filter((line) => line.startsWith("|"));
	const cells = (line: string | undefined) =>
		(line ?? "")
			.split("|")
			.slice(1, -1)
			.map((cell) => cell.trim());
	const row = cells(lines.find((line) => line.startsWith(`| ${taskId} |`)));
	return Object.fromEntries(cells(lines[0]).map((heading, i) => [heading, row[i] ?? ""]));
}

describe("grading with a fake judge", () => {
	it("gives a score and a rationale for every axis, judged from the rendered outcome", async () => {
		const seen: string[] = [];
		const judge = judgeOf({ accuracy: pass(5), tone: pass(4) }, seen);

		const result = await runGrader(
			answerGrader(judge),
			{ state: null, finalText: "3 月 14 日です。" },
			{ steps: [] },
		);

		expect(result.axes).toEqual([
			{ axis: "accuracy", ...pass(5) },
			{ axis: "tone", ...pass(4) },
		]);
		expect(result).toMatchObject({ pass: true, score: 4.5, unknown: 0 });
		expect(seen).toEqual(["回答: 3 月 14 日です。", "回答: 3 月 14 日です。"]);
	});

	// An undecided axis is left out: it neither fails the trial, nor proves anything, nor moves the
	// score. Its count stays in the report.
	it.each<[string, Verdicts, string, number | undefined, number]>([
		["every axis passes", { accuracy: pass(5), tone: pass(4) }, "pass", 4.5, 0],
		["one axis fails", { accuracy: pass(5), tone: fail(1) }, "fail", 3, 0],
		["one passes, one is unknown", { accuracy: pass(5), tone: unknown(1) }, "pass", 5, 1],
		["one fails, one is unknown", { accuracy: fail(1), tone: unknown(5) }, "fail", 1, 1],
		["every axis is unknown", { accuracy: unknown(5), tone: unknown(5) }, "fail", undefined, 2],
	])("judges the task when %s", async (_label, verdicts, verdict, score, undecided) => {
		const report = await runCapability([judgedTask("judged", verdicts)]);

		expect(report.tasks[0]).toMatchObject({ verdict, score, unknown: undecided });
	});
});

describe("the report of a run", () => {
	it("gives each task its verdict, score, duration and tokens over all trials", async () => {
		const spent = [
			trialResult({ durationMs: 120, usage: { inputTokens: 100, outputTokens: 10 } }),
			trialResult({ durationMs: 80, usage: { inputTokens: 200, outputTokens: 20 } }),
			trialResult({ durationMs: 7, usage: { inputTokens: 3, outputTokens: 1 } }),
			trialResult({ durationMs: 8, usage: { inputTokens: 4, outputTokens: 2 } }),
		];

		const report = await runCapability(
			[
				judgedTask("good-answer", { accuracy: pass(5), tone: pass(4) }),
				judgedTask("rude-answer", { accuracy: pass(5), tone: fail(2) }),
			],
			() => spent.shift() ?? trialResult(),
			{ trials: 2 },
		);
		const markdown = renderReportMarkdown(report);

		expect(report.tasks).toMatchObject([
			{ taskId: "good-answer", verdict: "pass", score: 4.5, durationMs: 200, tokens: 330 },
			{ taskId: "rude-answer", verdict: "fail", score: 3.5, durationMs: 15, tokens: 10 },
		]);
		expect(rowOf(markdown, "good-answer")).toMatchObject({
			Verdict: "pass",
			Passed: "2/2",
			Score: "4.5",
			"Duration (ms)": "200",
			Tokens: "330",
		});
		expect(rowOf(markdown, "rude-answer")).toMatchObject({
			Verdict: "fail",
			Passed: "0/2",
			Score: "3.5",
			"Duration (ms)": "15",
			Tokens: "10",
		});
	});

	// The values above are handed to the runner. This one measures them from a task that really runs.
	it("times a task's run and counts the tokens its model used", { timeout: 30_000 }, async () => {
		const clock = createFakeClock(1_000);
		const task = loadSuiteTasks().find(({ id }) => id === "context-retains-values") as SuiteTask;
		let calls = 0;
		const modelFor = (own: SuiteTask, workspace: string) => {
			const { entry } = mockSuiteModel(own, workspace);
			const scripted = createScenarioModel({
				purpose: "chat",
				scenarios: own.script(workspace).map((scenario) => ({
					...scenario,
					turns: scenario.turns.map((turn) => ({
						...turn,
						respond: { ...turn.respond, usage: { inputTokens: 100, outputTokens: 10 } },
					})),
				})),
			});
			const spend = () => {
				calls += 1;
				clock.advanceBy(5);
			};
			const model: SuiteModel["model"] = {
				specificationVersion: "v4",
				provider: scripted.provider,
				modelId: scripted.modelId,
				supportedUrls: scripted.supportedUrls,
				doGenerate: (options) => {
					spend();
					return scripted.doGenerate(options);
				},
				doStream: (options) => {
					spend();
					return scripted.doStream(options);
				},
			};
			return { model, entry };
		};

		const report = await runEvalSuite({
			tasks: [{ ...task, category: "regression" }],
			category: "regression",
			execute: createTaskExecutor({ clock, modelFor }),
			trials: 1,
			clock,
			signal: new AbortController().signal,
		});

		expect(calls).toBeGreaterThan(0);
		expect(report.tasks[0]).toMatchObject({
			verdict: "pass",
			durationMs: calls * 5,
			tokens: calls * 110,
		});
	});
});

describe("the saturation warning", () => {
	const WARNING = /WARNING: this category is saturated/;
	const GOOD: Verdicts = { accuracy: pass(5), tone: pass(4) };
	const first = () => judgedTask("first-answer", GOOD);
	const second = () => judgedTask("second-answer", GOOD);
	const secondFailing = () => judgedTask("second-answer", { ...GOOD, tone: fail(2) });

	/** Records one capability run per entry, as the versioned history file would hold them. */
	async function historyOf(runs: readonly (readonly EvalTask<null, null>[])[]) {
		let history: CapabilityHistory = EMPTY_HISTORY;
		let last: RunEvalReport | undefined;
		for (const [day, tasks] of runs.entries()) {
			last = await runCapability(tasks, trialResult, { startedAt: (day + 1) * 86_400_000 });
			const reread = parseHistory(serializeHistory(appendHistory(history, last)));
			expect(reread.warning).toBeUndefined();
			history = reread.history;
		}
		return { history, last: last as RunEvalReport };
	}

	const rendered = (report: RunEvalReport, saturated: boolean) =>
		renderReportMarkdown({ ...report, saturated });

	it("warns once every task has passed three runs in a row", async () => {
		const all = [first(), second()];

		const { history, last } = await historyOf([all, all, all]);

		expect(detectSaturation(history)).toBe(true);
		expect(rendered(last, detectSaturation(history))).toMatch(WARNING);
	});

	it("stays quiet after two runs, unless two is the configured number", async () => {
		const all = [first(), second()];

		const { history, last } = await historyOf([all, all]);

		expect(detectSaturation(history)).toBe(false);
		expect(rendered(last, detectSaturation(history))).not.toMatch(WARNING);
		expect(detectSaturation(history, 2)).toBe(true);
	});

	it("stays quiet when one task failed within the three runs", async () => {
		const { history } = await historyOf([
			[first(), second()],
			[first(), secondFailing()],
			[first(), second()],
		]);

		expect(detectSaturation(history)).toBe(false);
	});

	it("has a committed history file that can be read", () => {
		const baseline = new URL("../../baselines/capability-history.json", import.meta.url);

		// An unreadable file only warns at run time and saturation is never judged again.
		expect(parseHistory(readFileSync(baseline, "utf8")).warning).toBeUndefined();
	});
});
