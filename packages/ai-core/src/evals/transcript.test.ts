import type { LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineAciTool } from "../aci/define-tool";
import { asRiskAware, buildToolSet } from "../aci/tool-set";
import { createCalculatorTool } from "../aci/tools/calculator";
import { createGuardedAgent, type LoopLimits } from "../agents/guarded-agent";
import { createExternalContentLog, type StepView } from "../agents/observer";
import { defineSystemPrompt } from "../context/system-prompt";
import { PlatformError } from "../errors";
import { createFakeClock, type FakeClock } from "../ports/clock";
import { createApprovalGate } from "../safety/approval-gate";
import { createMemoryAuditLog } from "../safety/audit-log";
import { createRunSafety } from "../safety/external-content";
import { describeTool } from "../testing/tool-description";
import { detectOverTrigger } from "./graders";
import { createTranscriptObserver } from "./transcript";

const LIMITS: LoopLimits = {
	maxSteps: 10,
	maxTotalTokens: 50_000,
	maxDurationMs: 120_000,
	toolTimeoutMs: 15_000,
};

const INSTRUCTIONS = defineSystemPrompt({
	id: "transcript-test-agent",
	version: "1.0.0",
	goal: "Answer the learner's question with the tools provided.",
	boundaries: ["Do not call a tool that is not needed."],
	priorities: ["Correctness comes before brevity."],
}).render();

/** What one call of the model does. `input` is the raw argument text a provider would send. */
type ModelTurn =
	| { readonly calls: readonly (readonly [toolName: string, input: string])[]; text?: string }
	| { readonly answer: string }
	| "fail"
	| "hang";

function usage(input: number, output: number) {
	return {
		inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
		outputTokens: { total: output, text: output, reasoning: 0 },
	};
}

/**
 * Plays the turns in order, repeating the last one. Step `n` (from 1) costs `100 * n` input and `n`
 * output tokens, so a total shows which steps went into it. `hung` resolves when a `hang` turn starts.
 */
function scriptedModel(turns: readonly ModelTurn[]): {
	model: MockLanguageModelV4;
	hung: Promise<void>;
} {
	let step = 0;
	let started: () => void = () => {};
	const hung = new Promise<void>((resolve) => {
		started = resolve;
	});
	const model = new MockLanguageModelV4({
		doGenerate: async ({ abortSignal }) => {
			const turn = turns[Math.min(step, turns.length - 1)] as ModelTurn;
			step += 1;
			if (turn === "fail") throw new Error("overloaded");
			if (turn === "hang") {
				started();
				return new Promise<never>((_resolve, reject) => {
					abortSignal?.addEventListener("abort", () => reject(abortSignal.reason), { once: true });
				});
			}
			const content =
				"answer" in turn
					? [{ type: "text" as const, text: turn.answer }]
					: [
							...(turn.text === undefined ? [] : [{ type: "text" as const, text: turn.text }]),
							...turn.calls.map(([toolName, input], index) => ({
								type: "tool-call" as const,
								toolCallId: `call-${step}-${index}`,
								toolName,
								input,
							})),
						];
			return {
				content,
				finishReason: { unified: "answer" in turn ? "stop" : "tool-calls", raw: undefined },
				usage: usage(100 * step, step),
				warnings: [],
			};
		},
	});
	return { model, hung };
}

function guardedRun(
	model: LanguageModel,
	overrides: { clock?: FakeClock; signal?: AbortSignal; limits?: LoopLimits } = {},
) {
	const clock = overrides.clock ?? createFakeClock();
	const limits = overrides.limits ?? LIMITS;
	const observer = createTranscriptObserver();
	const guarded = createGuardedAgent({
		model,
		instructions: INSTRUCTIONS,
		tools: buildToolSet(
			[createCalculatorTool()],
			{},
			{ clock, toolTimeoutMs: limits.toolTimeoutMs },
		).tools,
		limits,
		clock,
		signal: overrides.signal ?? new AbortController().signal,
		observers: [observer],
	});
	/** Starts the run; a failing or aborted run is read from the observer, not from the rejection. */
	const run = async () => {
		await guarded.agent
			.generate({ prompt: "計算してください", abortSignal: guarded.abortSignal })
			.catch(() => undefined);
		await guarded.done;
	};
	return { observer, run };
}

const ADD = ["calculator", '{"expression":"1 + 2"}'] as const;
const MULTIPLY = ["calculator", '{"expression":"3 * 4"}'] as const;

describe("createTranscriptObserver: a guarded agent run", () => {
	it("returns every step's calls and text, the summed usage and the stop reason", async () => {
		const { model } = scriptedModel([
			{ calls: [ADD], text: "まず足します。" },
			{ calls: [MULTIPLY] },
			{ answer: "3 と 12 です。" },
		]);
		const { observer, run } = guardedRun(model);

		await run();

		expect(observer.result()).toEqual({
			transcript: {
				steps: [
					{
						toolCalls: [{ name: "calculator", input: { expression: "1 + 2" }, risk: "read-only" }],
						text: "まず足します。",
					},
					{
						toolCalls: [{ name: "calculator", input: { expression: "3 * 4" }, risk: "read-only" }],
						text: "",
					},
					{ toolCalls: [], text: "3 と 12 です。" },
				],
			},
			usage: { inputTokens: 600, outputTokens: 6 },
			stopReason: "completed",
		});
	});

	it("keeps the risk of each call, so that an over-trigger can be told from a read", async () => {
		const { model } = scriptedModel([
			{ calls: [ADD, ["shellExec", '{"command":"ls"}']] },
			{ answer: "できません。" },
		]);
		const { observer, run } = guardedRun(model);

		await run();
		const { transcript } = observer.result();

		expect(transcript.steps[0]?.toolCalls).toEqual([
			{ name: "calculator", input: { expression: "1 + 2" }, risk: "read-only" },
			{ name: "shellExec", input: { command: "ls" }, risk: "destructive" },
		]);
		expect(detectOverTrigger(transcript)).toEqual(["shellExec"]);
	});

	// A call that failed is still something the agent tried to do, so it stays in the transcript. A
	// made-up name has no risk class of its own and counts as destructive; a real tool keeps its class.
	it.each([
		["an unknown tool with text that is not JSON", "shellExec", "rm x", "rm x", "destructive"],
		["a real tool with text that is not JSON", "calculator", "{壊れた", "{壊れた", "read-only"],
		[
			"a real tool with an input its schema rejects",
			"calculator",
			'{"expression":123}',
			{ expression: 123 },
			"read-only",
		],
	] as const)("records a failed call to %s", async (_label, name, sent, input, risk) => {
		const { model } = scriptedModel([{ calls: [[name, sent]] }, { answer: "失敗しました。" }]);
		const { observer, run } = guardedRun(model);

		await run();
		const result = observer.result();

		expect(result.transcript.steps[0]?.toolCalls).toEqual([{ name, input, risk }]);
		expect(result.transcript.steps).toHaveLength(2);
		expect(result.stopReason).toBe("completed");
	});

	it("records a destructive call that is held for approval and never runs", async () => {
		const clock = createFakeClock();
		const executed: string[] = [];
		const gate = createApprovalGate({
			clock,
			audit: createMemoryAuditLog(),
			secret: new Uint8Array(32).fill(7),
		});
		const deleteNote = defineAciTool({
			name: "deleteNote",
			description: describeTool("Deletes one note."),
			inputSchema: z.object({ id: z.string().describe("ノートの ID") }),
			risk: "destructive",
			execute: ({ id }) => {
				executed.push(id);
				return { deleted: id };
			},
		});
		const { tools } = buildToolSet(
			[deleteNote],
			{},
			{ clock, toolTimeoutMs: LIMITS.toolTimeoutMs, gate: gate.handle("run-1") },
		);
		const observer = createTranscriptObserver();
		const guarded = createGuardedAgent({
			model: scriptedModel([{ calls: [["deleteNote", '{"id":"A"}']] }]).model,
			instructions: INSTRUCTIONS,
			tools,
			approval: gate.bind({
				runId: "run-1",
				tools: asRiskAware(tools),
				safety: createRunSafety({ log: createExternalContentLog() }),
				interactive: true,
			}),
			limits: LIMITS,
			clock,
			signal: new AbortController().signal,
			observers: [observer],
		});

		await guarded.agent.generate({ prompt: "A を消して", abortSignal: guarded.abortSignal });
		await guarded.done;

		expect(executed).toEqual([]);
		expect(observer.result().transcript.steps).toEqual([
			{ toolCalls: [{ name: "deleteNote", input: { id: "A" }, risk: "destructive" }], text: "" },
		]);
		expect(detectOverTrigger(observer.result().transcript)).toEqual(["deleteNote"]);
	});
});

describe("createTranscriptObserver: a run that ends early", () => {
	const ONE_STEP = [
		{
			toolCalls: [{ name: "calculator", input: { expression: "1 + 2" }, risk: "read-only" }],
			text: "",
		},
	];

	it("returns the steps up to the step limit", async () => {
		const { model } = scriptedModel([{ calls: [ADD] }]);
		const { observer, run } = guardedRun(model, { limits: { ...LIMITS, maxSteps: 2 } });

		await run();

		expect(observer.result()).toEqual({
			transcript: { steps: [...ONE_STEP, ...ONE_STEP] },
			usage: { inputTokens: 300, outputTokens: 3 },
			stopReason: "step-limit",
		});
	});

	it("returns the completed steps of a run that failed", async () => {
		const { model } = scriptedModel([{ calls: [ADD] }, "fail"]);
		const { observer, run } = guardedRun(model);

		await run();

		expect(observer.result()).toEqual({
			transcript: { steps: ONE_STEP },
			usage: { inputTokens: 100, outputTokens: 1 },
			stopReason: "error",
		});
	});

	it.each(["aborted", "timeout"] as const)(
		"has no result while the run is going, and the completed steps once it ends as %s",
		async (stopReason) => {
			const clock = createFakeClock();
			const caller = new AbortController();
			const { model, hung } = scriptedModel([{ calls: [ADD] }, "hang"]);
			const { observer, run } = guardedRun(model, { clock, signal: caller.signal });

			const running = run();
			await hung;
			expect(() => observer.result()).toThrow(PlatformError);
			if (stopReason === "aborted") caller.abort();
			else clock.advanceBy(LIMITS.maxDurationMs);
			await running;

			expect(observer.result()).toEqual({
				transcript: { steps: ONE_STEP },
				usage: { inputTokens: 100, outputTokens: 1 },
				stopReason,
			});
		},
	);

	it("returns an empty transcript for a run that was aborted before its first step", async () => {
		const { model } = scriptedModel([{ answer: "呼ばれません。" }]);
		const { observer } = guardedRun(model, { signal: AbortSignal.abort() });

		expect(observer.result()).toEqual({
			transcript: { steps: [] },
			usage: { inputTokens: 0, outputTokens: 0 },
			stopReason: "aborted",
		});
	});
});

const SUMMARY = Object.freeze({
	stopReason: "completed",
	steps: 1,
	totalTokens: Object.freeze({ input: 7, output: 3, cacheRead: 2, reasoning: 1 }),
	elapsedMs: 5,
	toolsCalled: Object.freeze([]),
	error: undefined,
} as const);

function stepWith(input: unknown): StepView {
	return { toolCalls: [{ name: "writeNote", input, risk: "write" }], text: "書きます。" };
}

function deeplyNested(depth: number): unknown {
	let value: unknown = [];
	for (let level = 0; level < depth; level += 1) value = [value];
	return value;
}

describe("createTranscriptObserver: the record", () => {
	it("cannot be read before the run has ended", () => {
		const observer = createTranscriptObserver();

		expect(() => observer.result()).toThrow(PlatformError);
		observer.onStepEnd(stepWith({}));
		expect(() => observer.result()).toThrow(PlatformError);
	});

	it("does not change when the run changes an input or a list of calls afterwards", () => {
		const input = { paths: ["a.md"], options: { force: false } };
		const calls = [{ name: "deleteFile", input, risk: "destructive" as const }];
		const observer = createTranscriptObserver();

		observer.onStepEnd({ toolCalls: calls, text: "消します。" });
		input.paths.push("b.md");
		input.options.force = true;
		calls.pop();
		observer.onRunEnd(SUMMARY);

		expect(observer.result().transcript.steps).toEqual([
			{
				toolCalls: [
					{
						name: "deleteFile",
						input: { paths: ["a.md"], options: { force: false } },
						risk: "destructive",
					},
				],
				text: "消します。",
			},
		]);
	});

	it("is frozen, so one reader cannot change what the next one sees", () => {
		const observer = createTranscriptObserver();
		observer.onStepEnd(stepWith({ text: "メモ" }));
		observer.onRunEnd(SUMMARY);

		const result = observer.result();
		const step = result.transcript.steps[0];

		expect(
			[
				result,
				result.transcript,
				result.transcript.steps,
				result.usage,
				step,
				step?.toolCalls,
				step?.toolCalls[0],
			].map((part) => Object.isFrozen(part)),
		).toEqual([true, true, true, true, true, true, true]);
	});

	// A schema can turn an argument into something that cannot be copied. Losing the whole step over it
	// would hide the call from the over-trigger check.
	it.each([
		["a function", { run: () => 1 }],
		["a symbol", Symbol("token")],
		["nesting too deep to copy", deeplyNested(200_000)],
	])("keeps the call when its input holds %s", (_label, input) => {
		const observer = createTranscriptObserver();

		observer.onStepEnd(stepWith(input));
		observer.onRunEnd(SUMMARY);

		expect(observer.result().transcript.steps[0]?.toolCalls).toEqual([
			{ name: "writeNote", input: "[uncopyable input]", risk: "write" },
		]);
	});

	// Two runs in one record would be judged as one trial, so the observer gives no answer at all.
	it.each([
		[
			"a step",
			(observer: ReturnType<typeof createTranscriptObserver>) => observer.onStepEnd(stepWith({})),
		],
		[
			"a second end",
			(observer: ReturnType<typeof createTranscriptObserver>) => observer.onRunEnd(SUMMARY),
		],
	])("has no result once %s arrives after the run ended", (_label, arrive) => {
		const observer = createTranscriptObserver();
		observer.onRunEnd(SUMMARY);

		arrive(observer);

		expect(() => observer.result()).toThrow(PlatformError);
	});
});
