import { parseArgs } from "node:util";
import { describe, expect, it } from "vitest";
import { PlatformError } from "../errors";
import { createFakeClock } from "../ports/clock";
import { createObjectModel } from "../testing/mock-models";
import * as evals from "./index";
import {
	acceptArgsSchema,
	appendHistory,
	buildCandidateFile,
	candidateFileSchema,
	capabilityArgsSchema,
	EMPTY_HISTORY,
	type EvalCandidate,
	type EvalReport,
	type EvalTask,
	evalCandidateSchema,
	graduateArgsSchema,
	MAX_CANDIDATE_DESCRIPTION_LENGTH,
	MAX_CANDIDATE_INPUT_LENGTH,
	MAX_MANIFEST_CAPABILITY_TASKS,
	MAX_MANIFEST_TASKS,
	MAX_SYNTHESIZE_COUNT,
	MAX_TRIALS,
	manifestSchema,
	parseCandidateFile,
	parseManifest,
	parseReportFile,
	renderReviewSheet,
	reviewArgsSchema,
	runEvalSuite,
	synthesizeArgsSchema,
	synthesizeEvalTasks,
	type Trial,
	taskIdSchema,
} from "./index";

const candidate = (over: Record<string, unknown> = {}) => ({
	id: "reset-password",
	description: "パスワードリセットの依頼を処理する",
	input: "パスワードを忘れました。リセットしてください。",
	shouldAct: true,
	...over,
});

/** Count arguments arrive as text; none of these spellings may be read as a number. */
const BAD_COUNTS: readonly unknown[] = [
	"",
	" ",
	"0",
	"00",
	"-1",
	"+3",
	"03",
	"1.5",
	"3.0",
	"1e9",
	"1e1",
	"0x10",
	" 3 ",
	"3\n",
	"NaN",
	"Infinity",
	"３",
	"9".repeat(10_000),
	3,
	true,
	null,
];

const BAD_IDS: readonly unknown[] = [
	"",
	" ",
	"a b",
	"Reset",
	"a_b",
	"__proto__",
	"constructor",
	"prototype",
	"-a",
	"../escape",
	"a/b",
	"a.b",
	"a\n",
	"a".repeat(101),
	1,
];

function failsWith(run: () => unknown): PlatformError {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(PlatformError);
		return error as PlatformError;
	}
	throw new Error("expected a PlatformError");
}

describe("taskIdSchema", () => {
	it("accepts short kebab-case ids, up to the length the history accepts", () => {
		for (const id of ["a", "helpdesk-reset-password", "m4-3", "a".repeat(100)]) {
			expect(taskIdSchema.safeParse(id).success, id).toBe(true);
		}
		const id = "a".repeat(100);
		const report: EvalReport = {
			category: "capability",
			startedAt: "2026-12-01T00:00:00.000Z",
			saturated: false,
			tasks: [
				{
					taskId: id,
					trials: 1,
					passed: 1,
					successRate: 1,
					score: undefined,
					durationMs: 0,
					tokens: 0,
					verdict: "pass",
					overTrigger: false,
					unknown: 0,
				},
			],
		};
		expect(appendHistory(EMPTY_HISTORY, report).runs).toHaveLength(1);
	});

	it("rejects ids that could break a file name or an object key", () => {
		for (const id of BAD_IDS) {
			expect(taskIdSchema.safeParse(id).success, JSON.stringify(id)).toBe(false);
		}
	});
});

describe("CLI argument schemas", () => {
	it("turns --trials into a number within the runner's limit", () => {
		expect(capabilityArgsSchema.parse({ trials: "1" })).toEqual({ trials: 1 });
		expect(capabilityArgsSchema.parse({ trials: String(MAX_TRIALS), task: "a" })).toEqual({
			trials: MAX_TRIALS,
			task: "a",
		});
		expect(capabilityArgsSchema.parse({})).toEqual({});
		for (const trials of [...BAD_COUNTS, String(MAX_TRIALS + 1)]) {
			expect(capabilityArgsSchema.safeParse({ trials }).success, String(trials)).toBe(false);
		}
	});

	it("turns --count into a number within the synthesizer's limit", () => {
		expect(synthesizeArgsSchema.parse({ brief: "brief.md", count: "1" })).toEqual({
			brief: "brief.md",
			count: 1,
		});
		expect(
			synthesizeArgsSchema.parse({ brief: "brief.md", count: String(MAX_SYNTHESIZE_COUNT) }).count,
		).toBe(MAX_SYNTHESIZE_COUNT);
		for (const count of [...BAD_COUNTS, String(MAX_SYNTHESIZE_COUNT + 1), undefined]) {
			expect(
				synthesizeArgsSchema.safeParse({ brief: "brief.md", count }).success,
				String(count),
			).toBe(false);
		}
	});

	it("says which range a rejected count must be in, without quoting the value", () => {
		const result = capabilityArgsSchema.safeParse({ trials: "sk-secret-value" });
		expect(result.success).toBe(false);
		const text = JSON.stringify(result.error?.issues);
		expect(text).toContain(`1 to ${MAX_TRIALS}`);
		expect(text).not.toContain("sk-secret-value");
	});

	it("requires a usable file path for --report, --brief and --candidates", () => {
		const path = "reports/2026-12-01T00-00-00.000Z.json";
		expect(reviewArgsSchema.parse({ report: path })).toEqual({ report: path });
		expect(reviewArgsSchema.parse({ report: "/abs/dir with space/r.json" }).report).toBe(
			"/abs/dir with space/r.json",
		);
		for (const report of ["", "   ", "a\0b", "a\nb", "a".repeat(4097), 1, undefined]) {
			expect(reviewArgsSchema.safeParse({ report }).success, JSON.stringify(report)).toBe(false);
			expect(synthesizeArgsSchema.safeParse({ brief: report, count: "1" }).success).toBe(false);
			expect(acceptArgsSchema.safeParse({ candidates: report, ids: "a" }).success).toBe(false);
		}
	});

	it("requires a valid task id for --task", () => {
		expect(graduateArgsSchema.parse({ task: "a-1" })).toEqual({ task: "a-1" });
		for (const task of [...BAD_IDS, undefined]) {
			expect(graduateArgsSchema.safeParse({ task }).success, JSON.stringify(task)).toBe(false);
			if (task !== undefined) {
				expect(capabilityArgsSchema.safeParse({ task }).success, JSON.stringify(task)).toBe(false);
			}
		}
	});

	it("splits --ids on commas into distinct candidate ids", () => {
		expect(acceptArgsSchema.parse({ candidates: "c.json", ids: "a" }).ids).toEqual(["a"]);
		expect(acceptArgsSchema.parse({ candidates: "c.json", ids: "b,a" }).ids).toEqual(["b", "a"]);
		const most = Array.from({ length: MAX_SYNTHESIZE_COUNT }, (_, i) => `id-${i}`);
		expect(acceptArgsSchema.parse({ candidates: "c.json", ids: most.join(",") }).ids).toEqual(most);
		const bad = [
			"",
			",",
			"a,",
			",a",
			"a,,b",
			"a, b",
			"a,a",
			"a,__proto__",
			[...most, "extra"].join(","),
			"a,".repeat(1_000_000),
			["a"],
			undefined,
		];
		for (const ids of bad) {
			expect(
				acceptArgsSchema.safeParse({ candidates: "c.json", ids }).success,
				String(ids).slice(0, 40),
			).toBe(false);
		}
	});

	it("rejects an option the command does not have", () => {
		const cases = [
			[capabilityArgsSchema, {}],
			[reviewArgsSchema, { report: "r.json" }],
			[graduateArgsSchema, { task: "a" }],
			[synthesizeArgsSchema, { brief: "b.md", count: "1" }],
			[acceptArgsSchema, { candidates: "c.json", ids: "a" }],
		] as const;
		for (const [schema, args] of cases) {
			expect(schema.safeParse(args).success).toBe(true);
			expect(schema.safeParse({ ...args, extra: "1" }).success).toBe(false);
		}
	});

	it("accepts the values object node:util parseArgs returns", () => {
		const { values } = parseArgs({
			args: ["--trials", "5", "--task=a"],
			options: { trials: { type: "string" }, task: { type: "string" } },
		});
		expect(capabilityArgsSchema.parse(values)).toEqual({ trials: 5, task: "a" });
	});
});

describe("manifest", () => {
	it("maps task ids to one of the two categories", () => {
		const manifest = { a: "capability", "b-2": "regression" };
		expect(manifestSchema.parse(manifest)).toEqual(manifest);
		expect(parseManifest(JSON.stringify(manifest, null, "\t"))).toEqual(manifest);
		expect(parseManifest("{}")).toEqual({});
		expect(Object.isFrozen(parseManifest("{}"))).toBe(true);
	});

	it("rejects a category outside the vocabulary", () => {
		for (const value of ["smoke", "Capability", "", 1, null, ["regression"]]) {
			expect(manifestSchema.safeParse({ a: value }).success, JSON.stringify(value)).toBe(false);
			failsWith(() => parseManifest(JSON.stringify({ a: value })));
		}
	});

	it("rejects a key that is not a task id, __proto__ included, instead of dropping it", () => {
		for (const key of ["__proto__", "constructor", "", "A", "a b"]) {
			const text = `{${JSON.stringify(key)}:"regression","ok":"capability"}`;
			failsWith(() => parseManifest(text));
			expect(manifestSchema.safeParse(JSON.parse(text)).success, key).toBe(false);
		}
	});

	it("rejects a task listed twice, which JSON.parse would silently settle", () => {
		for (const text of [
			'{"a":"regression","a":"capability"}',
			'{"a":"regression","b":"capability","\\u0061":"capability"}',
			'{"a":1,"a":"regression"}',
			'{"a":{"a":"x"},"a":"regression"}',
		]) {
			expect(failsWith(() => parseManifest(text)).message).toContain("more than once");
		}
	});

	it("bounds the number of tasks, and the capability tasks to what one history run holds", () => {
		const entries = (count: number, category: string) =>
			Object.fromEntries(Array.from({ length: count }, (_, i) => [`t-${i}`, category]));
		const capability = entries(MAX_MANIFEST_CAPABILITY_TASKS, "capability");
		expect(manifestSchema.safeParse(capability).success).toBe(true);
		expect(manifestSchema.safeParse({ ...capability, extra: "capability" }).success).toBe(false);
		expect(manifestSchema.safeParse({ ...capability, extra: "regression" }).success).toBe(true);
		expect(manifestSchema.safeParse(entries(MAX_MANIFEST_TASKS, "regression")).success).toBe(true);
		expect(manifestSchema.safeParse(entries(MAX_MANIFEST_TASKS + 1, "regression")).success).toBe(
			false,
		);
		expect(MAX_MANIFEST_CAPABILITY_TASKS).toBe(100);
	});

	it("rejects text that is not a JSON object without quoting it", () => {
		for (const text of ["", "not json sk-secret", "[]", "null", '"a"', "1", "{"]) {
			expect(failsWith(() => parseManifest(text)).message).not.toContain("sk-secret");
		}
		expect(failsWith(() => parseManifest(`{}${" ".repeat(2 * 1024 * 1024)}`)).message).toContain(
			"too large",
		);
	});
});

describe("synthesis candidates", () => {
	it("requires every field, shouldAct included", () => {
		expect(evalCandidateSchema.parse(candidate())).toEqual(candidate());
		for (const field of ["id", "description", "input", "shouldAct"]) {
			const partial: Record<string, unknown> = candidate();
			delete partial[field];
			expect(evalCandidateSchema.safeParse(partial).success, field).toBe(false);
		}
	});

	it("rejects wrong types, blank or oversized text, bad ids and extra fields", () => {
		const bad = [
			{ shouldAct: "true" },
			{ shouldAct: 1 },
			{ id: "__proto__" },
			{ description: "" },
			{ description: " \n " },
			{ description: "a".repeat(MAX_CANDIDATE_DESCRIPTION_LENGTH + 1) },
			{ input: "" },
			{ input: "　" },
			{ input: "a".repeat(MAX_CANDIDATE_INPUT_LENGTH + 1) },
			{ input: { text: "a" } },
			{ category: "regression" },
		];
		for (const over of bad) {
			expect(
				evalCandidateSchema.safeParse(candidate(over)).success,
				JSON.stringify(over).slice(0, 40),
			).toBe(false);
		}
	});

	it("is usable as the synthesizer's schema, and the model is told every field is required", async () => {
		const model = createObjectModel(candidate());
		const candidates = await synthesizeEvalTasks({
			model,
			brief: "ヘルプデスクの課題",
			count: 1,
			schema: evalCandidateSchema,
		});
		expect(candidates).toEqual([candidate()]);
		const format = model.doGenerateCalls[0]?.responseFormat;
		expect(format?.type).toBe("json");
		const json = format?.type === "json" ? format.schema : undefined;
		expect([...(json?.required ?? [])].sort()).toEqual(["description", "id", "input", "shouldAct"]);
	});

	it("builds a candidate file that reads back, renaming ids the model repeated", () => {
		const long = "a".repeat(100);
		const file = buildCandidateFile([
			candidate({ id: "a" }),
			candidate({ id: "a", input: "二つ目" }),
			candidate({ id: "a-2", input: "三つ目" }),
			candidate({ id: long }),
			candidate({ id: long, input: "四つ目" }),
		] as EvalCandidate[]);
		expect(file.candidates.map((entry) => entry.id)).toEqual([
			"a",
			"a-2",
			"a-2-2",
			long,
			`${"a".repeat(98)}-2`,
		]);
		expect(parseCandidateFile(JSON.stringify(file))).toEqual(file);
		expect(buildCandidateFile([])).toEqual({ candidates: [] });
	});

	it("does not build a file from more candidates than one synthesis makes", () => {
		const many = Array.from({ length: MAX_SYNTHESIZE_COUNT + 1 }, () => candidate());
		failsWith(() => buildCandidateFile(many as EvalCandidate[]));
	});

	it("rejects a candidate file with a repeated id, a bad entry or too many entries", () => {
		const files = [
			{ candidates: [candidate(), candidate()] },
			{ candidates: [candidate({ shouldAct: undefined })] },
			{
				candidates: Array.from({ length: MAX_SYNTHESIZE_COUNT + 1 }, (_, i) =>
					candidate({ id: `c-${i}` }),
				),
			},
			{ candidates: [], extra: 1 },
			[candidate()],
			{},
		];
		for (const file of files) failsWith(() => parseCandidateFile(JSON.stringify(file)));
		failsWith(() => parseCandidateFile("{"));
		failsWith(() => parseCandidateFile(" ".repeat(5 * 1024 * 1024)));
	});

	// Collecting one issue per element would exhaust memory on a large corrupt file.
	it("stops at the first bad entry of a list instead of collecting an issue for each", () => {
		const entries = [candidate(), 1, 2, 3].map((entry) => entry);
		const result = candidateFileSchema.safeParse({ candidates: entries });
		expect(result.error?.issues).toHaveLength(1);
		expect(result.error?.issues[0]?.path.slice(0, 2)).toEqual(["candidates", 1]);
		const tooMany = Array.from({ length: MAX_SYNTHESIZE_COUNT + 1 }, () => 1);
		expect(candidateFileSchema.safeParse({ candidates: tooMany }).error?.issues).toHaveLength(1);
	});

	it("names the defective field but not its content", () => {
		const text = JSON.stringify({ candidates: [candidate({ shouldAct: "sk-secret" })] });
		const { message } = failsWith(() => parseCandidateFile(text));
		expect(message).toContain("candidates.0.shouldAct");
		expect(message).not.toContain("sk-secret");
	});
});

describe("report file", () => {
	const task: EvalTask<string, { done: boolean }> = {
		id: "reset-password",
		category: "capability",
		description: "reset",
		input: "reset my password",
		shouldAct: true,
		graders: [
			{
				kind: "code",
				name: "done",
				grade: (outcome) => ({ pass: outcome.state.done, reason: "state", unknown: 0, axes: [] }),
			},
		],
	};

	async function runOnce() {
		const trials: Trial<unknown>[] = [];
		const report = await runEvalSuite({
			tasks: [task],
			category: "capability",
			execute: async (current, index) => {
				const result = {
					transcript: {
						steps: [
							{
								toolCalls: [{ name: "resetPassword", input: { id: 1 }, risk: "write" as const }],
								text: "ok",
							},
						],
					},
					outcome: { state: { done: true }, finalText: "done" },
					durationMs: 5,
					usage: { inputTokens: 2, outputTokens: 3 },
					stopReason: "completed" as const,
				};
				trials.push({ ...result, taskId: current.id, index });
				return result;
			},
			trials: 2,
			clock: createFakeClock(0),
			signal: new AbortController().signal,
		});
		return { report, trials };
	}

	it("reads back what the runner produced, ready for the review sheet", async () => {
		const written = await runOnce();
		const read = parseReportFile(JSON.stringify(written));
		expect(read.report).toEqual(written.report);
		expect(read.trials).toEqual(written.trials);
		// A task with no judged axis has no score; JSON drops the key.
		expect(read.report.tasks[0]).toHaveProperty("score", undefined);
		expect(renderReviewSheet(read.report, read.trials)).toBe(
			renderReviewSheet(written.report, written.trials),
		);
	});

	it("keeps why trials failed and why the run stopped", async () => {
		const { report, trials } = await runOnce();
		const failed = {
			...report,
			status: "aborted" as const,
			tasks: report.tasks.map((entry) => ({
				...entry,
				score: 4.5,
				failures: [{ trial: 0, reason: "run-timeout" as const }],
			})),
		};
		const read = parseReportFile(JSON.stringify({ report: failed, trials }));
		expect(read.report).toEqual(failed);
		const unknownReason = JSON.stringify({ report: failed, trials }).replace(
			"run-timeout",
			"sk-secret",
		);
		expect(failsWith(() => parseReportFile(unknownReason)).message).not.toContain("sk-secret");
	});

	it("reads a report that records no failures and no run status", async () => {
		const { report, trials } = await runOnce();
		const plain: EvalReport = {
			category: report.category,
			startedAt: report.startedAt,
			saturated: true,
			tasks: report.tasks.map(({ failures: _failures, ...entry }) => entry),
		};
		expect(parseReportFile(JSON.stringify({ report: plain, trials })).report).toEqual(plain);
	});

	it("reads a trial whose tool input and state were not written", async () => {
		const written = await runOnce();
		const stripped = JSON.stringify(written, (key, value) =>
			key === "input" || key === "state" ? undefined : value,
		);
		const [trial] = parseReportFile(stripped).trials;
		expect(trial?.transcript.steps[0]?.toolCalls[0]?.input).toBeUndefined();
		expect(trial?.outcome.state).toBeUndefined();
	});

	it("rejects values that would be copied unescaped or counted wrongly on the sheet", async () => {
		const written = await runOnce();
		const edit = (change: (file: ReturnType<typeof JSON.parse>) => void) => {
			const file = JSON.parse(JSON.stringify(written));
			change(file);
			return JSON.stringify(file);
		};
		const bad = [
			edit((f) => (f.report.category = "smoke")),
			edit((f) => (f.report.startedAt = "today\n# heading")),
			edit((f) => (f.report.tasks[0].taskId = "__proto__")),
			edit((f) => (f.report.tasks[0].verdict = "maybe")),
			edit((f) => (f.report.tasks[0].tokens = -1)),
			edit((f) => (f.report.tasks[0].successRate = 2)),
			edit((f) => (f.trials[0].stopReason = "done\n# heading")),
			edit((f) => (f.trials[0].index = -1)),
			edit((f) => (f.trials[0].index = 0.5)),
			edit((f) => (f.trials[0].transcript.steps[0].toolCalls[0].risk = "safe")),
			edit((f) => delete f.trials[0].outcome.finalText),
			edit((f) => delete f.trials),
			edit((f) => (f.extra = 1)),
		];
		for (const text of bad) failsWith(() => parseReportFile(text));
		failsWith(() => parseReportFile("not json"));
	});
});

describe("public API of evals", () => {
	it("exports the graders, judges, observer, runner, report, history, synthesis and schemas", () => {
		const functions = [
			"codeResult",
			"detectOverTrigger",
			"runGrader",
			"gradeTrial",
			"createModelJudge",
			"createFakeJudge",
			"judgeAxisMarker",
			"createTranscriptObserver",
			"runEvalSuite",
			"renderReportMarkdown",
			"renderReviewSheet",
			"appendHistory",
			"detectSaturation",
			"proposeGraduation",
			"parseHistory",
			"serializeHistory",
			"synthesizeEvalTasks",
			"synthesizeEvalTasksWithReport",
			"parseManifest",
			"parseCandidateFile",
			"buildCandidateFile",
			"parseReportFile",
		];
		for (const name of functions) {
			expect(typeof (evals as Record<string, unknown>)[name], name).toBe("function");
		}
		const values = [
			"EVAL_CATEGORIES",
			"EMPTY_HISTORY",
			"DEFAULT_STREAK_RUNS",
			"MAX_HISTORY_RUNS",
			"MAX_TRIALS",
			"MAX_SYNTHESIZE_COUNT",
			"MAX_SYNTHESIZE_BRIEF_LENGTH",
			"JUDGE_SCORE_MIN",
			"JUDGE_SCORE_MAX",
			"taskIdSchema",
			"manifestSchema",
			"evalCandidateSchema",
			"candidateFileSchema",
			"capabilityArgsSchema",
			"reviewArgsSchema",
			"graduateArgsSchema",
			"synthesizeArgsSchema",
			"acceptArgsSchema",
		];
		for (const name of values) {
			expect((evals as Record<string, unknown>)[name], name).toBeDefined();
		}
	});
});
