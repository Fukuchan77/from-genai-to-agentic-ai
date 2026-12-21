import type { ToolSet } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildToolSet } from "../../aci/tool-set";
import type { AnyAciTool, ToolOutcome, ToolRuntime } from "../../aci/types";
import { ConfigError } from "../../config/load";
import { PlatformError } from "../../errors";
import { getModelEntry, type ResolvedEmbeddingModel } from "../../models";
import { createFakeClock } from "../../ports/clock";
import { createApprovalGate } from "../../safety/approval-gate";
import { createMemoryAuditLog } from "../../safety/audit-log";
import type { Note, NoteStore, ReadNotesParams, WriteNoteParams } from "./note-store";
import type {
	Memory,
	RecalledMemory,
	RecallParams,
	RememberParams,
	SemanticMemoryStore,
} from "./semantic-store";
import { createNoteTools, createSemanticMemoryTools } from "./tools";

const SCOPE = "agent-a:conversation-1";
const UPDATED_AT = new Date("2026-12-21T00:00:00.000Z");
const EMOJI = "\u{1F600}"; // one code point, two UTF-16 units

function axis(index: number): number[] {
	return Array.from({ length: 768 }, (_, position) => (position === index ? 1 : 0));
}

/** Embeds by lookup, so a test can tell which text was embedded and with which model. */
function fakeEmbedding(options: {
	table?: Record<string, number[]>;
	fallback?: number[];
	seen?: { values: string[]; signals: (AbortSignal | undefined)[] };
	fail?: Error;
}): ResolvedEmbeddingModel {
	return {
		mode: "mock",
		entry: getModelEntry("mock:embedding-v1"),
		model: {
			specificationVersion: "v4",
			provider: "mock",
			modelId: "table",
			maxEmbeddingsPerCall: Number.POSITIVE_INFINITY,
			supportsParallelCalls: true,
			async doEmbed({ values, abortSignal }) {
				options.seen?.values.push(...values);
				options.seen?.signals.push(abortSignal);
				if (options.fail) throw options.fail;
				return {
					embeddings: values.map(
						(value) => options.table?.[value] ?? options.fallback ?? axis(767),
					),
					warnings: [],
				};
			},
		},
	};
}

function fakeNoteStore() {
	const writes: WriteNoteParams[] = [];
	const reads: ReadNotesParams[] = [];
	const rows: Note[] = [];
	const store: NoteStore = {
		async write(params) {
			writes.push(params);
			const note = { ...params, updatedAt: UPDATED_AT };
			rows.push(note);
			return note;
		},
		async read(params) {
			reads.push(params);
			return rows.filter(
				(row) => row.scope === params.scope && (params.key === undefined || row.key === params.key),
			);
		},
	};
	return { store, writes, reads, rows };
}

function fakeSemanticStore(recalled: readonly RecalledMemory[] = []) {
	const remembered: RememberParams[] = [];
	const recalls: RecallParams[] = [];
	const store: SemanticMemoryStore = {
		async remember(params) {
			remembered.push(params);
			const memory: Memory = {
				id: "memory-1",
				scope: params.scope,
				body: params.body,
				createdAt: UPDATED_AT,
			};
			return memory;
		},
		async recall(params) {
			recalls.push(params);
			return recalled;
		},
	};
	return { store, remembered, recalls };
}

/** A runtime with a real approval gate (in-memory audit log). */
function gatedRuntime(): ToolRuntime {
	const clock = createFakeClock();
	const gate = createApprovalGate({ clock, audit: createMemoryAuditLog() });
	return { clock, toolTimeoutMs: 1_000, gate: gate.handle("run-1") };
}

async function execute(
	tools: ToolSet,
	name: string,
	input: unknown,
	abortSignal?: AbortSignal,
): Promise<ToolOutcome<unknown>> {
	const run = tools[name]?.execute;
	if (!run) throw new Error(`tool ${name} is not registered`);
	return (await run(input, {
		toolCallId: `call-${name}`,
		messages: [],
		context: undefined,
		...(abortSignal ? { abortSignal } : {}),
	})) as ToolOutcome<unknown>;
}

function noteTools(store: NoteStore = fakeNoteStore().store) {
	return createNoteTools({ scope: SCOPE, store });
}

function semanticTools(
	options: { store?: SemanticMemoryStore; embedding?: ResolvedEmbeddingModel } = {},
) {
	return createSemanticMemoryTools({
		scope: SCOPE,
		store: options.store ?? fakeSemanticStore().store,
		embedding: options.embedding ?? fakeEmbedding({}),
	});
}

function built(tools: readonly AnyAciTool[]): ToolSet {
	return buildToolSet(tools, {}, gatedRuntime()).tools;
}

function propertyNames(tool: AnyAciTool): string[] {
	const schema = z.toJSONSchema(tool.inputSchema, { io: "input" }) as {
		properties?: Record<string, unknown>;
	};
	return Object.keys(schema.properties ?? {});
}

describe("memory tools: names and risk classes", () => {
	it("defines writeNote and remember as write, readNotes and recall as read-only", () => {
		const { writeNote, readNotes } = noteTools();
		const { remember, recall } = semanticTools();
		expect([writeNote, readNotes, remember, recall].map((t) => [t.name, t.risk])).toEqual([
			["writeNote", "write"],
			["readNotes", "read-only"],
			["remember", "write"],
			["recall", "read-only"],
		]);
	});

	it("offers each tool only its own input fields", () => {
		const { writeNote, readNotes } = noteTools();
		const { remember, recall } = semanticTools();
		expect(propertyNames(writeNote)).toEqual(["key", "content"]);
		expect(propertyNames(readNotes)).toEqual(["key"]);
		expect(propertyNames(remember)).toEqual(["text"]);
		expect(propertyNames(recall)).toEqual(["query", "limit"]);
	});
});

describe("memory tools: the scope is fixed when the tools are created", () => {
	it("rejects an input that names a scope, for every tool", () => {
		const { writeNote, readNotes } = noteTools();
		const { remember, recall } = semanticTools();
		const other = "someone-else";
		expect(writeNote.inputSchema.safeParse({ key: "k", content: "c", scope: other }).success).toBe(
			false,
		);
		expect(readNotes.inputSchema.safeParse({ scope: other }).success).toBe(false);
		expect(remember.inputSchema.safeParse({ text: "t", scope: other }).success).toBe(false);
		expect(recall.inputSchema.safeParse({ query: "q", limit: 3, scope: other }).success).toBe(
			false,
		);
	});

	it("passes the creation-time scope to every store call", async () => {
		const notes = fakeNoteStore();
		const semantic = fakeSemanticStore();
		const tools = built([
			...Object.values(noteTools(notes.store)),
			...Object.values(semanticTools({ store: semantic.store })),
		]);

		await execute(tools, "writeNote", { key: "plan", content: "step 1" });
		await execute(tools, "readNotes", {});
		await execute(tools, "remember", { text: "fact" });
		await execute(tools, "recall", { query: "fact", limit: 2 });

		expect(notes.writes.map((c) => c.scope)).toEqual([SCOPE]);
		expect(notes.reads.map((c) => c.scope)).toEqual([SCOPE]);
		expect(semantic.remembered.map((c) => c.scope)).toEqual([SCOPE]);
		expect(semantic.recalls.map((c) => c.scope)).toEqual([SCOPE]);
	});

	it("refuses an empty scope when the tools are created", () => {
		const store = fakeNoteStore().store;
		expect(() => createNoteTools({ scope: "", store })).toThrow(ConfigError);
		expect(() =>
			createSemanticMemoryTools({
				scope: "",
				store: fakeSemanticStore().store,
				embedding: fakeEmbedding({}),
			}),
		).toThrow(ConfigError);
	});
});

describe("note tools", () => {
	it("writes a note and tells the model the key and when it was saved", async () => {
		const notes = fakeNoteStore();
		const tools = built(Object.values(noteTools(notes.store)));

		const outcome = await execute(tools, "writeNote", { key: "plan", content: "step 1" });

		expect(notes.writes).toEqual([{ scope: SCOPE, key: "plan", content: "step 1" }]);
		expect(outcome).toEqual({
			ok: true,
			data: { key: "plan", updatedAt: UPDATED_AT.toISOString() },
		});
	});

	it("reads one note by key, or every note when the key is left out, without the scope", async () => {
		const notes = fakeNoteStore();
		const tools = built(Object.values(noteTools(notes.store)));
		await execute(tools, "writeNote", { key: "a", content: "first" });
		await execute(tools, "writeNote", { key: "b", content: "second" });

		const one = await execute(tools, "readNotes", { key: "b" });
		const all = await execute(tools, "readNotes", {});

		expect(notes.reads).toEqual([{ scope: SCOPE, key: "b" }, { scope: SCOPE }]);
		expect(one).toEqual({
			ok: true,
			data: [{ key: "b", content: "second", updatedAt: UPDATED_AT.toISOString() }],
		});
		expect(all).toMatchObject({ ok: true, data: [{ key: "a" }, { key: "b" }] });
		expect(JSON.stringify(all)).not.toContain(SCOPE);
	});

	it("returns an empty list, not an error, for a key nobody wrote", async () => {
		const tools = built(Object.values(noteTools()));
		expect(await execute(tools, "readNotes", { key: "missing" })).toEqual({
			ok: true,
			data: [],
		});
	});

	it("accepts a key and content at their limits and counts an emoji as one character", () => {
		const { writeNote } = noteTools();
		const schema = writeNote.inputSchema;
		expect(schema.safeParse({ key: "k".repeat(100), content: "c".repeat(4000) }).success).toBe(
			true,
		);
		expect(schema.safeParse({ key: EMOJI.repeat(100), content: EMOJI.repeat(4000) }).success).toBe(
			true,
		);
		expect(schema.safeParse({ key: "", content: "c" }).success).toBe(false);
	});

	it("reports a note the store rejects as a failure the model can act on", async () => {
		const store: NoteStore = {
			async write() {
				throw new PlatformError("invalid-request", "content は 4000 文字以内にしてください。");
			},
			async read() {
				return [];
			},
		};
		const tools = built(Object.values(noteTools(store)));

		const outcome = await execute(tools, "writeNote", { key: "k", content: "c" });

		expect(outcome).toMatchObject({
			ok: false,
			failure: { kind: "recoverable", summary: "content は 4000 文字以内にしてください。" },
		});
	});

	it("does not put a store driver error's text, which holds the note, into the failure", async () => {
		const store: NoteStore = {
			async write() {
				throw new Error("INSERT INTO agent_notes ... secret-note-body");
			},
			async read() {
				return [];
			},
		};
		const tools = built(Object.values(noteTools(store)));

		const outcome = await execute(tools, "writeNote", { key: "k", content: "secret-note-body" });

		expect(outcome.ok).toBe(false);
		expect(JSON.stringify(outcome)).not.toContain("secret-note-body");
	});
});

describe("semantic memory tools", () => {
	it("embeds the text with the injected model and stores the vector with the text", async () => {
		const semantic = fakeSemanticStore();
		const seen = { values: [] as string[], signals: [] as (AbortSignal | undefined)[] };
		const embedding = fakeEmbedding({ table: { ユーザーは紅茶が好き: axis(3) }, seen });
		const tools = built(Object.values(semanticTools({ store: semantic.store, embedding })));

		const outcome = await execute(tools, "remember", { text: "ユーザーは紅茶が好き" });

		expect(seen.values).toEqual(["ユーザーは紅茶が好き"]);
		expect(semantic.remembered).toEqual([
			{ scope: SCOPE, body: "ユーザーは紅茶が好き", embedding: axis(3) },
		]);
		expect(outcome).toEqual({ ok: true, data: { id: "memory-1" } });
	});

	it("embeds the query with the injected model and recalls with the limit", async () => {
		const semantic = fakeSemanticStore([
			{
				id: "m1",
				scope: SCOPE,
				body: "紅茶が好き",
				createdAt: UPDATED_AT,
				similarity: 0.87654321,
			},
		]);
		const seen = { values: [] as string[], signals: [] as (AbortSignal | undefined)[] };
		const embedding = fakeEmbedding({ table: { 好きな飲み物: axis(5) }, seen });
		const tools = built(Object.values(semanticTools({ store: semantic.store, embedding })));

		const outcome = await execute(tools, "recall", { query: "好きな飲み物", limit: 4 });

		expect(seen.values).toEqual(["好きな飲み物"]);
		expect(semantic.recalls).toEqual([{ scope: SCOPE, embedding: axis(5), limit: 4 }]);
		expect(outcome).toEqual({
			ok: true,
			data: [{ text: "紅茶が好き", similarity: 0.877, savedAt: UPDATED_AT.toISOString() }],
		});
		expect(JSON.stringify(outcome)).not.toContain(SCOPE);
	});

	it("embeds different queries to different vectors rather than a fixed one", async () => {
		const semantic = fakeSemanticStore();
		const embedding = fakeEmbedding({ table: { one: axis(1), two: axis(2) } });
		const tools = built(Object.values(semanticTools({ store: semantic.store, embedding })));

		await execute(tools, "recall", { query: "one", limit: 1 });
		await execute(tools, "recall", { query: "two", limit: 1 });

		expect(semantic.recalls.map((c) => c.embedding)).toEqual([axis(1), axis(2)]);
	});

	it("gives the embedding call the run's abort signal", async () => {
		const seen = { values: [] as string[], signals: [] as (AbortSignal | undefined)[] };
		const tools = built(Object.values(semanticTools({ embedding: fakeEmbedding({ seen }) })));
		const controller = new AbortController();

		await execute(tools, "recall", { query: "q", limit: 1 }, controller.signal);
		controller.abort();

		// The signal the model call got follows the run's signal, not a private one.
		expect(seen.signals[0]).toBeDefined();
		expect(seen.signals[0]?.aborted).toBe(true);
	});

	it("stores nothing and leaks no text when the embedding model fails", async () => {
		const semantic = fakeSemanticStore();
		const embedding = fakeEmbedding({ fail: new Error("provider said: secret-memory-text") });
		const tools = built(Object.values(semanticTools({ store: semantic.store, embedding })));

		const outcome = await execute(tools, "remember", { text: "secret-memory-text" });

		expect(outcome.ok).toBe(false);
		expect(semantic.remembered).toEqual([]);
		expect(JSON.stringify(outcome)).not.toContain("secret-memory-text");
	});

	it("fails a remember with a vector of the wrong size without storing it", async () => {
		const semantic = fakeSemanticStore();
		const embedding = fakeEmbedding({ fallback: [1, 0, 0] });
		const tools = built(Object.values(semanticTools({ store: semantic.store, embedding })));

		const outcome = await execute(tools, "remember", { text: "fact" });

		expect(outcome.ok).toBe(false);
		expect(semantic.remembered).toEqual([]);
	});

	it("rejects text over the 2,000 character limit before it is embedded", () => {
		const { remember } = semanticTools();
		expect(remember.inputSchema.safeParse({ text: "a".repeat(2000) }).success).toBe(true);
		expect(remember.inputSchema.safeParse({ text: "a".repeat(2001) }).success).toBe(false);
		// 2,000 emoji are 4,000 UTF-16 units but 2,000 characters.
		expect(remember.inputSchema.safeParse({ text: EMOJI.repeat(2000) }).success).toBe(true);
		expect(remember.inputSchema.safeParse({ text: EMOJI.repeat(2001) }).success).toBe(false);
	});

	it("rejects empty text, NUL and lone surrogates, which the table cannot hold", () => {
		const { remember, recall } = semanticTools();
		expect(remember.inputSchema.safeParse({ text: "" }).success).toBe(false);
		expect(remember.inputSchema.safeParse({ text: "a\u0000b" }).success).toBe(false);
		expect(remember.inputSchema.safeParse({ text: "a\ud800b" }).success).toBe(false);
		expect(recall.inputSchema.safeParse({ query: "", limit: 1 }).success).toBe(false);
		expect(recall.inputSchema.safeParse({ query: "a\u0000", limit: 1 }).success).toBe(false);
	});

	it("accepts a recall limit from 1 to 100 and nothing else", () => {
		const { recall } = semanticTools();
		const parse = (limit: unknown) => recall.inputSchema.safeParse({ query: "q", limit }).success;
		expect([1, 100].map(parse)).toEqual([true, true]);
		expect([0, 101, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "3"].map(parse)).toEqual(
			Array(7).fill(false),
		);
	});

	it("keeps the check on a very long input linear and quick", () => {
		const { remember } = semanticTools();
		const started = performance.now();
		expect(remember.inputSchema.safeParse({ text: EMOJI.repeat(2_000_000) }).success).toBe(false);
		expect(performance.now() - started).toBeLessThan(1_000);
	});
});

describe("memory tools: registration goes through the approval gate", () => {
	it("registers the write tools only in a runtime that has a gate", () => {
		const tools = [...Object.values(noteTools()), ...Object.values(semanticTools())];
		const ungated: ToolRuntime = { clock: createFakeClock(), toolTimeoutMs: 1_000 };

		expect(() => buildToolSet(tools, {}, ungated)).toThrow(ConfigError);
		const { tools: set } = buildToolSet(tools, {}, gatedRuntime());
		expect(Object.keys(set).sort()).toEqual(["readNotes", "recall", "remember", "writeNote"]);
	});

	it("leaves the write tools out in read-only mode and keeps the readers", () => {
		const tools = [...Object.values(noteTools()), ...Object.values(semanticTools())];
		const runtime: ToolRuntime = {
			clock: createFakeClock(),
			toolTimeoutMs: 1_000,
			mode: "read-only",
		};

		const { tools: set, disabled } = buildToolSet(tools, {}, runtime);

		expect(Object.keys(set).sort()).toEqual(["readNotes", "recall"]);
		expect(disabled.map((d) => d.name).sort()).toEqual(["remember", "writeNote"]);
	});

	it("does not convert a write tool directly, so the gate cannot be skipped", () => {
		const { writeNote } = noteTools();
		const { remember } = semanticTools();
		const runtime = gatedRuntime();

		expect(() => writeNote.toTool(runtime)).toThrow(ConfigError);
		expect(() => remember.toTool(runtime)).toThrow(ConfigError);
	});

	it("converts a read-only memory tool directly", () => {
		const { readNotes } = noteTools();
		const { recall } = semanticTools();
		const runtime = gatedRuntime();

		expect(() => readNotes.toTool(runtime)).not.toThrow();
		expect(() => recall.toTool(runtime)).not.toThrow();
	});
});
