import { isSummaryMessage, type ModelMessage, type ToolSet } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineAciTool } from "../../aci/define-tool";
import { asRiskAware, buildToolSet } from "../../aci/tool-set";
import type { ToolOutcome, ToolRuntime } from "../../aci/types";
import { createGuardedAgent, type LoopLimits } from "../../agents/guarded-agent";
import { createExternalContentLog } from "../../agents/observer";
import { ConfigError } from "../../config/load";
import { createDeterministicEmbeddingModel } from "../../mock/deterministic-embedding";
import { getModelEntry, type ResolvedEmbeddingModel } from "../../models";
import { defaultModelFor } from "../../models/catalog";
import type { ModelEntry } from "../../models/types";
import { createFakeClock, type FakeClock } from "../../ports/clock";
import { createPgliteDatabase, type RagDatabaseHandle } from "../../rag/db";
import { createApprovalGate } from "../../safety/approval-gate";
import { createMemoryAuditLog } from "../../safety/audit-log";
import { createRunSafety } from "../../safety/external-content";
import { describeTool } from "../../testing/tool-description";
import type { CompactionOutcome, CompactionSummarizer, CompactionSummary } from "../compaction";
import { defineSystemPrompt } from "../system-prompt";
import { estimateMessagesTokens } from "../token-budget";
import {
	type AgentMemory,
	type AgentMemoryConfig,
	type AgentMemoryDeps,
	createAgentMemory,
	MEMORY_KINDS,
	type MemoryKind,
} from "./agent-memory";
import { createNoteStore } from "./note-store";

const SCOPE = "agent-a:conversation-1";
const START = Date.parse("2026-12-23T00:00:00.000Z");

const SUMMARY: CompactionSummary = {
	openIssues: ["confirm the rollback plan"],
	decisions: ["retry the deploy"],
	keyValues: [{ label: "ticket", value: "OPS-4821" }],
	summary: "The log was read while looking into a stalled deploy.",
};

const mockEntry = getModelEntry(defaultModelFor("mock", "mock", "structured"));

function entryWithWindow(contextWindow: number): ModelEntry {
	return { ...mockEntry, contextWindow };
}

/** A window so small that every history in these tests is over the threshold. */
const TINY = entryWithWindow(100);

const EMBEDDING: ResolvedEmbeddingModel = {
	mode: "mock",
	entry: getModelEntry("mock:embedding-v1"),
	model: createDeterministicEmbeddingModel({ dimensions: 768 }),
};

let handle: RagDatabaseHandle;
let clock: FakeClock;

beforeAll(async () => {
	handle = await createPgliteDatabase();
});

afterAll(async () => {
	await handle.close();
});

beforeEach(async () => {
	await handle.db.execute(sql`TRUNCATE agent_notes, agent_memories`);
	clock = createFakeClock(START);
});

const summarizerSpy = () => vi.fn<CompactionSummarizer>(async () => SUMMARY);

function deps(overrides: Partial<AgentMemoryDeps> = {}): AgentMemoryDeps {
	return {
		db: handle.db,
		embedding: EMBEDDING,
		summarizer: summarizerSpy(),
		entry: TINY,
		clock,
		...overrides,
	};
}

function memoryOf(
	kinds: readonly MemoryKind[],
	overrides: Partial<AgentMemoryDeps> = {},
	config: Partial<AgentMemoryConfig> = {},
): AgentMemory {
	return createAgentMemory({ scope: SCOPE, kinds, ...config }, deps(overrides));
}

const toolNames = (memory: AgentMemory) => memory.tools.map((tool) => tool.name).sort();

function gatedRuntime(): ToolRuntime {
	const gate = createApprovalGate({ clock, audit: createMemoryAuditLog() });
	return { clock, toolTimeoutMs: 5_000, gate: gate.handle("run-1") };
}

async function execute(tools: ToolSet, name: string, input: unknown): Promise<unknown> {
	const run = tools[name]?.execute;
	if (!run) throw new Error(`tool ${name} is not registered`);
	const outcome = (await run(input, {
		toolCallId: `call-${name}`,
		messages: [],
		context: undefined,
	})) as ToolOutcome<unknown>;
	if (!outcome.ok) throw new Error(`tool ${name} failed: ${outcome.failure.summary}`);
	return outcome.data;
}

/** Three exchanges with no user message, so the keep count alone decides what stays. */
function longHistory(): ModelMessage[] {
	return ["one", "two", "three", "four", "five", "six"].map((label) => ({
		role: "assistant",
		content: `${label}: the migration lock stayed held. `.repeat(20),
	}));
}

async function prepare(memory: AgentMemory, messages: ModelMessage[] = longHistory()) {
	const step = memory.prepareStep;
	if (!step) throw new Error("the memory has no prepareStep");
	return await step({
		messages,
		initialMessages: messages,
		responseMessages: [],
		steps: [],
		stepNumber: 0,
		model: new MockLanguageModelV4(),
		instructions: "system prompt",
		initialInstructions: "system prompt",
		toolsContext: {},
		runtimeContext: {},
	});
}

const NOTE_TOOLS = ["readNotes", "writeNote"];
const SEMANTIC_TOOLS = ["recall", "remember"];
const ALL_TOOLS = [...NOTE_TOOLS, ...SEMANTIC_TOOLS].sort();

describe("createAgentMemory: what each kind gives", () => {
	it.each<[readonly MemoryKind[], readonly string[], boolean]>([
		[[], [], false],
		[["short-term"], [], true],
		[["state"], NOTE_TOOLS, false],
		[["semantic"], SEMANTIC_TOOLS, false],
		[["short-term", "state"], NOTE_TOOLS, true],
		[["short-term", "semantic"], SEMANTIC_TOOLS, true],
		[["semantic", "state"], ALL_TOOLS, false],
		[["short-term", "semantic", "state"], ALL_TOOLS, true],
	])("for %j: exactly these tools, and a prepareStep only for short-term", (kinds, tools, step) => {
		const memory = memoryOf(kinds);

		expect(toolNames(memory)).toEqual(tools);
		expect("prepareStep" in memory).toBe(step);
		expect(typeof memory.prepareStep).toBe(step ? "function" : "undefined");
	});

	it("reports each configured kind once, in a fixed order, and repeats no tool", () => {
		const configured: MemoryKind[] = ["state", "semantic", "state", "short-term", "semantic"];

		const memory = memoryOf(configured);
		configured.length = 0;

		expect(memory.kinds).toEqual(["short-term", "semantic", "state"]);
		expect(MEMORY_KINDS).toEqual(["short-term", "semantic", "state"]);
		expect(toolNames(memory)).toEqual(ALL_TOOLS);
		// Tool order is part of the prompt, so it must not follow the order kinds were written in.
		expect(memory.tools.map((tool) => tool.name)).toEqual(
			memoryOf(["short-term", "semantic", "state"]).tools.map((tool) => tool.name),
		);
	});

	it("rejects a kind it does not know instead of leaving it out", () => {
		const kinds = ["state", "shortterm"] as unknown as MemoryKind[];

		expect(() => memoryOf(kinds)).toThrow(ConfigError);
		expect(() => memoryOf(kinds)).toThrow(/short-term, semantic, state/);
	});
});

describe("createAgentMemory: missing dependencies", () => {
	it.each<[MemoryKind, keyof AgentMemoryDeps]>([
		["semantic", "db"],
		["semantic", "embedding"],
		["state", "db"],
		["short-term", "summarizer"],
	])("refuses %s memory without %s, and names both", (kind, dependency) => {
		const create = () => memoryOf([kind], { [dependency]: undefined });

		expect(create).toThrow(ConfigError);
		expect(create).toThrow(new RegExp(`${kind}.*${dependency}`));
	});

	it.each<[MemoryKind, Partial<AgentMemoryDeps>]>([
		["short-term", { db: undefined, embedding: undefined }],
		["state", { embedding: undefined, summarizer: undefined }],
		["semantic", { summarizer: undefined }],
	])("asks %s memory for nothing that only another kind uses", (kind, without) => {
		expect(() => memoryOf([kind], without)).not.toThrow();
	});

	it("refuses an empty scope for the kinds that store under it", () => {
		expect(() => memoryOf(["state"], {}, { scope: "" })).toThrow(ConfigError);
		expect(() => memoryOf(["semantic"], {}, { scope: "" })).toThrow(ConfigError);
	});
});

describe("createAgentMemory: short-term compaction", () => {
	it("replaces the older messages with a summary, keeping four exchanges by default", async () => {
		const messages = longHistory();

		const result = await prepare(memoryOf(["short-term"]), messages);

		const [summary, ...recent] = result?.messages ?? [];
		expect(summary && isSummaryMessage(summary)).toBe(true);
		expect(recent).toEqual(messages.slice(-4));
	});

	it("uses the configured ratio and number of exchanges to keep", async () => {
		const messages = longHistory();
		// The history is at about 75% of this window: over 70%, under 80%.
		const entry = entryWithWindow(Math.floor(estimateMessagesTokens(messages) / 0.75));
		const withSettings = (ratio: number) =>
			memoryOf(["short-term"], { entry }, { compaction: { ratio, keepRecentExchanges: 1 } });

		expect(await prepare(withSettings(0.8), messages)).toBeUndefined();
		const result = await prepare(withSettings(0.7), messages);
		expect(result?.messages?.slice(1)).toEqual(messages.slice(-1));
	});

	it.each([
		["a ratio of 0", { ratio: 0, keepRecentExchanges: 1 }],
		["a ratio of 1", { ratio: 1, keepRecentExchanges: 1 }],
		["a NaN ratio", { ratio: Number.NaN, keepRecentExchanges: 1 }],
		["a negative keep count", { ratio: 0.7, keepRecentExchanges: -1 }],
		["a fractional keep count", { ratio: 0.7, keepRecentExchanges: 1.5 }],
	])("refuses %s when the memory is created", (_, compaction) => {
		expect(() => memoryOf(["short-term"], {}, { compaction })).toThrow(ConfigError);
	});

	it("hands every compaction outcome to the caller's record callback", async () => {
		const outcomes: CompactionOutcome[] = [];
		const onRecord = (outcome: CompactionOutcome) => void outcomes.push(outcome);

		await prepare(memoryOf(["short-term"], { onRecord }));
		const summarizer: CompactionSummarizer = async () => {
			throw new TypeError("provider said no");
		};
		await prepare(memoryOf(["short-term"], { onRecord, summarizer }));

		expect(outcomes).toMatchObject([
			{ status: "compacted", record: { summarizedMessages: 2 } },
			{ status: "failed", reason: { kind: "summarizer-failed", errorName: "TypeError" } },
		]);
	});

	it("passes the caller's abort signal to the summarizer, and does not call it once aborted", async () => {
		const controller = new AbortController();
		const summarizer = summarizerSpy();
		const memory = memoryOf(["short-term"], { summarizer, signal: controller.signal });

		await prepare(memory);
		expect(summarizer.mock.calls[0]?.[0].signal).toBe(controller.signal);

		controller.abort();
		expect(await prepare(memory)).toBeUndefined();
		expect(summarizer).toHaveBeenCalledTimes(1);
	});
});

describe("createAgentMemory: the stores behind the tools", () => {
	it("keeps notes under the configured scope, stamped by the given clock", async () => {
		const { tools } = buildToolSet(memoryOf(["state"]).tools, {}, gatedRuntime());

		await execute(tools, "writeNote", { key: "plan", content: "step 1" });

		const stored = await createNoteStore(handle.db).read({ scope: SCOPE });
		expect(stored).toEqual([
			{ scope: SCOPE, key: "plan", content: "step 1", updatedAt: new Date(START) },
		]);
		const other = memoryOf(["state"], {}, { scope: "agent-b" });
		const otherTools = buildToolSet(other.tools, {}, gatedRuntime()).tools;
		expect(await execute(otherTools, "readNotes", {})).toEqual([]);
	});

	it("recalls what was remembered in the same scope, using the given model and clock", async () => {
		const { tools } = buildToolSet(memoryOf(["semantic"]).tools, {}, gatedRuntime());

		await execute(tools, "remember", { text: "the user prefers bullet points" });

		expect(await execute(tools, "recall", { query: "the user prefers bullet points", limit: 3 }))
			// The same text embeds to the same vector, so it is a perfect match.
			.toEqual([
				{
					text: "the user prefers bullet points",
					similarity: 1,
					savedAt: new Date(START).toISOString(),
				},
			]);
		const other = memoryOf(["semantic"], {}, { scope: "agent-b" });
		const otherTools = buildToolSet(other.tools, {}, gatedRuntime()).tools;
		expect(await execute(otherTools, "recall", { query: "bullet points", limit: 3 })).toEqual([]);
	});
});

const NOTE = "roll out blue-green; reference NOTE-7731";

const LIMITS: LoopLimits = {
	maxSteps: 8,
	maxTotalTokens: 100_000,
	maxDurationMs: 120_000,
	toolTimeoutMs: 15_000,
};

const PROMPT = defineSystemPrompt({
	id: "memory-test-agent",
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

const readLog = defineAciTool({
	name: "readLog",
	description: describeTool("Returns a long log."),
	inputSchema: z.object({}),
	risk: "read-only",
	execute: () => "the migration lock stayed held.\n".repeat(80),
});

/** Writes a note, reads a long log twice, then reads the note back and answers. */
function noteTakingModel(): MockLanguageModelV4 {
	const script = [
		{ toolName: "writeNote", input: JSON.stringify({ key: "decision", content: NOTE }) },
		{ toolName: "readLog", input: "{}" },
		{ toolName: "readLog", input: "{}" },
		{ toolName: "readNotes", input: "{}" },
	];
	let calls = 0;
	return new MockLanguageModelV4({
		doGenerate: async (): Promise<GenerateResult> => {
			const call = script[calls];
			calls += 1;
			return {
				content: call
					? [{ type: "tool-call", toolCallId: `c${calls}`, ...call }]
					: [{ type: "text", text: "done" }],
				finishReason: { unified: call ? "tool-calls" : "stop", raw: undefined },
				usage: USAGE,
				warnings: [],
			};
		},
	});
}

describe("createAgentMemory: notes and compaction in one run", () => {
	it("keeps a note readable after compaction removed the call that wrote it", async () => {
		const outcomes: CompactionOutcome[] = [];
		const memory = memoryOf(
			["short-term", "state"],
			{
				// A threshold of 210 tokens: under it after the note, over it after the first log.
				entry: entryWithWindow(300),
				onRecord: (outcome) => void outcomes.push(outcome),
			},
			{ compaction: { ratio: 0.7, keepRecentExchanges: 1 } },
		);
		const gate = createApprovalGate({ clock, audit: createMemoryAuditLog() });
		const { tools } = buildToolSet(
			[...memory.tools, readLog],
			{},
			{
				clock,
				toolTimeoutMs: LIMITS.toolTimeoutMs,
				gate: gate.handle("run-1"),
			},
		);
		const approval = gate.bind({
			runId: "run-1",
			tools: asRiskAware(tools),
			safety: createRunSafety({ log: createExternalContentLog() }),
			interactive: false,
		});
		const model = noteTakingModel();
		const guarded = createGuardedAgent({
			model,
			instructions: PROMPT,
			tools,
			approval,
			limits: LIMITS,
			clock,
			signal: new AbortController().signal,
			prepareStep: memory.prepareStep,
		});

		await guarded.agent.generate({
			messages: [{ role: "user", content: "why did the deploy stall?" }],
			abortSignal: guarded.abortSignal,
		});

		expect(await guarded.done).toMatchObject({ stopReason: "completed", steps: 5 });
		expect(outcomes.map((outcome) => outcome.status)).toContain("compacted");
		const prompts = model.doGenerateCalls.map((call) => JSON.stringify(call.prompt));
		// Right after writing, the note is in the history as the call that wrote it.
		expect(prompts[1]).toContain("NOTE-7731");
		// Compaction replaced that call with a summary that does not hold the note.
		expect(prompts[3]).toContain("OPS-4821");
		expect(prompts[3]).not.toContain("NOTE-7731");
		// Reading the store brings it back.
		expect(prompts[4]).toContain("NOTE-7731");
		expect(await execute(tools, "readNotes", { key: "decision" })).toEqual([
			{ key: "decision", content: NOTE, updatedAt: new Date(START).toISOString() },
		]);
	});
});
