import { isSummaryMessage, type ModelMessage, type PrepareStepFunction, type ToolSet } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineAciTool } from "../aci/define-tool";
import { buildToolSet } from "../aci/tool-set";
import { createGuardedAgent, type LoopLimits } from "../agents/guarded-agent";
import { ConfigError } from "../config/load";
import { defaultModelFor, getModelEntry } from "../models/catalog";
import type { ModelEntry } from "../models/types";
import { createFakeClock } from "../ports/clock";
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

		const summary = await run(
			createCompactionStep({ entry: RUN_ENTRY, summarizer, onRecord, keepRecentExchanges: 1 }),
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
