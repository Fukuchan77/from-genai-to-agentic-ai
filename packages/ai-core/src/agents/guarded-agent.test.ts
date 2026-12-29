import {
	APICallError,
	createAgentUIStream,
	InvalidToolApprovalError,
	InvalidToolApprovalSignatureError,
	InvalidToolInputError,
	type LanguageModel,
	type ModelMessage,
	NoSuchToolError,
	registerTelemetry,
	simulateReadableStream,
	type Telemetry,
	type ToolSet,
	tool,
	type UIMessageChunk,
} from "ai";
import { MockLanguageModelV4 } from "ai/test";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	expectTypeOf,
	it,
	type MockInstance,
	vi,
} from "vitest";
import { z } from "zod";
import { M1_2_SCENARIOS } from "../../fixtures/scenarios/m1-2";
import { defineAciTool } from "../aci/define-tool";
import { FatalLatch, FatalToolError } from "../aci/fatal";
import { asRiskAware, buildToolSet } from "../aci/tool-set";
import { createCalculatorTool } from "../aci/tools/calculator";
import type { AnyAciTool, GuardedToolSet } from "../aci/types";
import { ConfigError } from "../config/load";
import { defineSystemPrompt } from "../context/system-prompt";
import { PlatformError } from "../errors";
import { defineScenario } from "../mock/scenario";
import { createScenarioModel } from "../mock/scenario-model";
import { createFakeClock, type FakeClock } from "../ports/clock";
import { createApprovalGate } from "../safety/approval-gate";
import { createMemoryAuditLog } from "../safety/audit-log";
import { createRunSafety } from "../safety/external-content";
import { describeTool } from "../testing/tool-description";
import {
	AGENT_RUN_ERROR_MESSAGE,
	type AgentRunSummary,
	createGuardedAgent,
	type GuardedAgent,
	type GuardedAgentOptions,
	type LoopLimits,
	MAX_AGENT_TOOLS,
	type RunObserver,
} from "./guarded-agent";
import { createExternalContentLog, type StepView } from "./observer";

const LIMITS: LoopLimits = {
	maxSteps: 10,
	maxTotalTokens: 50_000,
	maxDurationMs: 120_000,
	toolTimeoutMs: 15_000,
};

const CALCULATION_SCENARIO = defineScenario({
	id: "guarded/calculation-loop",
	turns: [
		{
			match: { purpose: "chat", lastUserTextIncludes: "計算", stepIndex: 0 },
			respond: {
				toolCalls: [{ toolName: "calculator", input: { expression: "1 + 2" } }],
				usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 40 },
			},
		},
		{
			match: { purpose: "chat", stepIndex: 1, toolResultFor: "calculator" },
			respond: {
				toolCalls: [{ toolName: "calculator", input: { expression: "3 * 4" } }],
				usage: { inputTokens: 120, outputTokens: 12, reasoningTokens: 5 },
			},
		},
		{
			match: { purpose: "chat", stepIndex: 2, toolResultFor: "calculator" },
			respond: {
				text: "1 + 2 = 3、3 * 4 = 12 です。",
				usage: { inputTokens: 150, outputTokens: 20 },
			},
		},
	],
});

const weatherTool = defineAciTool({
	name: "weather",
	description: describeTool("Returns fixed weather."),
	inputSchema: z.object({ city: z.string().describe("都市名") }),
	risk: "read-only",
	execute: ({ city }) => ({ city, condition: "晴れ", temperatureC: 22 }),
});

function chatModel(): LanguageModel {
	return createScenarioModel({
		purpose: "chat",
		scenarios: [...M1_2_SCENARIOS, CALCULATION_SCENARIO],
	});
}

function guardedTools(clock: FakeClock, tools: readonly AnyAciTool[] = [createCalculatorTool()]) {
	return buildToolSet(tools, {}, { clock, toolTimeoutMs: LIMITS.toolTimeoutMs }).tools;
}

const TEST_PROMPT = defineSystemPrompt({
	id: "test-agent",
	version: "1.0.0",
	goal: "Answer the learner's question with the tools provided.",
	boundaries: ["Do not call a tool that is not needed."],
	priorities: ["Correctness comes before brevity."],
}).render();

function options(
	overrides: Partial<GuardedAgentOptions<ToolSet>> & { clock: FakeClock },
): GuardedAgentOptions<ToolSet> {
	return {
		model: chatModel(),
		instructions: TEST_PROMPT,
		tools: guardedTools(overrides.clock),
		limits: LIMITS,
		signal: new AbortController().signal,
		...overrides,
	};
}

/** Runs the agent the way the route does (createAgentUIStreamResponse) and collects the chunks. */
async function runToEnd(guarded: GuardedAgent, text: string): Promise<UIMessageChunk[]> {
	const stream = await createAgentUIStream({
		agent: guarded.agent,
		uiMessages: [{ id: "user-1", role: "user", parts: [{ type: "text", text }] }],
		abortSignal: guarded.abortSignal,
		messageMetadata: guarded.messageMetadata,
		onError: guarded.onError,
	});
	const chunks: UIMessageChunk[] = [];
	for await (const chunk of stream) chunks.push(chunk as UIMessageChunk);
	return chunks;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

/** A model whose stream never starts until its abort signal fires (an unresponsive LLM call). */
function hangingModel(): { model: MockLanguageModelV4; called: Promise<void> } {
	const called = deferred();
	const model = new MockLanguageModelV4({
		doStream: ({ abortSignal }) =>
			new Promise((_resolve, reject) => {
				called.resolve();
				abortSignal?.addEventListener("abort", () => reject(abortSignal.reason), { once: true });
			}),
	});
	return { model, called: called.promise };
}

const FAKE_SECRET = "sk-ant-SECRET123";

/** A model that streams some text and then an `error` part (e.g. a provider overload). */
function midStreamErrorModel(error: unknown): MockLanguageModelV4 {
	return new MockLanguageModelV4({
		doStream: async () => ({
			stream: simulateReadableStream({
				chunks: [
					{ type: "stream-start", warnings: [] },
					{ type: "text-start", id: "t1" },
					{ type: "text-delta", id: "t1", delta: "途中まで" },
					{ type: "error", error },
				],
				initialDelayInMs: null,
				chunkDelayInMs: null,
			}),
		}),
	});
}

function recordingObserver(): RunObserver & { readonly calls: AgentRunSummary[] } {
	const calls: AgentRunSummary[] = [];
	return { calls, onRunEnd: (summary) => calls.push(summary) };
}

describe("createGuardedAgent: run summary", () => {
	it("repeats tool calls until the model answers and sums the run", async () => {
		const clock = createFakeClock(1_000);
		const guarded = createGuardedAgent(options({ clock }));

		const chunks = await runToEnd(guarded, "計算してください");
		const summary = await guarded.done;

		expect(summary).toEqual({
			stopReason: "completed",
			steps: 3,
			totalTokens: { input: 370, output: 42, cacheRead: 40, reasoning: 5 },
			elapsedMs: 0,
			toolsCalled: ["calculator", "calculator"],
			error: undefined,
		});
		expect(guarded.summary()).toBe(summary);
		const outputs = chunks.filter((chunk) => chunk.type === "tool-output-available");
		expect(outputs.map((chunk) => chunk.output)).toEqual([
			{ ok: true, data: { expression: "1 + 2", result: 3 } },
			{ ok: true, data: { expression: "3 * 4", result: 12 } },
		]);
	});

	it("attaches the finalised summary as `run` metadata on the finish chunk", async () => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock }));

		const chunks = await runToEnd(guarded, "計算してください");

		const finish = chunks.find((chunk) => chunk.type === "finish");
		expect(finish?.messageMetadata).toEqual({ run: guarded.summary() });
		const start = chunks.find((chunk) => chunk.type === "start");
		expect(start?.messageMetadata).toBeUndefined();
	});

	it("answers from knowledge without tools and leaves toolsCalled empty", async () => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(
			options({ clock, tools: guardedTools(clock, [createCalculatorTool(), weatherTool]) }),
		);

		await runToEnd(guarded, "こんにちは");

		expect(await guarded.done).toMatchObject({
			stopReason: "completed",
			steps: 1,
			toolsCalled: [],
		});
	});

	it("stops at the step limit and reports step-limit", async () => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock, limits: { ...LIMITS, maxSteps: 2 } }));

		await runToEnd(guarded, "計算してください");

		expect(await guarded.done).toMatchObject({
			stopReason: "step-limit",
			steps: 2,
			toolsCalled: ["calculator", "calculator"],
		});
	});

	it("stops when the token budget is spent and reports token-budget", async () => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(
			options({ clock, limits: { ...LIMITS, maxTotalTokens: 110 } }),
		);

		await runToEnd(guarded, "計算してください");

		expect(await guarded.done).toMatchObject({ stopReason: "token-budget", steps: 1 });
	});

	it("measures elapsed time from creation with the injected clock", async () => {
		const clock = createFakeClock(5_000);
		const slowWeather = defineAciTool({
			name: "weather",
			description: describeTool("Takes three seconds."),
			inputSchema: z.object({ city: z.string().describe("都市名") }),
			risk: "read-only",
			execute: ({ city }) => {
				clock.advanceBy(3_000);
				return { city };
			},
		});
		const guarded = createGuardedAgent(
			options({ clock, tools: guardedTools(clock, [slowWeather]) }),
		);
		clock.advanceBy(250);

		await runToEnd(guarded, "東京の天気は？");

		expect(await guarded.done).toMatchObject({
			stopReason: "completed",
			elapsedMs: 3_250,
			toolsCalled: ["weather"],
		});
	});

	it("keeps two concurrent runs apart", async () => {
		const clock = createFakeClock();
		const first = createGuardedAgent(options({ clock }));
		clock.advanceBy(1_000);
		const second = createGuardedAgent(
			options({ clock, tools: guardedTools(clock, [weatherTool]) }),
		);
		clock.advanceBy(500);

		await Promise.all([runToEnd(first, "計算してください"), runToEnd(second, "東京の天気は？")]);

		expect(await first.done).toMatchObject({
			stopReason: "completed",
			steps: 3,
			elapsedMs: 1_500,
			toolsCalled: ["calculator", "calculator"],
		});
		expect(await second.done).toMatchObject({
			stopReason: "completed",
			steps: 2,
			elapsedMs: 500,
			toolsCalled: ["weather"],
		});
	});

	it("rejects summary() before the run ends", () => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock }));

		expect(() => guarded.summary()).toThrow(PlatformError);
	});
});

/** A model that asks for the same tool call at every step and counts how often it is called. */
function toolLoopModel(toolName: string): { model: MockLanguageModelV4; calls: () => number } {
	let calls = 0;
	const usage = {
		inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
		outputTokens: { total: 1, text: 1, reasoning: 0 },
	};
	const finishReason = { unified: "tool-calls", raw: undefined } as const;
	const toolCall = () => ({
		type: "tool-call" as const,
		toolCallId: `call-${calls}`,
		toolName,
		input: "{}",
	});
	const model = new MockLanguageModelV4({
		doGenerate: async () => {
			calls += 1;
			return { content: [toolCall()], finishReason, usage, warnings: [] };
		},
		doStream: async () => {
			calls += 1;
			return {
				stream: simulateReadableStream({
					chunks: [
						{ type: "stream-start", warnings: [] },
						toolCall(),
						{ type: "finish", finishReason, usage },
					],
					initialDelayInMs: null,
					chunkDelayInMs: null,
				}),
			};
		},
	});
	return { model, calls: () => calls };
}

describe("createGuardedAgent: fatal tool errors (S-1: the latch is read by stopWhen)", () => {
	const LEARNER_MESSAGE = "許可されたワークスペースの外は操作できません（/workspace）。";

	function fatalSetup(code: "not-allowed" | "attempt-limit" = "not-allowed", withLatch = true) {
		const clock = createFakeClock();
		const fatal = new FatalLatch();
		const toolRuns = { count: 0 };
		const failing = defineAciTool({
			name: "failing",
			description: describeTool("Always fails fatally."),
			inputSchema: z.object({}),
			risk: "read-only",
			execute: () => {
				toolRuns.count += 1;
				throw new FatalToolError(code, LEARNER_MESSAGE);
			},
		});
		const tools = buildToolSet(
			[failing],
			{},
			{ clock, toolTimeoutMs: LIMITS.toolTimeoutMs, ...(withLatch ? { fatal } : {}) },
		).tools;
		const { model, calls } = toolLoopModel("failing");
		return { clock, fatal, tools, model, calls, toolRuns };
	}

	it("stops generate() after the step with the fatal error and reports stop reason error", async () => {
		const { clock, tools, model, calls, toolRuns } = fatalSetup();
		const guarded = createGuardedAgent(options({ clock, model, tools }));

		await guarded.agent.generate({ prompt: "go", abortSignal: guarded.abortSignal });

		expect(calls()).toBe(1);
		expect(toolRuns.count).toBe(1);
		expect(await guarded.done).toMatchObject({
			stopReason: "error",
			steps: 1,
			error: { code: "not-allowed", message: LEARNER_MESSAGE },
		});
	});

	it("stops the UI stream with a normal finish chunk that carries the learner-facing message", async () => {
		const { clock, tools, model, calls } = fatalSetup();
		const guarded = createGuardedAgent(options({ clock, model, tools }));

		const chunks = await runToEnd(guarded, "go");

		expect(calls()).toBe(1);
		const finish = chunks.find((chunk) => chunk.type === "finish");
		expect(finish).toMatchObject({
			messageMetadata: {
				run: { stopReason: "error", error: { code: "not-allowed", message: LEARNER_MESSAGE } },
			},
		});
		expect(chunks.some((chunk) => chunk.type === "abort")).toBe(false);
		expect(guarded.abortSignal.aborted).toBe(false);
	});

	it("stops on an attempt-limit error through the same path", async () => {
		const { clock, tools, model, calls } = fatalSetup("attempt-limit");
		const guarded = createGuardedAgent(options({ clock, model, tools }));

		await runToEnd(guarded, "go");

		expect(calls()).toBe(1);
		expect(await guarded.done).toMatchObject({
			stopReason: "error",
			error: { code: "attempt-limit" },
		});
	});

	it("tells the observers the same summary", async () => {
		const { clock, tools, model } = fatalSetup();
		const observer = recordingObserver();
		const guarded = createGuardedAgent(options({ clock, model, tools, observers: [observer] }));

		await runToEnd(guarded, "go");

		expect(observer.calls).toHaveLength(1);
		expect(observer.calls[0]).toMatchObject({ stopReason: "error", toolsCalled: ["failing"] });
	});

	it("does not change a run whose latch is never tripped", async () => {
		const clock = createFakeClock();
		const fatal = new FatalLatch();
		const tools = buildToolSet(
			[createCalculatorTool()],
			{},
			{ clock, toolTimeoutMs: LIMITS.toolTimeoutMs, fatal },
		).tools;
		const guarded = createGuardedAgent(options({ clock, tools }));

		await runToEnd(guarded, "計算してください");

		expect(await guarded.done).toMatchObject({
			stopReason: "completed",
			steps: 3,
			error: undefined,
		});
	});

	it("rejects a tool set whose latch is already tripped (one latch per run)", () => {
		const { clock, fatal, tools, model } = fatalSetup();
		fatal.trip(new FatalToolError("auth-failed", "stale"));

		expect(() => createGuardedAgent(options({ clock, model, tools }))).toThrow(ConfigError);
	});

	it("keeps M1's behaviour when no latch is given: the loop runs to the step limit", async () => {
		const clock = createFakeClock();
		const { tools, model, calls } = fatalSetup("not-allowed", false);
		const guarded = createGuardedAgent(
			options({ clock, model, tools, limits: { ...LIMITS, maxSteps: 3 } }),
		);

		await runToEnd(guarded, "go");

		expect(calls()).toBe(3);
		expect(await guarded.done).toMatchObject({ stopReason: "step-limit" });
	});

	it("keeps a stop that already happened: a later latch does not rewrite the summary", async () => {
		const clock = createFakeClock();
		const fatal = new FatalLatch();
		const tools = buildToolSet(
			[createCalculatorTool()],
			{},
			{ clock, toolTimeoutMs: LIMITS.toolTimeoutMs, fatal },
		).tools;
		const caller = new AbortController();
		const { model, called } = hangingModel();
		const guarded = createGuardedAgent(options({ clock, model, tools, signal: caller.signal }));

		const run = runToEnd(guarded, "go");
		await called;
		caller.abort();
		await run;
		fatal.trip(new FatalToolError("auth-failed", "late"));

		expect(await guarded.done).toMatchObject({ stopReason: "aborted", error: undefined });
	});
});

describe("createGuardedAgent: abort and error", () => {
	it("turns an unresponsive LLM call into timeout when maxDurationMs elapses", async () => {
		const clock = createFakeClock();
		const { model, called } = hangingModel();
		const guarded = createGuardedAgent(options({ clock, model }));

		const run = runToEnd(guarded, "計算してください");
		await called;
		clock.advanceBy(LIMITS.maxDurationMs);
		const chunks = await run;

		expect(guarded.abortSignal.aborted).toBe(true);
		expect(await guarded.done).toMatchObject({
			stopReason: "timeout",
			steps: 0,
			elapsedMs: LIMITS.maxDurationMs,
			error: undefined,
		});
		expect(chunks.some((chunk) => chunk.type === "finish")).toBe(false);
	});

	it("records aborted when the caller stops the run", async () => {
		const clock = createFakeClock();
		const caller = new AbortController();
		const { model, called } = hangingModel();
		const guarded = createGuardedAgent(options({ clock, model, signal: caller.signal }));

		const run = runToEnd(guarded, "計算してください");
		await called;
		caller.abort();
		await run;

		expect(await guarded.done).toMatchObject({ stopReason: "aborted", steps: 0 });
	});

	it("records aborted at once when the caller signal is already aborted", async () => {
		const clock = createFakeClock();
		const observer = recordingObserver();
		const guarded = createGuardedAgent(
			options({ clock, signal: AbortSignal.abort(), observers: [observer] }),
		);

		expect(guarded.abortSignal.aborted).toBe(true);
		expect(guarded.summary().stopReason).toBe("aborted");
		expect(observer.calls).toHaveLength(1);
	});

	it("records error with a closed code and a fixed message for a stream error", async () => {
		const clock = createFakeClock();
		const model = new MockLanguageModelV4({
			doStream: async () => {
				throw new TypeError("provider exploded");
			},
		});
		const guarded = createGuardedAgent(options({ clock, model }));

		const chunks = await runToEnd(guarded, "計算してください");

		expect(await guarded.done).toMatchObject({
			stopReason: "error",
			steps: 0,
			error: { code: "unexpected", message: AGENT_RUN_ERROR_MESSAGE },
		});
		const error = chunks.find((chunk) => chunk.type === "error");
		expect(error).toMatchObject({ errorText: "エージェントの実行中にエラーが発生しました。" });
		expect(JSON.stringify(chunks)).not.toContain("provider exploded");
	});

	it("keeps a raw mid-stream error message out of the summary and every UI chunk", async () => {
		const clock = createFakeClock();
		const model = midStreamErrorModel(new Error(`Invalid x-api-key ${FAKE_SECRET} for org acme`));
		const guarded = createGuardedAgent(options({ clock, model }));

		const chunks = await runToEnd(guarded, "計算してください");
		const summary = await guarded.done;

		expect(summary).toMatchObject({
			stopReason: "error",
			error: { code: "unexpected", message: AGENT_RUN_ERROR_MESSAGE },
		});
		// The finish chunk is still sent after a mid-stream error part and carries the summary.
		const finish = chunks.find((chunk) => chunk.type === "finish");
		expect(finish?.messageMetadata).toEqual({ run: summary });
		expect(JSON.stringify(chunks)).not.toContain(FAKE_SECRET);
		expect(JSON.stringify(summary)).not.toContain(FAKE_SECRET);
		expect(JSON.stringify(summary)).not.toContain("acme");
	});

	it.each([
		[
			"a PlatformError",
			new PlatformError("provider-unavailable", `秘密 ${FAKE_SECRET}`),
			"provider-unavailable",
		],
		[
			"an APICallError",
			new APICallError({
				message: `upstream rejected ${FAKE_SECRET}`,
				url: "https://api.example.test/v1",
				requestBodyValues: { prompt: FAKE_SECRET },
				statusCode: 529,
			}),
			"provider-unavailable",
		],
		["a non-Error throw value", `plain ${FAKE_SECRET}`, "unexpected"],
	] as const)("records %s under its closed code without the raw text", (_label, thrown, code) => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock }));

		guarded.onError(thrown);

		expect(guarded.summary()).toMatchObject({
			stopReason: "error",
			error: { code, message: AGENT_RUN_ERROR_MESSAGE },
		});
		expect(JSON.stringify(guarded.summary())).not.toContain(FAKE_SECRET);
	});

	it("records the abort cause, not error, when the stream errors after an abort", () => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock }));
		clock.advanceBy(LIMITS.maxDurationMs);

		expect(guarded.onError(new Error("late"))).toBe(
			"実行時間の上限に達したため、エージェントを停止しました。",
		);
		expect(guarded.summary()).toMatchObject({ stopReason: "timeout", error: undefined });
	});
});

describe("createGuardedAgent: error logging and direct agent use", () => {
	let consoleError: MockInstance<typeof console.error>;
	beforeEach(() => {
		consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		consoleError.mockRestore();
	});

	it.each([
		["a mid-stream error part", () => midStreamErrorModel(new Error(`bad key ${FAKE_SECRET}`))],
		[
			"a rejected model call",
			() =>
				new MockLanguageModelV4({
					doStream: async () => {
						throw new Error(`bad key ${FAKE_SECRET}`);
					},
				}),
		],
	])("never writes the raw error to console.error for %s", async (_label, makeModel) => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock, model: makeModel() }));

		await runToEnd(guarded, "計算してください");

		expect((await guarded.done).stopReason).toBe("error");
		expect(consoleError).not.toHaveBeenCalled();
	});

	it("settles done with error when agent.stream() is consumed directly", async () => {
		const clock = createFakeClock();
		const model = midStreamErrorModel(new Error(`bad key ${FAKE_SECRET}`));
		const guarded = createGuardedAgent(options({ clock, model }));

		const result = await guarded.agent.stream({
			prompt: "計算してください",
			abortSignal: guarded.abortSignal,
		});
		for await (const _part of result.fullStream) {
			// drain
		}

		expect(guarded.summary()).toMatchObject({
			stopReason: "error",
			error: { code: "unexpected", message: AGENT_RUN_ERROR_MESSAGE },
		});
		expect(await guarded.done).toBe(guarded.summary());
		expect(consoleError).not.toHaveBeenCalled();
	});

	it("settles done with error and rethrows when agent.generate() throws", async () => {
		const clock = createFakeClock();
		const failure = new Error(`bad key ${FAKE_SECRET}`);
		const model = new MockLanguageModelV4({
			doGenerate: async () => {
				throw failure;
			},
		});
		const observer = recordingObserver();
		const guarded = createGuardedAgent(options({ clock, model, observers: [observer] }));

		await expect(
			guarded.agent.generate({ prompt: "計算してください", abortSignal: guarded.abortSignal }),
		).rejects.toBe(failure);

		expect(guarded.summary()).toMatchObject({ stopReason: "error", error: { code: "unexpected" } });
		expect(await guarded.done).toBe(guarded.summary());
		expect(observer.calls).toHaveLength(1);
	});

	it("settles done as completed when agent.generate() succeeds", async () => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock }));

		await guarded.agent.generate({ prompt: "計算してください", abortSignal: guarded.abortSignal });

		expect(guarded.summary()).toMatchObject({ stopReason: "completed", steps: 3 });
	});
});

describe("createGuardedAgent: finalisation", () => {
	it("finalises once and calls every observer exactly once", async () => {
		const clock = createFakeClock();
		const caller = new AbortController();
		const first = recordingObserver();
		const second = recordingObserver();
		const guarded = createGuardedAgent(
			options({ clock, signal: caller.signal, observers: [first, second] }),
		);

		await runToEnd(guarded, "計算してください");
		const summary = guarded.summary();
		caller.abort();
		clock.advanceBy(LIMITS.maxDurationMs);
		guarded.onError(new Error("after the end"));

		expect(guarded.summary()).toBe(summary);
		expect(summary.stopReason).toBe("completed");
		expect(await guarded.done).toBe(summary);
		expect(first.calls).toEqual([summary]);
		expect(second.calls).toEqual([summary]);
		expect(Object.isFrozen(summary)).toBe(true);
		expect(Object.isFrozen(summary.toolsCalled)).toBe(true);
	});

	it("still notifies later observers and resolves done when an observer throws", async () => {
		const clock = createFakeClock();
		const later = recordingObserver();
		const guarded = createGuardedAgent(
			options({
				clock,
				observers: [
					{
						onRunEnd: () => {
							throw new Error("observer failed");
						},
					},
					later,
				],
			}),
		);

		await runToEnd(guarded, "計算してください");

		expect((await guarded.done).stopReason).toBe("completed");
		expect(later.calls).toHaveLength(1);
	});
});

describe("createGuardedAgent: observer errors", () => {
	it("reports an observer's exception to onObserverError with that observer", async () => {
		const clock = createFakeClock();
		const failure = new Error("observer failed");
		const failing: RunObserver = {
			onRunEnd: () => {
				throw failure;
			},
		};
		const later = recordingObserver();
		const reported: [unknown, RunObserver][] = [];
		const guarded = createGuardedAgent(
			options({
				clock,
				observers: [failing, later],
				onObserverError: (error, observer) => reported.push([error, observer]),
			}),
		);

		await runToEnd(guarded, "計算してください");

		expect(reported).toEqual([[failure, failing]]);
		expect(reported[0]?.[1]).toBe(failing);
		expect(later.calls).toHaveLength(1);
		expect((await guarded.done).stopReason).toBe("completed");
	});

	it("does not call onObserverError when every observer succeeds", async () => {
		const clock = createFakeClock();
		const onObserverError = vi.fn();
		const guarded = createGuardedAgent(
			options({ clock, observers: [recordingObserver()], onObserverError }),
		);

		await runToEnd(guarded, "計算してください");

		expect(onObserverError).not.toHaveBeenCalled();
	});

	it("keeps the run and later observers intact when onObserverError throws too", async () => {
		const clock = createFakeClock();
		const later = recordingObserver();
		const guarded = createGuardedAgent(
			options({
				clock,
				observers: [
					{
						onRunEnd: () => {
							throw new Error("observer failed");
						},
					},
					later,
				],
				onObserverError: () => {
					throw new Error("reporter failed");
				},
			}),
		);

		await runToEnd(guarded, "計算してください");

		expect((await guarded.done).stopReason).toBe("completed");
		expect(later.calls).toHaveLength(1);
	});
});

describe("createGuardedAgent: validation", () => {
	function aciTools(count: number): AnyAciTool[] {
		return Array.from({ length: count }, (_, index) =>
			defineAciTool({
				name: `tool${index}`,
				description: describeTool(`Tool ${index}.`),
				inputSchema: z.object({}),
				risk: "read-only",
				execute: () => index,
			}),
		);
	}

	it(`accepts ${MAX_AGENT_TOOLS} tools`, () => {
		const clock = createFakeClock();
		expect(() =>
			createGuardedAgent(options({ clock, tools: guardedTools(clock, aciTools(20)) })),
		).not.toThrow();
	});

	it("rejects 21 tools with ConfigError", () => {
		const clock = createFakeClock();
		expect(() =>
			createGuardedAgent(options({ clock, tools: guardedTools(clock, aciTools(21)) })),
		).toThrow(ConfigError);
	});

	it.each([
		["maxSteps", 0],
		["maxTotalTokens", -1],
		["maxDurationMs", 1.5],
		["toolTimeoutMs", Number.NaN],
	] as const)("rejects LoopLimits.%s = %s with ConfigError", (field, value) => {
		const clock = createFakeClock();
		expect(() =>
			createGuardedAgent(options({ clock, limits: { ...LIMITS, [field]: value } })),
		).toThrow(new RegExp(`LoopLimits\\.${field}`, "u"));
		expect(() =>
			createGuardedAgent(options({ clock, limits: { ...LIMITS, [field]: value } })),
		).toThrow(ConfigError);
	});

	it("accepts only a GuardedToolSet as tools", () => {
		const raw = {
			calculator: tool({
				description: "raw",
				inputSchema: z.object({}),
				execute: async () => 1,
			}),
		};
		const clock = createFakeClock();
		const make = () =>
			createGuardedAgent({
				model: chatModel(),
				instructions: TEST_PROMPT,
				// @ts-expect-error a raw ToolSet skipped buildToolSet's risk check (constitution 6)
				tools: raw,
				limits: LIMITS,
				clock,
				signal: new AbortController().signal,
			});
		expectTypeOf(make).toBeFunction();
		expectTypeOf(guardedTools(clock)).toExtend<GuardedToolSet>();
	});
});

describe("createGuardedAgent: provider options", () => {
	function recordingChatModel(): MockLanguageModelV4 {
		return createScenarioModel({
			purpose: "chat",
			scenarios: [...M1_2_SCENARIOS, CALCULATION_SCENARIO],
		});
	}

	it("passes providerOptions to the LLM call of every step", async () => {
		const clock = createFakeClock();
		const model = recordingChatModel();
		const providerOptions = { ollama: { options: { num_ctx: 32_768 } } };
		const guarded = createGuardedAgent(options({ clock, model, providerOptions }));

		await runToEnd(guarded, "計算してください");

		expect((await guarded.done).steps).toBe(3);
		expect(model.doStreamCalls).toHaveLength(3);
		for (const call of model.doStreamCalls) {
			expect(call.providerOptions).toEqual(providerOptions);
		}
	});

	it("sends no providerOptions when none are given", async () => {
		const clock = createFakeClock();
		const model = recordingChatModel();
		const guarded = createGuardedAgent(options({ clock, model }));

		await runToEnd(guarded, "計算してください");

		expect(model.doStreamCalls).toHaveLength(3);
		for (const call of model.doStreamCalls) {
			expect(call.providerOptions).toBeUndefined();
		}
	});

	it("accepts only a rendered system prompt as instructions", () => {
		const clock = createFakeClock();
		const make = (instructions: GuardedAgentOptions<ToolSet>["instructions"]) =>
			createGuardedAgent({
				model: chatModel(),
				instructions,
				tools: guardedTools(clock),
				limits: LIMITS,
				clock,
				signal: new AbortController().signal,
			});
		expectTypeOf(make).toBeFunction();
		expectTypeOf<string>().not.toExtend<GuardedAgentOptions<ToolSet>["instructions"]>();
		expectTypeOf(TEST_PROMPT).toExtend<GuardedAgentOptions<ToolSet>["instructions"]>();
		// @ts-expect-error a plain string skipped the three-part structure and the external-content clause
		make("You are a test agent.");
		expect(() => make(TEST_PROMPT)).not.toThrow();
	});
});

const APPROVAL_SECRET = new Uint8Array(32).fill(7);

const DELETE_SCENARIO = defineScenario({
	id: "guarded/approval-delete",
	turns: [
		{
			match: { purpose: "chat", lastUserTextIncludes: "削除", stepIndex: 0 },
			respond: { toolCalls: [{ toolName: "deleteNote", input: { id: "A" } }] },
		},
		{
			match: { purpose: "chat", toolResultFor: "deleteNote" },
			respond: { text: "削除しました。" },
		},
	],
});

/** A destructive tool that records every id it actually deletes. */
function deleteNoteTool(executed: string[]): AnyAciTool {
	return defineAciTool({
		name: "deleteNote",
		description: describeTool("Deletes one note."),
		inputSchema: z.object({ id: z.string().describe("ノートの ID") }),
		risk: "destructive",
		execute: ({ id }) => {
			executed.push(id);
			return { deleted: id };
		},
	});
}

function writeNoteTool(): AnyAciTool {
	return defineAciTool({
		name: "writeNote",
		description: describeTool("Writes one note."),
		inputSchema: z.object({ text: z.string().describe("本文") }),
		risk: "write",
		execute: ({ text }) => ({ written: text }),
	});
}

/** A gate with a fixed signing key, a tool set built with that gate, and the run's binding. */
function approvalSetup(
	options: { interactive?: boolean; tools?: readonly AnyAciTool[]; secret?: Uint8Array } = {},
) {
	const clock = createFakeClock(1_000);
	const gate = createApprovalGate({
		clock,
		audit: createMemoryAuditLog(),
		secret: options.secret ?? APPROVAL_SECRET,
	});
	const executed: string[] = [];
	const built = buildToolSet(
		options.tools ?? [deleteNoteTool(executed), createCalculatorTool()],
		{},
		{ clock, toolTimeoutMs: LIMITS.toolTimeoutMs, gate: gate.handle("run-1") },
	);
	const tools = built.tools;
	const approval = gate.bind({
		runId: "run-1",
		tools: asRiskAware(tools),
		safety: createRunSafety({ log: createExternalContentLog() }),
		interactive: options.interactive ?? true,
	});
	return { clock, gate, executed, tools, approval };
}

function approvalAgent(setup: ReturnType<typeof approvalSetup>, extra: object = {}) {
	return createGuardedAgent({
		model: createScenarioModel({ purpose: "chat", scenarios: [DELETE_SCENARIO] }),
		instructions: TEST_PROMPT,
		tools: setup.tools,
		approval: setup.approval,
		limits: LIMITS,
		clock: setup.clock,
		signal: new AbortController().signal,
		...extra,
	});
}

type StreamPart = { readonly type: string } & Record<string, unknown>;

async function collectParts(
	guarded: GuardedAgent,
	messages: ModelMessage[],
): Promise<StreamPart[]> {
	const result = await guarded.agent.stream({ messages, abortSignal: guarded.abortSignal });
	const parts: StreamPart[] = [];
	for await (const part of result.fullStream) parts.push(part as StreamPart);
	return parts;
}

/** Approval requests a learner has to answer; the SDK also reports a denial as an automatic one. */
function learnerRequests(parts: readonly StreamPart[]): StreamPart[] {
	return parts.filter((part) => part.type === "tool-approval-request" && part.isAutomatic !== true);
}

const USER_DELETE: ModelMessage = { role: "user", content: "ノートを削除してください" };

/** The history a client keeps after an approval request: the call, the request and the answer. */
function resumeHistory(
	parts: readonly StreamPart[],
	tamper: (request: {
		approvalId: string;
		toolCallId: string;
		signature: string;
		input: unknown;
	}) => {
		signature: string;
		input: unknown;
	} = (request) => request,
): ModelMessage[] {
	const request = parts.find((part) => part.type === "tool-approval-request") as
		| (StreamPart & {
				approvalId: string;
				signature: string;
				toolCall: { toolCallId: string; toolName: string; input: unknown };
		  })
		| undefined;
	if (request === undefined) throw new Error("the run issued no approval request");
	const changed = tamper({
		approvalId: request.approvalId,
		toolCallId: request.toolCall.toolCallId,
		signature: request.signature,
		input: request.toolCall.input,
	});
	return [
		USER_DELETE,
		{
			role: "assistant",
			content: [
				{
					type: "tool-call",
					toolCallId: request.toolCall.toolCallId,
					toolName: request.toolCall.toolName,
					input: changed.input,
				},
				{
					type: "tool-approval-request",
					approvalId: request.approvalId,
					toolCallId: request.toolCall.toolCallId,
					signature: changed.signature,
				},
			],
		},
		{
			role: "tool",
			content: [{ type: "tool-approval-response", approvalId: request.approvalId, approved: true }],
		},
	];
}

describe("createGuardedAgent: approval", () => {
	it("stops without running a destructive tool and hands out a signed approval request", async () => {
		const setup = approvalSetup();
		const guarded = approvalAgent(setup);

		const parts = await collectParts(guarded, [USER_DELETE]);

		expect(setup.executed).toEqual([]);
		expect(learnerRequests(parts)).toHaveLength(1);
		expect(learnerRequests(parts)[0]).toMatchObject({
			approvalId: expect.any(String),
			signature: expect.stringMatching(/^[A-Za-z0-9_-]{20,}$/u),
		});
		expect(parts.some((part) => part.type === "tool-result")).toBe(false);
		const summary = await guarded.done;
		expect(summary.steps).toBe(1);
		expect(summary.error).toBeUndefined();
	});

	it("runs the tool once when the history comes back unchanged with an approval", async () => {
		const setup = approvalSetup();
		const first = await collectParts(approvalAgent(setup), [USER_DELETE]);

		const resumed = await collectParts(approvalAgent(setup), resumeHistory(first));

		expect(setup.executed).toEqual(["A"]);
		expect(resumed.some((part) => part.type === "tool-result")).toBe(true);
	});

	it("does not run the tool when the signature was changed, and ends with the SDK's error", async () => {
		const setup = approvalSetup();
		const first = await collectParts(approvalAgent(setup), [USER_DELETE]);
		const guarded = approvalAgent(setup);

		const parts = await collectParts(
			guarded,
			resumeHistory(first, (request) => ({
				signature: `${request.signature.slice(0, -4)}AAAA`,
				input: request.input,
			})),
		);

		expect(setup.executed).toEqual([]);
		const error = parts.find((part) => part.type === "error");
		expect(InvalidToolApprovalSignatureError.isInstance(error?.error)).toBe(true);
		expect((await guarded.done).stopReason).toBe("error");
	});

	it("does not run the tool when the approved input was changed", async () => {
		const setup = approvalSetup();
		const first = await collectParts(approvalAgent(setup), [USER_DELETE]);

		const parts = await collectParts(
			approvalAgent(setup),
			resumeHistory(first, (request) => ({ signature: request.signature, input: { id: "B" } })),
		);

		expect(setup.executed).toEqual([]);
		const error = parts.find((part) => part.type === "error");
		expect(InvalidToolApprovalSignatureError.isInstance(error?.error)).toBe(true);
	});

	it("does not run the tool when the approval was signed with another key", async () => {
		const first = await collectParts(approvalAgent(approvalSetup()), [USER_DELETE]);
		const other = approvalSetup({ secret: new Uint8Array(32).fill(9) });

		const parts = await collectParts(approvalAgent(other), resumeHistory(first));

		expect(other.executed).toEqual([]);
		expect(parts.some((part) => part.type === "error")).toBe(true);
	});

	it("refuses the call without a learner and does not run the tool", async () => {
		const setup = approvalSetup({ interactive: false });

		const parts = await collectParts(approvalAgent(setup), [USER_DELETE]);

		expect(setup.executed).toEqual([]);
		expect(learnerRequests(parts)).toEqual([]);
		expect(parts.find((part) => part.type === "tool-approval-response")).toMatchObject({
			approved: false,
		});
		expect(parts.some((part) => part.type === "tool-output-denied")).toBe(true);
	});

	it("denies a call when the policy itself throws", async () => {
		const setup = approvalSetup();
		const throwing = {
			...setup.approval,
			policy: () => {
				throw new Error("policy broke: /secret/path");
			},
		};

		const parts = await collectParts(approvalAgent({ ...setup, approval: throwing }), [
			USER_DELETE,
		]);

		expect(setup.executed).toEqual([]);
		expect(learnerRequests(parts)).toEqual([]);
		expect(parts.some((part) => part.type === "tool-output-denied")).toBe(true);
		expect(JSON.stringify(parts)).not.toContain("/secret/path");
	});

	it("keeps the step limit with an approval set", async () => {
		const setup = approvalSetup({ tools: [createCalculatorTool()] });
		const guarded = createGuardedAgent({
			model: chatModel(),
			instructions: TEST_PROMPT,
			tools: setup.tools,
			approval: setup.approval,
			limits: { ...LIMITS, maxSteps: 1 },
			clock: setup.clock,
			signal: new AbortController().signal,
		});

		await collectParts(guarded, [{ role: "user", content: "計算してください" }]);

		expect((await guarded.done).stopReason).toBe("step-limit");
	});
});

describe("createGuardedAgent: approval binding check", () => {
	it.each([
		["write", () => writeNoteTool()],
		["destructive", () => deleteNoteTool([])],
	] as const)("rejects a tool set with a %s tool and no approval", (_risk, make) => {
		const setup = approvalSetup({ tools: [make(), createCalculatorTool()] });

		expect(() =>
			createGuardedAgent({
				model: chatModel(),
				instructions: TEST_PROMPT,
				tools: setup.tools,
				limits: LIMITS,
				clock: setup.clock,
				signal: new AbortController().signal,
			}),
		).toThrow(ConfigError);
	});

	it("accepts a read-only tool set without an approval", () => {
		const clock = createFakeClock(1_000);
		expect(() => createGuardedAgent(options({ clock }))).not.toThrow();
	});

	it("rejects an approval from a different gate than the one that built the tool set", () => {
		const setup = approvalSetup();
		const other = approvalSetup();

		expect(() => approvalAgent({ ...setup, approval: other.approval })).toThrow(ConfigError);
	});

	it("rejects an approval bound to a different run of the same gate", () => {
		const setup = approvalSetup();
		const otherRun = setup.gate.bind({
			runId: "run-2",
			tools: asRiskAware(setup.tools),
			safety: createRunSafety({ log: createExternalContentLog() }),
			interactive: true,
		});

		expect(() => approvalAgent({ ...setup, approval: otherRun })).toThrow(ConfigError);
	});

	it("rejects an approval when the tool set's gate handle names no gate or run", () => {
		const clock = createFakeClock(1_000);
		const bare = buildToolSet(
			[deleteNoteTool([])],
			{},
			{ clock, toolTimeoutMs: LIMITS.toolTimeoutMs, gate: { approvalIdOf: () => undefined } },
		).tools;
		const setup = approvalSetup();

		expect(() => approvalAgent({ ...setup, tools: bare })).toThrow(ConfigError);
	});

	it("names the gate mismatch without echoing the run id", () => {
		const setup = approvalSetup();
		const other = approvalSetup();

		const attempt = () => approvalAgent({ ...setup, approval: other.approval });

		expect(attempt).toThrow(/ゲート/u);
		expect(attempt).not.toThrow(/run-1/u);
	});

	it("accepts a tool set with a destructive tool when an approval is given", () => {
		expect(() => approvalAgent(approvalSetup())).not.toThrow();
	});
});

/** A model that makes `calls` at its first step and answers in text at the next one. */
function callThenAnswerModel(
	calls: readonly { readonly toolName: string; readonly input: string }[],
): MockLanguageModelV4 {
	const usage = {
		inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
		outputTokens: { total: 1, text: 1, reasoning: 0 },
	};
	let step = 0;
	return new MockLanguageModelV4({
		doStream: async () => {
			step += 1;
			const first = step === 1;
			return {
				stream: simulateReadableStream({
					chunks: [
						{ type: "stream-start", warnings: [] },
						...(first
							? calls.map((call, index) => ({
									type: "tool-call" as const,
									toolCallId: `call-${index}`,
									...call,
								}))
							: [
									{ type: "text-start" as const, id: "t1" },
									{ type: "text-delta" as const, id: "t1", delta: "終わりました。" },
									{ type: "text-end" as const, id: "t1" },
								]),
						{
							type: "finish",
							finishReason: { unified: first ? "tool-calls" : "stop", raw: undefined },
							usage,
						},
					],
					initialDelayInMs: null,
					chunkDelayInMs: null,
				}),
			};
		},
	});
}

const REPLACED_TEXT = "置き換えた計算の依頼";

/** Replaces the history before the first step only, the way a compaction does when it fires once. */
const replaceFirstStep: NonNullable<GuardedAgentOptions<ToolSet>["prepareStep"]> = ({
	stepNumber,
}) => (stepNumber === 0 ? { messages: [{ role: "user", content: REPLACED_TEXT }] } : undefined);

describe("createGuardedAgent: prepareStep", () => {
	it("sends a messages override to the model and carries it into the later steps", async () => {
		const clock = createFakeClock();
		const model = chatModel() as MockLanguageModelV4;
		const guarded = createGuardedAgent(options({ clock, model, prepareStep: replaceFirstStep }));

		await runToEnd(guarded, "元の計算の依頼");

		expect((await guarded.done).steps).toBe(3);
		expect(model.doStreamCalls).toHaveLength(3);
		for (const call of model.doStreamCalls) {
			const prompt = JSON.stringify(call.prompt);
			expect(prompt).toContain(REPLACED_TEXT);
			expect(prompt).not.toContain("元の計算の依頼");
		}
	});

	it("offers the model no tool at a step where prepareStep returns no active tool", async () => {
		const clock = createFakeClock();
		const model = chatModel() as MockLanguageModelV4;
		const guarded = createGuardedAgent(
			options({ clock, model, prepareStep: () => ({ activeTools: [] }) }),
		);

		await runToEnd(guarded, "こんにちは");

		expect((await guarded.done).stopReason).toBe("completed");
		expect(model.doStreamCalls[0]?.tools ?? []).toEqual([]);
	});

	it("sets no prepareStep on the agent when none is given", () => {
		const clock = createFakeClock();

		const guarded = createGuardedAgent(options({ clock }));

		expect(guarded.agent.settings).not.toHaveProperty("prepareStep");
	});

	it("ends the run as an error without leaking or logging the message when prepareStep throws", async () => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		const clock = createFakeClock();
		const guarded = createGuardedAgent(
			options({
				clock,
				prepareStep: () => {
					throw new Error(`summarizer failed with ${FAKE_SECRET}`);
				},
			}),
		);

		const chunks = await runToEnd(guarded, "計算してください");

		expect(await guarded.done).toMatchObject({
			stopReason: "error",
			steps: 0,
			error: { code: "unexpected", message: AGENT_RUN_ERROR_MESSAGE },
		});
		expect(JSON.stringify(chunks)).not.toContain(FAKE_SECRET);
		expect(consoleError).not.toHaveBeenCalled();
		consoleError.mockRestore();
	});

	it("still times out and ends the stream while prepareStep never settles", async () => {
		const clock = createFakeClock();
		const called = deferred();
		const guarded = createGuardedAgent(
			options({
				clock,
				prepareStep: () => {
					called.resolve();
					return new Promise<never>(() => {});
				},
			}),
		);

		const run = runToEnd(guarded, "計算してください");
		await called.promise;
		clock.advanceBy(LIMITS.maxDurationMs);
		await run;

		expect(await guarded.done).toMatchObject({ stopReason: "timeout", steps: 0 });
	});
});

describe("createGuardedAgent: telemetry", () => {
	afterEach(() => {
		globalThis.AI_SDK_TELEMETRY_INTEGRATIONS = undefined;
	});

	it("passes no telemetry setting to the SDK when none is given", () => {
		const clock = createFakeClock();

		const guarded = createGuardedAgent(options({ clock }));

		expect(guarded.agent.settings).not.toHaveProperty("telemetry");
	});

	it.each([true, false])(
		"enables telemetry under the function id with content recording %s",
		(recordContent) => {
			const clock = createFakeClock();

			const guarded = createGuardedAgent(
				options({ clock, telemetry: { functionId: "test-agent", recordContent } }),
			);

			expect(guarded.agent.settings.telemetry).toEqual({
				isEnabled: true,
				functionId: "test-agent",
				recordInputs: recordContent,
				recordOutputs: recordContent,
			});
		},
	);

	it.each([true, false])(
		"gives a registered integration the content only when recording is %s",
		async (recordContent) => {
			const events: string[] = [];
			const functionIds: unknown[] = [];
			const keep = (event: unknown) => {
				events.push(JSON.stringify(event));
				functionIds.push((event as { functionId?: unknown }).functionId);
			};
			registerTelemetry({ onStart: keep, onStepEnd: keep } as Telemetry);
			const clock = createFakeClock();
			const guarded = createGuardedAgent(
				options({ clock, telemetry: { functionId: "test-agent", recordContent } }),
			);

			await runToEnd(guarded, "秘密の依頼: こんにちは");
			await guarded.done;

			expect(functionIds).toEqual(["test-agent", "test-agent"]);
			expect(events[0]?.includes("秘密の依頼")).toBe(recordContent);
		},
	);
});

/** Records every step and the end of the run in the order the agent reports them. */
function stepObserver(): RunObserver & {
	readonly log: string[];
	readonly steps: StepView[];
} {
	const log: string[] = [];
	const steps: StepView[] = [];
	return {
		log,
		steps,
		onStepEnd: (step) => {
			log.push("step");
			steps.push(step);
		},
		onRunEnd: () => {
			log.push("end");
		},
	};
}

describe("createGuardedAgent: step observation", () => {
	it("reports every step in order, with its calls and text, before the run summary", async () => {
		const clock = createFakeClock();
		const observer = stepObserver();
		const guarded = createGuardedAgent(options({ clock, observers: [observer] }));

		await runToEnd(guarded, "計算してください");
		await guarded.done;

		expect(observer.log).toEqual(["step", "step", "step", "end"]);
		expect(observer.steps).toEqual([
			{
				toolCalls: [{ name: "calculator", input: { expression: "1 + 2" }, risk: "read-only" }],
				text: "",
			},
			{
				toolCalls: [{ name: "calculator", input: { expression: "3 * 4" }, risk: "read-only" }],
				text: "",
			},
			{ toolCalls: [], text: "1 + 2 = 3、3 * 4 = 12 です。" },
		]);
		const first = observer.steps[0];
		expect(Object.isFrozen(first)).toBe(true);
		expect(Object.isFrozen(first?.toolCalls)).toBe(true);
		expect(Object.isFrozen(first?.toolCalls[0])).toBe(true);
	});

	it("reports the steps of a direct agent.generate() as well", async () => {
		const clock = createFakeClock();
		const observer = stepObserver();
		const guarded = createGuardedAgent(options({ clock, observers: [observer] }));

		await guarded.agent.generate({ prompt: "計算してください", abortSignal: guarded.abortSignal });

		expect(observer.log).toEqual(["step", "step", "step", "end"]);
	});

	it.each([
		["writeNote", "write", { text: "メモ" }],
		["deleteNote", "destructive", { id: "A" }],
	] as const)("reports a call to %s with the risk %s", async (name, risk, input) => {
		const setup = approvalSetup({ tools: [writeNoteTool(), deleteNoteTool([])] });
		const observer = stepObserver();
		const guarded = approvalAgent(setup, {
			model: callThenAnswerModel([{ toolName: name, input: JSON.stringify(input) }]),
			observers: [observer],
		});

		await collectParts(guarded, [USER_DELETE]);
		await guarded.done;

		expect(observer.steps[0]?.toolCalls).toEqual([{ name, input, risk }]);
	});

	it("reports a call to a tool that is not in the set as destructive and keeps the run going", async () => {
		const clock = createFakeClock();
		const observer = stepObserver();
		const onObserverError = vi.fn();
		const guarded = createGuardedAgent(
			options({
				clock,
				model: callThenAnswerModel([{ toolName: "shellExec", input: '{"command":"ls"}' }]),
				observers: [observer],
				onObserverError,
			}),
		);

		await collectParts(guarded, [{ role: "user", content: "実行してください" }]);

		expect(await guarded.done).toMatchObject({ stopReason: "completed", steps: 2 });
		expect(observer.steps[0]?.toolCalls).toEqual([
			{ name: "shellExec", input: { command: "ls" }, risk: "destructive" },
		]);
		expect(onObserverError).not.toHaveBeenCalled();
	});

	it.each(["constructor", "__proto__", "riskOf"])(
		"reports every call of a step in order, taking the invented name %s for destructive",
		async (name) => {
			const clock = createFakeClock();
			const observer = stepObserver();
			const guarded = createGuardedAgent(
				options({
					clock,
					model: callThenAnswerModel([
						{ toolName: "calculator", input: '{"expression":"1 + 2"}' },
						{ toolName: name, input: "{}" },
					]),
					observers: [observer],
				}),
			);

			await collectParts(guarded, [{ role: "user", content: "計算してください" }]);
			await guarded.done;

			expect(observer.steps[0]?.toolCalls).toEqual([
				{ name: "calculator", input: { expression: "1 + 2" }, risk: "read-only" },
				{ name, input: {}, risk: "destructive" },
			]);
		},
	);

	it("reports a registered tool called with an invalid input with that tool's risk and the raw input", async () => {
		const clock = createFakeClock();
		const observer = stepObserver();
		const guarded = createGuardedAgent(
			options({
				clock,
				model: callThenAnswerModel([{ toolName: "calculator", input: "{壊れた" }]),
				observers: [observer],
			}),
		);

		await collectParts(guarded, [{ role: "user", content: "計算してください" }]);

		expect(await guarded.done).toMatchObject({ stopReason: "completed", steps: 2 });
		expect(observer.steps[0]?.toolCalls).toEqual([
			{ name: "calculator", input: "{壊れた", risk: "read-only" },
		]);
	});

	it("keeps the run and the other observers intact when onStepEnd throws", async () => {
		const clock = createFakeClock();
		const failure = new Error("step observer failed");
		const failing: RunObserver = {
			onStepEnd: () => {
				throw failure;
			},
			onRunEnd: () => {},
		};
		const later = stepObserver();
		const reported: [unknown, RunObserver][] = [];
		const guarded = createGuardedAgent(
			options({
				clock,
				observers: [failing, later],
				onObserverError: (error, observer) => reported.push([error, observer]),
			}),
		);

		await runToEnd(guarded, "計算してください");

		expect(await guarded.done).toMatchObject({
			stopReason: "completed",
			steps: 3,
			toolsCalled: ["calculator", "calculator"],
		});
		expect(later.log).toEqual(["step", "step", "step", "end"]);
		expect(reported).toEqual([
			[failure, failing],
			[failure, failing],
			[failure, failing],
		]);
	});

	it("keeps the run intact when onStepEnd and onObserverError both throw", async () => {
		const clock = createFakeClock();
		const later = stepObserver();
		const guarded = createGuardedAgent(
			options({
				clock,
				observers: [
					{
						onStepEnd: () => {
							throw new Error("step observer failed");
						},
						onRunEnd: () => {},
					},
					later,
				],
				onObserverError: () => {
					throw new Error("reporter failed");
				},
			}),
		);

		await runToEnd(guarded, "計算してください");

		expect((await guarded.done).stopReason).toBe("completed");
		expect(later.log).toEqual(["step", "step", "step", "end"]);
	});

	it("reports no step after the run has been finalised", async () => {
		const clock = createFakeClock();
		const observer = stepObserver();
		const guarded = createGuardedAgent(
			options({
				clock,
				model: midStreamErrorModel(new Error("overloaded")),
				observers: [observer],
			}),
		);

		await runToEnd(guarded, "こんにちは");
		await guarded.done;

		expect(observer.log).toEqual(["end"]);
	});
});

const TOOL_CALL_ERROR_TEXT = "ツールを呼び出せませんでした。";

/** The calls the SDK cannot turn into an execution; the model is told and carries on. */
const BAD_TOOL_CALLS = [
	["an unknown tool name", { toolName: "shellExec", input: '{"command":"ls"}' }],
	["an input the schema rejects", { toolName: "calculator", input: '{"expression":123}' }],
	["an input that is not JSON", { toolName: "calculator", input: '{"expression":' }],
] as const;

/** The first step asks for an unknown tool, the second one fails in the stream itself. */
function badCallThenStreamErrorModel(error: unknown): MockLanguageModelV4 {
	const badCall = toolLoopModel("shellExec").model;
	const failure = midStreamErrorModel(error);
	let step = 0;
	return new MockLanguageModelV4({
		doStream: (options) => {
			step += 1;
			return step === 1 ? badCall.doStream(options) : failure.doStream(options);
		},
	});
}

describe("createGuardedAgent: tool-call errors in the UI stream", () => {
	it.each(BAD_TOOL_CALLS)(
		"keeps the run going after %s and records how it really ended",
		async (_label, call) => {
			const clock = createFakeClock();
			const observer = stepObserver();
			const guarded = createGuardedAgent(
				options({ clock, model: callThenAnswerModel([call]), observers: [observer] }),
			);

			const chunks = await runToEnd(guarded, "実行してください");
			const summary = await guarded.done;

			expect(summary).toMatchObject({
				stopReason: "completed",
				steps: 2,
				totalTokens: { input: 2, output: 2 },
				toolsCalled: [call.toolName],
				error: undefined,
			});
			expect(observer.log).toEqual(["step", "step", "end"]);
			expect(chunks.find((chunk) => chunk.type === "finish")?.messageMetadata).toEqual({
				run: summary,
			});
			expect(chunks.some((chunk) => chunk.type === "error")).toBe(false);
		},
	);

	it.each(BAD_TOOL_CALLS)("sends a fixed text for %s", async (_label, call) => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock, model: callThenAnswerModel([call]) }));

		const chunks = await runToEnd(guarded, "実行してください");

		const failed = chunks.filter(
			(chunk) => chunk.type === "tool-input-error" || chunk.type === "tool-output-error",
		);
		expect(failed).toEqual([expect.objectContaining({ errorText: TOOL_CALL_ERROR_TEXT })]);
	});

	it("ends at the step limit when the model keeps asking for an unknown tool", async () => {
		const clock = createFakeClock();
		const { model, calls } = toolLoopModel("shellExec");
		const guarded = createGuardedAgent(
			options({ clock, model, limits: { ...LIMITS, maxSteps: 3 } }),
		);

		await runToEnd(guarded, "go");

		expect(calls()).toBe(3);
		expect(await guarded.done).toMatchObject({
			stopReason: "step-limit",
			steps: 3,
			error: undefined,
		});
	});

	it("still ends in error when the stream fails after a tool-call error", async () => {
		const clock = createFakeClock();
		const model = badCallThenStreamErrorModel(new Error(`bad key ${FAKE_SECRET}`));
		const guarded = createGuardedAgent(options({ clock, model }));

		const chunks = await runToEnd(guarded, "go");

		expect(await guarded.done).toMatchObject({
			stopReason: "error",
			toolsCalled: ["shellExec"],
			error: { code: "unexpected", message: AGENT_RUN_ERROR_MESSAGE },
		});
		expect(chunks.find((chunk) => chunk.type === "error")).toMatchObject({
			errorText: "エージェントの実行中にエラーが発生しました。",
		});
		expect(JSON.stringify(chunks)).not.toContain(FAKE_SECRET);
	});

	it("stops with the fatal code when an unknown call shares a step with a fatal tool error", async () => {
		const clock = createFakeClock();
		const fatal = new FatalLatch();
		const failing = defineAciTool({
			name: "failing",
			description: describeTool("Always fails fatally."),
			inputSchema: z.object({}),
			risk: "read-only",
			execute: () => {
				throw new FatalToolError("not-allowed", "許可されていません。");
			},
		});
		const tools = buildToolSet(
			[failing],
			{},
			{ clock, toolTimeoutMs: LIMITS.toolTimeoutMs, fatal },
		).tools;
		const model = callThenAnswerModel([
			{ toolName: "shellExec", input: "{}" },
			{ toolName: "failing", input: "{}" },
		]);
		const guarded = createGuardedAgent(options({ clock, model, tools }));

		await runToEnd(guarded, "go");

		expect(await guarded.done).toMatchObject({
			stopReason: "error",
			steps: 1,
			toolsCalled: ["shellExec", "failing"],
			error: { code: "not-allowed", message: "許可されていません。" },
		});
	});

	it("keeps the run going when a tool's execute throws", async () => {
		const clock = createFakeClock();
		const broken = defineAciTool({
			name: "broken",
			description: describeTool("Always throws."),
			inputSchema: z.object({}),
			risk: "read-only",
			execute: () => {
				throw new Error(`bad key ${FAKE_SECRET}`);
			},
		});
		const guarded = createGuardedAgent(
			options({
				clock,
				model: callThenAnswerModel([{ toolName: "broken", input: "{}" }]),
				tools: guardedTools(clock, [broken]),
			}),
		);

		const chunks = await runToEnd(guarded, "go");

		expect(await guarded.done).toMatchObject({ stopReason: "completed", steps: 2 });
		expect(JSON.stringify(chunks)).not.toContain(FAKE_SECRET);
	});

	it.each([
		["an unknown tool name", new NoSuchToolError({ toolName: FAKE_SECRET })],
		[
			"an invalid tool input",
			new InvalidToolInputError({
				toolName: "calculator",
				toolInput: FAKE_SECRET,
				cause: new Error(FAKE_SECRET),
			}),
		],
	])("does not finalise the run for %s", (_label, error) => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock }));

		expect(guarded.onError(error)).toBe(TOOL_CALL_ERROR_TEXT);
		expect(() => guarded.summary()).toThrow(PlatformError);
	});

	it.each([
		["an approval the history does not hold", new InvalidToolApprovalError({ approvalId: "a" })],
		["a message that only reads like a tool-call error", "Invalid input for tool calculator: x"],
		[
			"an error that only shares the SDK's name",
			Object.assign(new Error("Model tried to call unavailable tool 'x'."), {
				name: "AI_NoSuchToolError",
			}),
		],
	])("finalises the run in error for %s", (_label, error) => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock }));

		guarded.onError(error);

		expect(guarded.summary().stopReason).toBe("error");
	});

	it("leaves a timeout as it is when a tool-call error arrives after it", () => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock }));
		clock.advanceBy(LIMITS.maxDurationMs);

		expect(guarded.onError(new NoSuchToolError({ toolName: "x" }))).toBe(TOOL_CALL_ERROR_TEXT);
		expect(guarded.summary()).toMatchObject({ stopReason: "timeout", error: undefined });
	});
});

type ProviderStream = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"];
type ProviderPart = ProviderStream extends ReadableStream<infer Part> ? Part : never;

const PARTIAL_TEXT: readonly ProviderPart[] = [
	{ type: "stream-start", warnings: [] },
	{ type: "text-start", id: "t1" },
	{ type: "text-delta", id: "t1", delta: "途中まで" },
];

/**
 * A provider stream that yields one part per read and then errors itself (a dropped connection),
 * which is not an `error` part. `beforeBreaking` holds the failure back until the test is ready.
 */
function brokenStream(
	parts: readonly ProviderPart[],
	failure: unknown,
	beforeBreaking?: () => Promise<void>,
): ProviderStream {
	let next = 0;
	return new ReadableStream<ProviderPart>({
		async pull(controller) {
			const part = parts[next];
			next += 1;
			if (part !== undefined) {
				controller.enqueue(part);
				return;
			}
			await beforeBreaking?.();
			controller.error(failure);
		},
	});
}

function brokenModel(
	failure: unknown,
	parts: readonly ProviderPart[] = PARTIAL_TEXT,
	beforeBreaking?: () => Promise<void>,
): MockLanguageModelV4 {
	return new MockLanguageModelV4({
		doStream: async () => ({ stream: brokenStream(parts, failure, beforeBreaking) }),
	});
}

/** The first step is answered by `first`, every later one breaks. */
function breaksAfterFirstStep(first: MockLanguageModelV4, failure: unknown): MockLanguageModelV4 {
	const broken = brokenModel(failure);
	let step = 0;
	return new MockLanguageModelV4({
		doStream: (callOptions) => {
			step += 1;
			return step === 1 ? first.doStream(callOptions) : broken.doStream(callOptions);
		},
	});
}

async function readDirectly(guarded: GuardedAgent): Promise<void> {
	const result = await guarded.agent.stream({
		prompt: "計算してください",
		abortSignal: guarded.abortSignal,
	});
	for await (const _part of result.stream) {
		// drain
	}
}

/** The two ways a run's stream is read; each rejects with whatever broke it. */
const STREAM_READERS = [
	["agent.stream() read directly", readDirectly],
	[
		"createAgentUIStream",
		async (guarded: GuardedAgent) => {
			await runToEnd(guarded, "計算してください");
		},
	],
] as const;

/** What `done` holds right now, without advancing the clock. */
function doneNow(guarded: GuardedAgent): Promise<AgentRunSummary | "pending"> {
	return Promise.race([
		guarded.done,
		new Promise<"pending">((resolve) => setImmediate(() => resolve("pending"))),
	]);
}

const DROPPED = `socket closed, key ${FAKE_SECRET} for org acme`;

describe.each(STREAM_READERS)("createGuardedAgent: a broken provider stream, %s", (_path, read) => {
	let consoleError: MockInstance<typeof console.error>;
	beforeEach(() => {
		consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		consoleError.mockRestore();
	});

	it.each([
		["before its first part", []],
		["partway through the text", PARTIAL_TEXT],
	] as const)("settles in error once when it breaks %s", async (_when, parts) => {
		const clock = createFakeClock();
		const caller = new AbortController();
		const observer = recordingObserver();
		const failure = new Error(DROPPED);
		const guarded = createGuardedAgent(
			options({
				clock,
				model: brokenModel(failure, parts),
				signal: caller.signal,
				observers: [observer],
			}),
		);

		await expect(read(guarded)).rejects.toBe(failure);
		const summary = await doneNow(guarded);

		expect(summary).toEqual({
			stopReason: "error",
			steps: 0,
			totalTokens: { input: 0, output: 0, cacheRead: 0, reasoning: 0 },
			elapsedMs: 0,
			toolsCalled: [],
			error: { code: "unexpected", message: AGENT_RUN_ERROR_MESSAGE },
		});
		expect(JSON.stringify(summary)).not.toContain(FAKE_SECRET);
		expect(JSON.stringify(summary)).not.toContain("acme");
		caller.abort();
		clock.advanceBy(LIMITS.maxDurationMs);
		expect(guarded.summary()).toBe(summary);
		expect(observer.calls).toEqual([summary]);
		expect(consoleError).not.toHaveBeenCalled();
	});

	it.each([
		["a tool call", "calculator", '{"expression":"1 + 2"}'],
		["a rejected tool call", "shellExec", "{}"],
	])("keeps the totals of the step that ended with %s", async (_label, toolName, input) => {
		const clock = createFakeClock();
		const failure = new Error(DROPPED);
		const model = breaksAfterFirstStep(callThenAnswerModel([{ toolName, input }]), failure);
		const guarded = createGuardedAgent(options({ clock, model }));

		await expect(read(guarded)).rejects.toBe(failure);

		expect(await doneNow(guarded)).toMatchObject({
			stopReason: "error",
			steps: 1,
			totalTokens: { input: 1, output: 1, cacheRead: 0, reasoning: 0 },
			toolsCalled: [toolName],
			error: { code: "unexpected", message: AGENT_RUN_ERROR_MESSAGE },
		});
	});

	it("finalises once when an error part is followed by a broken stream", async () => {
		const clock = createFakeClock();
		const observer = recordingObserver();
		const failure = new Error(DROPPED);
		const model = brokenModel(failure, [
			...PARTIAL_TEXT,
			{ type: "error", error: new PlatformError("provider-unavailable", "overloaded") },
		]);
		const guarded = createGuardedAgent(options({ clock, model, observers: [observer] }));

		await expect(read(guarded)).rejects.toBe(failure);

		// The error part came first, so its code is the one that stays.
		expect(await doneNow(guarded)).toMatchObject({
			stopReason: "error",
			error: { code: "provider-unavailable" },
		});
		expect(observer.calls).toHaveLength(1);
	});

	it.each([
		[
			"an APICallError",
			new APICallError({ message: DROPPED, url: "https://x.test", requestBodyValues: {} }),
			"provider-unavailable",
		],
		// The provider's own timeout is not the run's deadline.
		["a TimeoutError of its own", new DOMException(DROPPED, "TimeoutError"), "unexpected"],
		["no value at all", undefined, "unexpected"],
	])("settles in error when it breaks with %s", async (_label, failure, code) => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock, model: brokenModel(failure) }));

		await expect(read(guarded)).rejects.toBe(failure);

		expect(await doneNow(guarded)).toMatchObject({ stopReason: "error", error: { code } });
	});
});

describe("createGuardedAgent: a broken provider stream and the other ways a run ends", () => {
	it.each([
		["aborted", "the SDK holds the run's signal", true],
		["aborted", "the SDK was not given the signal", false],
		["timeout", "the SDK holds the run's signal", true],
		["timeout", "the SDK was not given the signal", false],
	] as const)("stays %s when the stream breaks later and %s", async (stopReason, _how, given) => {
		const clock = createFakeClock();
		const caller = new AbortController();
		const observer = recordingObserver();
		const reached = deferred();
		const release = deferred();
		const model = brokenModel(new Error(DROPPED), PARTIAL_TEXT, () => {
			reached.resolve();
			return release.promise;
		});
		const guarded = createGuardedAgent(
			options({ clock, model, signal: caller.signal, observers: [observer] }),
		);
		const result = await guarded.agent.stream({
			prompt: "計算してください",
			...(given ? { abortSignal: guarded.abortSignal } : {}),
		});
		const drained = (async () => {
			for await (const _part of result.stream) {
				// drain
			}
		})().catch(() => {});
		await reached.promise;

		if (stopReason === "aborted") caller.abort();
		else clock.advanceBy(LIMITS.maxDurationMs);
		release.resolve();
		await drained;

		expect(await doneNow(guarded)).toMatchObject({ stopReason, error: undefined });
		expect(guarded.summary()).toMatchObject({ stopReason, error: undefined });
		expect(observer.calls).toHaveLength(1);
	});

	it("records an error part that carries no value as an error", async () => {
		const clock = createFakeClock();
		const guarded = createGuardedAgent(options({ clock, model: midStreamErrorModel(undefined) }));

		await runToEnd(guarded, "計算してください");

		expect(await guarded.done).toMatchObject({
			stopReason: "error",
			error: { code: "unexpected" },
		});
	});

	it("records the fatal tool error when the stream breaks after it", async () => {
		const clock = createFakeClock();
		const fatal = new FatalLatch();
		const ran = deferred();
		const failing = defineAciTool({
			name: "failing",
			description: describeTool("Always fails fatally."),
			inputSchema: z.object({}),
			risk: "read-only",
			execute: () => {
				ran.resolve();
				throw new FatalToolError("not-allowed", "許可されていません。");
			},
		});
		const tools = buildToolSet(
			[failing],
			{},
			{ clock, toolTimeoutMs: LIMITS.toolTimeoutMs, fatal },
		).tools;
		const model = brokenModel(
			new Error(DROPPED),
			[
				{ type: "stream-start", warnings: [] },
				{ type: "tool-call", toolCallId: "call-0", toolName: "failing", input: "{}" },
				{
					type: "finish",
					finishReason: { unified: "tool-calls", raw: undefined },
					usage: {
						inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
						outputTokens: { total: 1, text: 1, reasoning: 0 },
					},
				},
			],
			() => ran.promise,
		);
		const guarded = createGuardedAgent(options({ clock, model, tools }));

		await expect(readDirectly(guarded)).rejects.toThrow(DROPPED);

		expect(await doneNow(guarded)).toMatchObject({
			stopReason: "error",
			error: { code: "not-allowed", message: "許可されていません。" },
		});
	});

	it.each([
		["never reads", async (_stream: ReadableStream) => {}],
		[
			"reads once and cancels",
			async (stream: ReadableStream) => {
				const reader = stream.getReader();
				await reader.read();
				await reader.cancel();
			},
		],
	])("leaves a run open until its deadline when the caller %s", async (_label, abandon) => {
		const clock = createFakeClock();
		const observer = recordingObserver();
		const delta: ProviderPart = { type: "text-delta", id: "t1", delta: "続き" };
		// The break sits far beyond what the SDK's internal buffers read ahead.
		const parts = [...PARTIAL_TEXT, ...Array.from({ length: 100 }, () => delta)];
		const guarded = createGuardedAgent(
			options({ clock, model: brokenModel(new Error(DROPPED), parts), observers: [observer] }),
		);
		const result = await guarded.agent.stream({
			prompt: "計算してください",
			abortSignal: guarded.abortSignal,
		});

		await abandon(result.stream);
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(await doneNow(guarded)).toBe("pending");
		clock.advanceBy(LIMITS.maxDurationMs);
		expect(await doneNow(guarded)).toMatchObject({ stopReason: "timeout", error: undefined });
		expect(observer.calls).toHaveLength(1);
	});

	it.each([
		["an error", new PlatformError("invalid-request", DROPPED), "invalid-request"],
		// The SDK reports nothing for abort-like errors, even ones the run's signal did not cause.
		["a timeout of its own", new DOMException(DROPPED, "TimeoutError"), "unexpected"],
	])(
		"settles done when generate() fails outside a model call with %s",
		async (_l, failure, code) => {
			const clock = createFakeClock();
			const guarded = createGuardedAgent(
				options({
					clock,
					prepareStep: () => {
						throw failure;
					},
				}),
			);

			await expect(
				guarded.agent.generate({ prompt: "計算してください", abortSignal: guarded.abortSignal }),
			).rejects.toBe(failure);

			expect(await doneNow(guarded)).toMatchObject({
				stopReason: "error",
				steps: 0,
				error: { code, message: AGENT_RUN_ERROR_MESSAGE },
			});
		},
	);
});
