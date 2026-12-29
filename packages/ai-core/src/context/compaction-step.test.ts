import { isSummaryMessage, type ModelMessage, type PrepareStepFunction, type ToolSet } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineAciTool } from "../aci/define-tool";
import { asRiskAware, buildToolSet } from "../aci/tool-set";
import { createGuardedAgent, type LoopLimits } from "../agents/guarded-agent";
import { createExternalContentLog } from "../agents/observer";
import { ConfigError } from "../config/load";
import { defaultModelFor, getModelEntry } from "../models/catalog";
import type { ModelEntry } from "../models/types";
import { createFakeClock } from "../ports/clock";
import { createApprovalGate } from "../safety/approval-gate";
import { createMemoryAuditLog } from "../safety/audit-log";
import { createRunSafety } from "../safety/external-content";
import { createTextStreamModel } from "../testing/mock-models";
import { describeTool } from "../testing/tool-description";
import type { CompactionOutcome, CompactionSummarizer, CompactionSummary } from "./compaction";
import {
	type CompactionStepOptions,
	composePrepareSteps,
	createCompactionStep,
	DEFAULT_KEEP_RECENT_EXCHANGES,
} from "./compaction-step";
import { defineSystemPrompt } from "./system-prompt";
import { estimateMessagesTokens } from "./token-budget";

type Step = PrepareStepFunction<ToolSet>;
type StepArgs = Parameters<Step>[0];
type StepResultOverride = Awaited<ReturnType<Step>>;

const filler = (label: string, lines = 40) =>
	Array.from(
		{ length: lines },
		(_, index) => `${label} line ${index}: the migration lock stayed held.`,
	).join("\n");

const user = (text: string): ModelMessage => ({ role: "user", content: text });
const assistant = (text: string): ModelMessage => ({ role: "assistant", content: text });

const SUMMARY: CompactionSummary = {
	openIssues: ["rotate the staging key"],
	decisions: ["use the blue-green rollout"],
	keyValues: [{ label: "ticket", value: "OPS-4821" }],
	summary: "The deploy was retried twice.",
};

function summarizerSpy(summary: CompactionSummary = SUMMARY) {
	return vi.fn<CompactionSummarizer>(async () => summary);
}

/** Two old turns, then the current turn: one user question and its answer. */
function history(): ModelMessage[] {
	return [
		user(filler("first")),
		assistant(filler("answer one")),
		user(filler("second")),
		assistant(filler("answer two")),
		user("what is next?"),
		assistant("ship it"),
	];
}

const mockEntry = getModelEntry(defaultModelFor("mock", "mock", "structured"));

function entryWithWindow(contextWindow: number): ModelEntry {
	return { ...mockEntry, contextWindow };
}

/** A window so small that every history in these tests is over the threshold. */
const TINY = entryWithWindow(100);
const HUGE = entryWithWindow(1_000_000);

function step(overrides: Partial<CompactionStepOptions> = {}): Step {
	return createCompactionStep({
		entry: TINY,
		summarizer: summarizerSpy(),
		keepRecentExchanges: 1,
		...overrides,
	});
}

function stepArgs(messages: ModelMessage[], extra: Partial<StepArgs> = {}): StepArgs {
	return {
		messages,
		initialMessages: messages,
		responseMessages: [],
		steps: [],
		stepNumber: 0,
		model: createTextStreamModel("unused"),
		instructions: "system prompt",
		initialInstructions: "system prompt",
		toolsContext: {},
		runtimeContext: {},
		...extra,
	};
}

function recorder() {
	const outcomes: CompactionOutcome[] = [];
	return { outcomes, onRecord: (outcome: CompactionOutcome) => void outcomes.push(outcome) };
}

describe("createCompactionStep", () => {
	it("returns only a messages override, with the older side replaced by a summary", async () => {
		const messages = history();

		const result = await step()(stepArgs(messages));

		// No instructions (or anything else) is overridden: the system prompt stays as it was.
		expect(Object.keys(result ?? {})).toEqual(["messages"]);
		const [summary, ...recent] = result?.messages ?? [];
		expect(summary && isSummaryMessage(summary)).toBe(true);
		expect(JSON.stringify(summary)).toContain("OPS-4821");
		expect(recent).toEqual(messages.slice(4));
	});

	it("overrides nothing and reports the skip when the history is below the threshold", async () => {
		const summarizer = summarizerSpy();
		const { outcomes, onRecord } = recorder();

		const result = await step({ entry: HUGE, summarizer, onRecord })(stepArgs(history()));

		expect(result).toBeUndefined();
		expect(summarizer).not.toHaveBeenCalled();
		expect(outcomes).toMatchObject([{ status: "skipped", reason: "below-threshold" }]);
	});

	it("starts at 70% of the context window unless another ratio is given", async () => {
		const tokens = estimateMessagesTokens(history());
		// 70% of this window is above the history's size, 50% of it is below.
		const wide = entryWithWindow(Math.floor(tokens / 0.65));
		// 70% of this window is below the history's size, 80% of it is above.
		const narrow = entryWithWindow(Math.floor(tokens / 0.75));

		expect(await step({ entry: wide })(stepArgs(history()))).toBeUndefined();
		expect(await step({ entry: wide, ratio: 0.5 })(stepArgs(history()))).toBeDefined();
		expect(await step({ entry: narrow })(stepArgs(history()))).toBeDefined();
		expect(await step({ entry: narrow, ratio: 0.8 })(stepArgs(history()))).toBeUndefined();
	});

	it("reports the compaction record", async () => {
		const { outcomes, onRecord } = recorder();

		await step({ onRecord })(stepArgs(history()));

		expect(outcomes).toMatchObject([{ status: "compacted", record: { summarizedMessages: 4 } }]);
	});

	it("overrides nothing and reports the failure when the summarizer throws", async () => {
		const { outcomes, onRecord } = recorder();
		const summarizer: CompactionSummarizer = () => {
			throw new TypeError("provider said no");
		};

		const result = await step({ summarizer, onRecord })(stepArgs(history()));

		expect(result).toBeUndefined();
		expect(outcomes).toMatchObject([
			{ status: "failed", reason: { kind: "summarizer-failed", errorName: "TypeError" } },
		]);
	});

	it("keeps the default number of recent exchanges when none is given", async () => {
		// No user message, so only the keep count decides what stays.
		const messages = Array.from({ length: 10 }, (_, index) => assistant(filler(`turn ${index}`)));

		const result = await createCompactionStep({ entry: TINY, summarizer: summarizerSpy() })(
			stepArgs(messages),
		);

		expect(DEFAULT_KEEP_RECENT_EXCHANGES).toBe(4);
		expect(result?.messages?.slice(1)).toEqual(messages.slice(-4));
	});

	it.each([
		["an empty history", [], {}],
		["a keep count larger than the history", history(), { keepRecentExchanges: 1e300 }],
	])("overrides nothing for %s", async (_, messages, overrides) => {
		const summarizer = summarizerSpy();
		const { outcomes, onRecord } = recorder();

		const result = await step({ summarizer, onRecord, ...overrides })(stepArgs(messages));

		expect(result).toBeUndefined();
		expect(summarizer).not.toHaveBeenCalled();
		expect(outcomes).toHaveLength(1);
		expect(outcomes[0]?.status).toBe("skipped");
	});

	it("hands the given abort signal to the summarizer", async () => {
		const controller = new AbortController();
		const summarizer = summarizerSpy();

		await step({ summarizer, signal: controller.signal })(stepArgs(history()));

		expect(summarizer.mock.calls[0]?.[0].signal).toBe(controller.signal);
	});

	it("keeps the history without summarizing once the signal is aborted", async () => {
		const summarizer = summarizerSpy();
		const { outcomes, onRecord } = recorder();

		const result = await step({ summarizer, onRecord, signal: AbortSignal.abort() })(
			stepArgs(history()),
		);

		expect(result).toBeUndefined();
		expect(summarizer).not.toHaveBeenCalled();
		expect(outcomes).toMatchObject([{ status: "failed", reason: { kind: "aborted" } }]);
	});

	it("stops waiting on a summarizer that is aborted while it works", async () => {
		const controller = new AbortController();
		const { outcomes, onRecord } = recorder();
		const summarizer: CompactionSummarizer = ({ signal }) =>
			new Promise((_, reject) => {
				signal?.addEventListener("abort", () => reject(new Error("aborted")));
				controller.abort();
			});

		const result = await step({ summarizer, onRecord, signal: controller.signal })(
			stepArgs(history()),
		);

		expect(result).toBeUndefined();
		expect(outcomes).toMatchObject([{ status: "failed", reason: { kind: "aborted" } }]);
	});

	it("does not summarize a history again when only its earlier summary is left to fold", async () => {
		const summarizer = summarizerSpy();
		const { outcomes, onRecord } = recorder();
		const compact = step({ summarizer, onRecord });
		const first = await compact(stepArgs(history()));
		const compacted = first?.messages ?? [];

		const second = await compact(stepArgs(compacted));

		expect(second).toBeUndefined();
		expect(summarizer).toHaveBeenCalledTimes(1);
		expect(outcomes[1]).toMatchObject({
			status: "skipped",
			reason: "nothing-to-summarize",
			tokens: estimateMessagesTokens(compacted),
		});
	});

	it("reports a summary-only history that fits as below the threshold", async () => {
		const compacted = (await step()(stepArgs(history())))?.messages ?? [];
		const { outcomes, onRecord } = recorder();

		await step({ entry: HUGE, onRecord })(stepArgs(compacted));

		expect(outcomes).toMatchObject([{ status: "skipped", reason: "below-threshold" }]);
	});

	it("folds the earlier summary into the next one once newer turns are old enough", async () => {
		const summarizer = summarizerSpy();
		const compact = step({ summarizer });
		const compacted = (await compact(stepArgs(history())))?.messages ?? [];

		const next = await compact(
			stepArgs([...compacted, user("and after that?"), assistant("monitor")]),
		);

		expect(summarizer).toHaveBeenCalledTimes(2);
		expect(summarizer.mock.calls[1]?.[0].messages[0]).toBe(compacted[0]);
		expect(next?.messages?.filter(isSummaryMessage)).toHaveLength(1);
	});

	it.each([
		[
			"throws",
			() => {
				throw new Error("record sink is down");
			},
		],
		[
			"rejects",
			async () => {
				throw new Error("record sink is down");
			},
		],
	])("still applies the compaction when onRecord %s", async (_, onRecord) => {
		const result = await step({ onRecord })(stepArgs(history()));

		expect(result?.messages?.[0] && isSummaryMessage(result.messages[0])).toBe(true);
	});

	it("does not let onRecord reach the array the SDK passed in", async () => {
		const messages = history();
		const onRecord = (outcome: CompactionOutcome) => {
			(outcome.messages as ModelMessage[]).length = 0;
		};
		const failing: CompactionSummarizer = async () => {
			throw new Error("no");
		};

		await step({ onRecord, summarizer: failing })(stepArgs(messages));
		await step({ onRecord, entry: HUGE })(stepArgs(messages));

		expect(messages).toHaveLength(6);
	});

	it("sends the compacted messages even if onRecord changes the reported array", async () => {
		const result = await step({
			onRecord: (outcome) => {
				(outcome.messages as ModelMessage[]).length = 0;
			},
		})(stepArgs(history()));

		expect(result?.messages).toHaveLength(3);
	});

	/** Rewrites every message it is given, in place. */
	const vandalize = (outcome: CompactionOutcome) => {
		for (const message of outcome.messages) {
			const { content } = message;
			if (typeof content !== "string") {
				for (const part of content) if (part.type === "text") part.text = "corrupted";
			}
			message.content = "corrupted";
		}
	};

	it("does not let onRecord rewrite the messages that are sent or the history they came from", async () => {
		const messages = history();
		const expected = structuredClone(messages);

		const result = await step({ onRecord: vandalize })(stepArgs(messages));

		expect(result?.messages).toHaveLength(3);
		expect(JSON.stringify(result?.messages)).not.toContain("corrupted");
		expect(messages).toEqual(expected);
	});

	it.each([
		["the summarizer fails", { summarizer: () => Promise.reject(new Error("no")) }],
		["nothing is over the threshold", { entry: HUGE }],
	])("does not let onRecord rewrite the history when %s", async (_, overrides) => {
		const messages: ModelMessage[] = [
			...history(),
			{ role: "user", content: [{ type: "text", text: "nested" }] },
		];
		const expected = structuredClone(messages);

		await step({ ...overrides, onRecord: vandalize })(stepArgs(messages));

		expect(messages).toEqual(expected);
	});

	it("gives onRecord an equal copy, URL and binary parts included", async () => {
		const url = new URL("https://example.com/diagram.png");
		const bytes = new Uint8Array([1, 2, 3]);
		const messages: ModelMessage[] = [
			{
				role: "user",
				content: [
					{ type: "file", data: url, mediaType: "image/png" },
					{ type: "file", data: bytes, mediaType: "application/octet-stream" },
					{ type: "file", data: bytes.buffer, mediaType: "application/octet-stream" },
				],
			},
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "d1",
						toolName: "lookup",
						input: JSON.parse('{"__proto__":{"since":"x"}}') as unknown,
					},
					{
						type: "tool-call",
						toolCallId: "d2",
						toolName: "lookup",
						input: { since: new Date(0) },
					},
				],
			},
		];
		const { outcomes, onRecord } = recorder();

		await step({ entry: HUGE, onRecord })(stepArgs(messages));

		const copy = outcomes[0]?.messages ?? [];
		expect(copy).toEqual(messages);
		const parts = copy[0]?.content;
		if (!Array.isArray(parts)) throw new Error("expected parts");
		const data = parts.map((part) => (part.type === "file" ? part.data : undefined));
		expect(data[0]).toBeInstanceOf(URL);
		expect(data[0]).not.toBe(url);
		expect(data[1]).not.toBe(bytes);
		expect(data[2]).not.toBe(bytes.buffer);
		expect(JSON.stringify(copy[1])).toBe(JSON.stringify(messages[1]));
	});

	it("still reports the outcome, without messages, when the history is too deep to copy", async () => {
		let input: unknown = "leaf";
		for (let depth = 0; depth < 30_000; depth += 1) input = [input];
		const messages: ModelMessage[] = [
			{
				role: "assistant",
				content: [{ type: "tool-call", toolCallId: "deep", toolName: "lookup", input }],
			},
		];
		const { outcomes, onRecord } = recorder();

		await step({ entry: HUGE, onRecord })(stepArgs(messages));

		expect(outcomes).toMatchObject([{ status: "skipped", messages: [] }]);
	});

	it.each([
		["a ratio of 0", { ratio: 0 }],
		["a ratio of 1", { ratio: 1 }],
		["a ratio that is not a number", { ratio: Number.NaN }],
		["a negative keep count", { keepRecentExchanges: -1 }],
		["a fractional keep count", { keepRecentExchanges: 1.5 }],
		["a keep count that is not a number", { keepRecentExchanges: Number.NaN }],
		["a context window that is not a number", { entry: entryWithWindow(Number.NaN) }],
		["a negative context window", { entry: entryWithWindow(-1) }],
		["an infinite context window", { entry: entryWithWindow(Number.POSITIVE_INFINITY) }],
	])("refuses to be created with %s", (_, overrides) => {
		expect(() => step(overrides)).toThrow(ConfigError);
	});
});

describe("composePrepareSteps", () => {
	const original = [user("original")];
	const replaced = [user("replaced by the first step")];

	it("gives a later step the messages an earlier step returned", async () => {
		const second = vi.fn<Step>(({ messages }) => ({
			messages: [...messages, user("added by the second step")],
		}));

		const result = await composePrepareSteps<ToolSet>(
			() => ({ messages: replaced }),
			second,
		)(stepArgs(original));

		expect(second.mock.calls[0]?.[0].messages).toEqual(replaced);
		expect(result?.messages).toEqual([...replaced, user("added by the second step")]);
	});

	it("keeps an earlier override when the later steps return nothing", async () => {
		const later = vi.fn<Step>(async () => undefined);

		const result = await composePrepareSteps<ToolSet>(
			async () => ({ messages: replaced, activeTools: ["search"] }),
			later,
			() => ({}),
		)(stepArgs(original));

		expect(result).toEqual({ messages: replaced, activeTools: ["search"] });
	});

	it("keeps an earlier activeTools when a later step only rewrites the messages", async () => {
		const result = await composePrepareSteps<ToolSet>(
			() => ({ activeTools: [] }),
			() => ({ messages: replaced }),
		)(stepArgs(original));

		expect(result).toEqual({ activeTools: [], messages: replaced });
	});

	it("allows only the tools that every restricting step allows", async () => {
		const compose = (first: string[], second: string[]) =>
			composePrepareSteps<ToolSet>(
				() => ({ activeTools: first }),
				() => ({ activeTools: second }),
			)(stepArgs(original));

		expect(await compose(["read", "write"], ["write", "search"])).toEqual({
			activeTools: ["write"],
		});
		expect(await compose([], ["read"])).toEqual({ activeTools: [] });
		expect(await compose(["read"], [])).toEqual({ activeTools: [] });
	});

	it("adds no instructions override when no step returns one", async () => {
		const result = await composePrepareSteps<ToolSet>(
			() => ({ messages: replaced }),
			() => ({ activeTools: [] }),
		)(stepArgs(original));

		expect(result).not.toHaveProperty("instructions");
		expect(result).not.toHaveProperty("system");
	});

	it("carries an instructions override to the later steps, the last one winning", async () => {
		const seen: unknown[] = [];
		const spy: Step = ({ instructions }) => void seen.push(instructions);

		const result = await composePrepareSteps<ToolSet>(
			() => ({ instructions: "first" }),
			spy,
			() => ({ system: "second" }),
			spy,
		)(stepArgs(original));

		expect(seen).toEqual(["first", "second"]);
		// The deprecated `system` field is folded in, so the SDK cannot prefer the earlier value.
		expect(result).toEqual({ instructions: "second" });
	});

	it("lets the later step win for single-value settings, and ignores undefined", async () => {
		const result = await composePrepareSteps<ToolSet>(
			() => ({ toolChoice: "required", temperature: 0.1, maxOutputTokens: 10 }),
			() =>
				({
					toolChoice: "none",
					temperature: undefined,
					toolOrder: ["read"],
				}) as unknown as StepResultOverride,
		)(stepArgs(original));

		expect(result).toEqual({
			toolChoice: "none",
			temperature: 0.1,
			maxOutputTokens: 10,
			toolOrder: ["read"],
		});
	});

	it("merges provider options per provider", async () => {
		const result = await composePrepareSteps<ToolSet>(
			() => ({ providerOptions: { ollama: { num_ctx: 8_000, think: true }, one: { a: 1 } } }),
			() => ({ providerOptions: { ollama: { think: false }, two: { b: 2 } } }),
		)(stepArgs(original));

		expect(result?.providerOptions).toEqual({
			ollama: { num_ctx: 8_000, think: false },
			one: { a: 1 },
			two: { b: 2 },
		});
	});

	it("shows a later step the model, contexts and sandbox an earlier one chose", async () => {
		const model = createTextStreamModel("chosen");
		const sandbox = {} as NonNullable<StepArgs["experimental_sandbox"]>;
		const later = vi.fn<Step>(() => undefined);
		const overrides = {
			model,
			runtimeContext: { run: "r1" },
			toolsContext: {},
			experimental_sandbox: sandbox,
		};

		const result = await composePrepareSteps<ToolSet>(() => overrides, later)(stepArgs(original));

		expect(later.mock.calls[0]?.[0]).toMatchObject(overrides);
		expect(later.mock.calls[0]?.[0].model).toBe(model);
		expect(later.mock.calls[0]?.[0].experimental_sandbox).toBe(sandbox);
		expect(result).toEqual(overrides);
	});

	it("passes the other step information through unchanged", async () => {
		const spy = vi.fn<Step>(() => undefined);
		const args = stepArgs(original, { stepNumber: 3 });

		await composePrepareSteps<ToolSet>(spy, spy)(args);

		for (const [received] of spy.mock.calls) {
			expect(received).toEqual(args);
		}
	});

	it("does not let a step change the array the SDK passed in or another step's input", async () => {
		const messages = [user("original")];
		const later = vi.fn<Step>(() => undefined);

		await composePrepareSteps<ToolSet>((args) => {
			args.messages.push(user("pushed in place"));
			return undefined;
		}, later)(stepArgs(messages));

		expect(messages).toEqual([user("original")]);
		expect(later.mock.calls[0]?.[0].messages).toEqual([user("original")]);
	});

	it("returns nothing when no step overrides anything", async () => {
		expect(await composePrepareSteps<ToolSet>()(stepArgs(original))).toBeUndefined();
		expect(
			await composePrepareSteps<ToolSet>(
				() => undefined,
				async () => ({ messages: undefined }) as unknown as StepResultOverride,
			)(stepArgs(original)),
		).toBeUndefined();
	});

	it("rejects with a step's error and does not run the steps after it", async () => {
		const later = vi.fn<Step>(() => undefined);

		const composed = composePrepareSteps<ToolSet>(() => {
			throw new Error("broken step");
		}, later);

		await expect(Promise.resolve(composed(stepArgs(original)))).rejects.toThrow("broken step");
		expect(later).not.toHaveBeenCalled();
	});
});

const LIMITS: LoopLimits = {
	maxSteps: 5,
	maxTotalTokens: 50_000,
	maxDurationMs: 120_000,
	toolTimeoutMs: 15_000,
};

const PROMPT = defineSystemPrompt({
	id: "compaction-test-agent",
	version: "1.0.0",
	goal: "Answer the learner's question.",
	boundaries: ["Do not call a tool that is not needed."],
	priorities: ["Correctness comes before brevity."],
}).render();

type GenerateResult = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;

const USAGE: GenerateResult["usage"] = {
	inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** Calls `readLog` twice, then answers. */
function toolLoopModel(): MockLanguageModelV4 {
	let calls = 0;
	return new MockLanguageModelV4({
		doGenerate: async (): Promise<GenerateResult> => {
			calls += 1;
			const done = calls > 2;
			return {
				content: done
					? [{ type: "text", text: "done" }]
					: [{ type: "tool-call", toolCallId: `c${calls}`, toolName: "readLog", input: "{}" }],
				finishReason: { unified: done ? "stop" : "tool-calls", raw: undefined },
				usage: USAGE,
				warnings: [],
			};
		},
	});
}

const readLog = defineAciTool({
	name: "readLog",
	description: describeTool("Returns a long log."),
	inputSchema: z.object({}),
	risk: "read-only",
	execute: () => filler("log", 80),
});

/** One earlier turn, then the current question. */
function conversation(): ModelMessage[] {
	return [user(filler("earlier")), assistant(filler("earlier answer")), user("check the log")];
}

async function run(prepareStep: Step, model: MockLanguageModelV4) {
	const clock = createFakeClock();
	const { tools } = buildToolSet([readLog], {}, { clock, toolTimeoutMs: LIMITS.toolTimeoutMs });
	const guarded = createGuardedAgent({
		model,
		instructions: PROMPT,
		tools,
		limits: LIMITS,
		clock,
		signal: new AbortController().signal,
		prepareStep,
	});
	await guarded.agent.generate({ messages: conversation(), abortSignal: guarded.abortSignal });
	return guarded.done;
}

/** A window the first step fits in and the history plus one log does not. */
const RUN_ENTRY = entryWithWindow(Math.floor((estimateMessagesTokens(conversation()) + 200) / 0.7));

const prompts = (model: MockLanguageModelV4) =>
	model.doGenerateCalls.map((call) => JSON.stringify(call.prompt));

describe("createCompactionStep in a guarded agent's run", () => {
	it("compacts once when the history outgrows the window, and later steps get the summary", async () => {
		const model = toolLoopModel();
		const summarizer = summarizerSpy();
		const { outcomes, onRecord } = recorder();

		// Two exchanges are kept, so the turn's only tool exchange is never old enough to replace.
		const summary = await run(
			createCompactionStep({ entry: RUN_ENTRY, summarizer, onRecord, keepRecentExchanges: 2 }),
			model,
		);

		expect(summary).toMatchObject({ stopReason: "completed", steps: 3 });
		const [first, second, third] = prompts(model);
		expect(first).toContain("earlier line 0");
		expect(first).not.toContain("OPS-4821");
		for (const prompt of [second, third]) {
			expect(prompt).toContain("OPS-4821");
			expect(prompt).not.toContain("earlier line 0");
			expect(prompt).not.toContain("earlier answer line 0");
			// The system prompt is sent as it was, and the current turn's tool result stays verbatim.
			expect(prompt).toContain("Answer the learner's question.");
			expect(prompt).toContain("log line 0");
		}
		expect(summarizer).toHaveBeenCalledTimes(1);
		expect(outcomes).toMatchObject([
			{ status: "skipped", reason: "below-threshold" },
			{ status: "compacted" },
			{ status: "skipped", reason: "nothing-to-summarize" },
		]);
	});

	it("finishes the run on the original history when summarizing fails", async () => {
		const model = toolLoopModel();
		const { outcomes, onRecord } = recorder();
		const summarizer: CompactionSummarizer = async () => {
			throw new Error("no");
		};

		const summary = await run(
			createCompactionStep({ entry: RUN_ENTRY, summarizer, onRecord, keepRecentExchanges: 1 }),
			model,
		);

		expect(summary).toMatchObject({ stopReason: "completed", steps: 3 });
		for (const prompt of prompts(model)) {
			expect(prompt).toContain("earlier line 0");
		}
		expect(outcomes.map((outcome) => outcome.status)).toEqual(["skipped", "failed", "failed"]);
	});

	it("works composed with a step that takes the tools away", async () => {
		const model = createTextStreamModel("done");

		await run(
			composePrepareSteps<ToolSet>(() => ({ activeTools: [] }), step()),
			model,
		);

		expect(prompts(model)[0]).toContain("OPS-4821");
		expect(model.doGenerateCalls[0]?.tools ?? []).toEqual([]);
	});
});

const QUESTION = "why did the deploy stall?";
const LOG_LINES = 80;

/** A log tool whose every answer is different, so a prompt shows which calls are still verbatim. */
function numberedLog() {
	let reads = 0;
	return defineAciTool({
		name: "readLog",
		description: describeTool("Returns a long log."),
		inputSchema: z.object({}),
		risk: "read-only",
		execute: () => {
			reads += 1;
			return filler(`log${reads}`, LOG_LINES);
		},
	});
}

/** Calls `readLog` `width` times in each of its first three steps, then answers. */
function longLoopModel(width = 1): MockLanguageModelV4 {
	let calls = 0;
	return new MockLanguageModelV4({
		doGenerate: async (): Promise<GenerateResult> => {
			calls += 1;
			const done = calls > 3;
			return {
				content: done
					? [{ type: "text", text: "done" }]
					: Array.from({ length: width }, (_, index) => ({
							type: "tool-call" as const,
							toolCallId: `s${calls}-${index}`,
							toolName: "readLog",
							input: "{}",
						})),
				finishReason: { unified: done ? "stop" : "tool-calls", raw: undefined },
				usage: USAGE,
				warnings: [],
			};
		},
	});
}

/** A window one step's logs fit in and two steps' logs do not. */
function entryForLogs(width: number): ModelEntry {
	const oneStep = width * estimateMessagesTokens([assistant(filler("log1", LOG_LINES))]);
	return entryWithWindow(Math.floor((oneStep * 1.5) / 0.7));
}

/** The IDs of the tool calls and of the tool results in one prompt. */
function pairs(model: MockLanguageModelV4, index: number) {
	const calls: string[] = [];
	const results: string[] = [];
	for (const message of model.doGenerateCalls[index]?.prompt ?? []) {
		if (typeof message.content === "string") continue;
		for (const part of message.content) {
			if (part.type === "tool-call") calls.push(part.toolCallId);
			if (part.type === "tool-result") results.push(part.toolCallId);
		}
	}
	return { calls, results };
}

describe("createCompactionStep in one question's long tool loop", () => {
	it.each([
		["one call", 1],
		["parallel calls", 2],
	])("summarizes the older work and keeps the question, with %s per step", async (_, width) => {
		const model = longLoopModel(width);
		const summarizer = summarizerSpy();
		const { outcomes, onRecord } = recorder();
		const clock = createFakeClock();
		const { tools } = buildToolSet(
			[numberedLog()],
			{},
			{ clock, toolTimeoutMs: LIMITS.toolTimeoutMs },
		);
		const guarded = createGuardedAgent({
			model,
			instructions: PROMPT,
			tools,
			limits: LIMITS,
			clock,
			signal: new AbortController().signal,
			prepareStep: createCompactionStep({
				entry: entryForLogs(width),
				summarizer,
				onRecord,
				keepRecentExchanges: 1,
			}),
		});

		await guarded.agent.generate({
			messages: [user(QUESTION)],
			abortSignal: guarded.abortSignal,
		});

		expect(await guarded.done).toMatchObject({ stopReason: "completed", steps: 4 });
		expect(outcomes.map((outcome) => outcome.status)).toEqual([
			"skipped",
			"skipped",
			"compacted",
			"compacted",
		]);
		for (const index of [2, 3]) {
			// Anything that reads the last user message as the question still finds it.
			const users = model.doGenerateCalls[index]?.prompt.filter(({ role }) => role === "user");
			expect(JSON.stringify(users?.at(-1))).toContain(QUESTION);
		}
		const [, , third, fourth] = prompts(model);
		for (const prompt of [third, fourth]) {
			expect(prompt?.split(QUESTION)).toHaveLength(2);
			expect(prompt?.split("OPS-4821")).toHaveLength(2);
			expect(prompt).not.toContain("log1 line 0");
		}
		// The latest exchange stays verbatim; a parallel step's results are all part of it.
		expect(third).toContain(`log${width + 1} line 0`);
		expect(third).toContain(`log${2 * width} line 0`);
		expect(fourth).not.toContain(`log${2 * width} line 0`);
		expect(fourth).toContain(`log${3 * width} line 0`);
		for (const index of [2, 3]) {
			const { calls, results } = pairs(model, index);
			expect(calls).toHaveLength(width);
			expect(results).toEqual(calls);
		}
		// The second summary is made from the first one and the exchange that has aged since.
		const [first, second] = summarizer.mock.calls.map(([input]) => input.messages);
		expect(first?.some(isSummaryMessage)).toBe(false);
		expect(second?.[0] && isSummaryMessage(second[0])).toBe(true);
		expect(JSON.stringify(second?.[0])).toContain("OPS-4821");
		expect(JSON.stringify(second)).not.toContain(QUESTION);
	});

	it("compacts a run that resumed an approved call, folding the approval as a whole", async () => {
		const executed: string[] = [];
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
		const clock = createFakeClock(1_000);
		const gate = createApprovalGate({
			clock,
			audit: createMemoryAuditLog(),
			secret: new Uint8Array(32).fill(7),
		});
		const { tools } = buildToolSet(
			[deleteNote, numberedLog()],
			{},
			{ clock, toolTimeoutMs: LIMITS.toolTimeoutMs, gate: gate.handle("run-1") },
		);
		const approval = gate.bind({
			runId: "run-1",
			tools: asRiskAware(tools),
			safety: createRunSafety({ log: createExternalContentLog() }),
			interactive: true,
		});
		const turns = [
			{ toolName: "deleteNote", input: '{"id":"A"}' },
			{ toolName: "readLog", input: "{}" },
			{ toolName: "readLog", input: "{}" },
		];
		let calls = 0;
		const model = new MockLanguageModelV4({
			doGenerate: async (): Promise<GenerateResult> => {
				const turn = turns[calls];
				calls += 1;
				return {
					content: turn
						? [{ type: "tool-call", toolCallId: `a${calls}`, ...turn }]
						: [{ type: "text", text: "done" }],
					finishReason: { unified: turn ? "tool-calls" : "stop", raw: undefined },
					usage: USAGE,
					warnings: [],
				};
			},
		});
		const { outcomes, onRecord } = recorder();
		const summarizer = summarizerSpy();
		const agent = () =>
			createGuardedAgent({
				model,
				instructions: PROMPT,
				tools,
				approval,
				limits: LIMITS,
				clock,
				signal: new AbortController().signal,
				prepareStep: createCompactionStep({
					entry: entryForLogs(1),
					summarizer,
					onRecord,
					keepRecentExchanges: 1,
				}),
			});
		const paused = agent();
		const first = await paused.agent.generate({
			messages: [user(QUESTION)],
			abortSignal: paused.abortSignal,
		});
		const request = first.content.find((part) => part.type === "tool-approval-request");
		if (request?.type !== "tool-approval-request") throw new Error("no approval was asked for");

		const resumed = agent();
		await resumed.agent.generate({
			messages: [
				user(QUESTION),
				...first.responseMessages,
				{
					role: "tool",
					content: [
						{ type: "tool-approval-response", approvalId: request.approvalId, approved: true },
					],
				},
			],
			abortSignal: resumed.abortSignal,
		});

		expect(executed).toEqual(["A"]);
		expect(await resumed.done).toMatchObject({ stopReason: "completed", steps: 3 });
		expect(outcomes.filter((outcome) => outcome.status === "failed")).toEqual([]);
		// The approved call, its request, the answer and the result are summarized together.
		const replaced = JSON.stringify(summarizer.mock.calls[0]?.[0].messages);
		for (const type of ["tool-call", "tool-approval-request", "tool-approval-response"]) {
			expect(replaced).toContain(`"type":"${type}"`);
		}
		expect(replaced).toContain('"type":"tool-result"');
		const last = model.doGenerateCalls.length - 1;
		expect(prompts(model)[last]).toContain(QUESTION);
		expect(prompts(model)[last]).not.toContain("deleteNote");
		expect(pairs(model, last).results).toEqual(pairs(model, last).calls);
	});
});
