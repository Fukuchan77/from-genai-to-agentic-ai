import { randomUUID } from "node:crypto";
import { embed } from "ai";
import { asc, cosineDistance, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PlatformError } from "../../errors";
import { createDeterministicEmbeddingModel } from "../../mock/deterministic-embedding";
import { createFakeClock, type FakeClock } from "../../ports/clock";
import { createPgliteDatabase, type RagDatabase, type RagDatabaseHandle } from "../../rag/db";
import { agentMemories } from "../../rag/db/schema";
import {
	createSemanticMemoryStore,
	MEMORY_BODY_MAX_LENGTH,
	MEMORY_RECALL_MAX_LIMIT,
	type SemanticMemoryStore,
} from "./semantic-store";

const START = Date.parse("2026-12-16T00:00:00.000Z");
const SCOPE = "agent-a:conversation-1";
const DIMENSIONS = 768;
const EMOJI = "\u{1F600}"; // one code point, two UTF-16 units
const MOCK_EMBEDDING = createDeterministicEmbeddingModel({ dimensions: DIMENSIONS });

let handle: RagDatabaseHandle;
let clock: FakeClock;
let store: SemanticMemoryStore;

beforeAll(async () => {
	handle = await createPgliteDatabase();
});

afterAll(async () => {
	await handle.close();
});

beforeEach(async () => {
	await handle.db.execute(sql`TRUNCATE agent_memories`);
	clock = createFakeClock(START);
	store = createSemanticMemoryStore(handle.db, { clock });
});

/** A unit vector at `angle` radians from axis 0, leaning towards `axis`: similarity to axis 0 is cos(angle). */
function tilt(angle: number, axis = 1): number[] {
	const vector = new Array<number>(DIMENSIONS).fill(0);
	vector[0] = Math.cos(angle);
	vector[axis] = Math.sin(angle);
	return vector;
}

const QUERY = tilt(0);

async function embedText(text: string): Promise<number[]> {
	const { embedding } = await embed({ model: MOCK_EMBEDDING, value: text });
	return embedding;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error("expected the call to be rejected");
}

/** Wraps the database so every method call is recorded: a rejected input must send nothing. */
function watched(db: RagDatabase): { db: RagDatabase; calls: string[] } {
	const calls: string[] = [];
	const proxy = new Proxy(db, {
		get(target, property, receiver) {
			const value: unknown = Reflect.get(target, property, receiver);
			if (typeof value !== "function") return value;
			return (...args: unknown[]) => {
				calls.push(String(property));
				return (value as (...inner: unknown[]) => unknown).apply(target, args);
			};
		},
	});
	return { db: proxy, calls };
}

async function rowCount(db: RagDatabase = handle.db): Promise<number> {
	return db.$count(agentMemories);
}

async function insertRows(
	db: RagDatabase,
	rows: ReadonlyArray<{ scope: string; body: string; embedding: number[] }>,
): Promise<void> {
	const createdAt = new Date(START);
	for (let offset = 0; offset < rows.length; offset += 250) {
		await db
			.insert(agentMemories)
			.values(
				rows.slice(offset, offset + 250).map((row) => ({ id: randomUUID(), createdAt, ...row })),
			);
	}
}

function bodies(found: ReadonlyArray<{ body: string }>): string[] {
	return found.map((memory) => memory.body);
}

describe("remember and recall", () => {
	it("stores a memory and returns it with its id, scope, body and the clock's time", async () => {
		const stored = await store.remember({
			scope: SCOPE,
			body: "the sky is blue",
			embedding: QUERY,
		});
		expect(stored).toEqual({
			id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
			scope: SCOPE,
			body: "the sky is blue",
			createdAt: new Date(START),
		});
		const rows = await handle.db.select().from(agentMemories);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ id: stored.id, scope: SCOPE, body: "the sky is blue" });
		expect(rows[0]?.createdAt).toEqual(new Date(START));
	});

	it("gives each memory its own id, even for the same text", async () => {
		const first = await store.remember({ scope: SCOPE, body: "same", embedding: QUERY });
		const second = await store.remember({ scope: SCOPE, body: "same", embedding: QUERY });
		expect(first.id).not.toBe(second.id);
		expect(await rowCount()).toBe(2);
	});

	it("takes createdAt from the injected clock, not from the system time", async () => {
		await store.remember({ scope: SCOPE, body: "early", embedding: QUERY });
		clock.advanceBy(60_000);
		const later = await store.remember({ scope: SCOPE, body: "late", embedding: QUERY });
		expect(later.createdAt).toEqual(new Date(START + 60_000));
	});

	it("recalls a remembered text first when asked with the embedding of the same text", async () => {
		const texts = [
			"猫は夜に活動する",
			"The deploy runs on Fridays",
			"Tabs, not spaces",
			"海の深さ",
		];
		for (const body of texts) {
			await store.remember({ scope: SCOPE, body, embedding: await embedText(body) });
		}
		const found = await store.recall({
			scope: SCOPE,
			embedding: await embedText("Tabs, not spaces"),
			limit: 2,
		});
		expect(found).toHaveLength(2);
		expect(found[0]?.body).toBe("Tabs, not spaces");
		expect(found[0]?.similarity).toBeCloseTo(1, 5);
		expect(found[0]?.similarity).toBeGreaterThan(found[1]?.similarity ?? 1);
	});

	it("returns memories from the most similar to the least, whatever the order they were stored in", async () => {
		const angles = [0.9, 0.1, 0.5, 0.3, 0.7];
		for (const angle of angles) {
			clock.advanceBy(1000); // later memories are not the nearer ones
			await store.remember({ scope: SCOPE, body: `angle ${angle}`, embedding: tilt(angle) });
		}
		const found = await store.recall({ scope: SCOPE, embedding: QUERY, limit: 5 });
		expect(bodies(found)).toEqual([
			"angle 0.1",
			"angle 0.3",
			"angle 0.5",
			"angle 0.7",
			"angle 0.9",
		]);
		const similarities = found.map((memory) => memory.similarity);
		[0.1, 0.3, 0.5, 0.7, 0.9].forEach((angle, index) => {
			expect(similarities[index]).toBeCloseTo(Math.cos(angle), 5);
		});
	});

	it("returns id, scope, body and createdAt of each recalled memory", async () => {
		const stored = await store.remember({ scope: SCOPE, body: "kept", embedding: tilt(0.2) });
		const [found] = await store.recall({ scope: SCOPE, embedding: QUERY, limit: 1 });
		expect(found).toMatchObject({
			id: stored.id,
			scope: SCOPE,
			body: "kept",
			createdAt: new Date(START),
		});
	});

	it("ranks by direction, not by length of the vector", async () => {
		await store.remember({
			scope: SCOPE,
			body: "long but turned",
			embedding: tilt(0.4).map((x) => x * 50),
		});
		await store.remember({
			scope: SCOPE,
			body: "short and aligned",
			embedding: tilt(0.05).map((x) => x * 0.01),
		});
		const found = await store.recall({ scope: SCOPE, embedding: QUERY, limit: 2 });
		expect(bodies(found)).toEqual(["short and aligned", "long but turned"]);
	});
});

describe("scope isolation", () => {
	it("returns only the memories of the exact scope, even when other scopes are nearer", async () => {
		await store.remember({ scope: "other", body: "nearest, wrong scope", embedding: tilt(0.01) });
		await store.remember({ scope: `${SCOPE}-2`, body: "prefix-like scope", embedding: tilt(0.02) });
		await store.remember({ scope: SCOPE, body: "mine", embedding: tilt(0.6) });
		const found = await store.recall({ scope: SCOPE, embedding: QUERY, limit: 10 });
		expect(bodies(found)).toEqual(["mine"]);
	});

	it("does not treat the scope as a pattern", async () => {
		await store.remember({ scope: "agent-a:%", body: "pattern", embedding: tilt(0.1) });
		await store.remember({ scope: "agent-a:x", body: "plain", embedding: tilt(0.2) });
		const found = await store.recall({ scope: "agent-a:%", embedding: QUERY, limit: 10 });
		expect(bodies(found)).toEqual(["pattern"]);
	});

	it("returns nothing for a scope that has no memory", async () => {
		await store.remember({ scope: SCOPE, body: "x", embedding: tilt(0.1) });
		expect(await store.recall({ scope: "nobody", embedding: QUERY, limit: 5 })).toEqual([]);
	});

	it("returns limit rows of its own scope when over a hundred rows of other scopes are nearer", async () => {
		const others = Array.from({ length: 150 }, (_, index) => ({
			scope: "crowd",
			body: `crowd ${index}`,
			embedding: tilt(0.01 + index * 0.0005, 1 + (index % 600)),
		}));
		const mine = Array.from({ length: 12 }, (_, index) => ({
			scope: SCOPE,
			body: `mine ${index}`,
			embedding: tilt(0.8 + index * 0.01, 1 + index),
		}));
		await insertRows(handle.db, [...others, ...mine]);
		const found = await store.recall({ scope: SCOPE, embedding: QUERY, limit: 10 });
		expect(bodies(found)).toEqual(Array.from({ length: 10 }, (_, index) => `mine ${index}`));
	});
});

describe("recall when the planner would rank by the HNSW index", () => {
	// On a large table the planner ranks by the HNSW index, which returns about `hnsw.ef_search`
	// (40) nearest rows of every scope and filters the scope after. A small table is scanned
	// instead, so this database has no scope index and may not scan sequentially: the same plan.
	// pgvector 1.0 scans on by default until `limit` rows pass the filter (`hnsw.iterative_scan`), up
	// to `hnsw.max_scan_tuples`; it is off here so that the shortfall shows on a small table.
	let forced: RagDatabaseHandle;

	beforeAll(async () => {
		forced = await createPgliteDatabase();
		await forced.db.execute(sql`DROP INDEX agent_memories_scope`);
		const others = Array.from({ length: 1000 }, (_, index) => ({
			scope: "crowd",
			body: `crowd ${index}`,
			embedding: tilt(0.01 + index * 0.0002, 1 + (index % 700)),
		}));
		const mine = Array.from({ length: 12 }, (_, index) => ({
			scope: SCOPE,
			body: `mine ${index}`,
			embedding: tilt(0.8 + index * 0.01, 1 + index),
		}));
		await insertRows(forced.db, [...others, ...mine]);
		await forced.db.execute(sql`ANALYZE agent_memories`);
		await forced.db.execute(sql`SET enable_seqscan = off`);
		await forced.db.execute(sql`SET hnsw.iterative_scan = off`);
	}, 120_000);

	afterAll(async () => {
		await forced.close();
	});

	it("premise: a plain ordered query takes the HNSW index here and comes back empty", async () => {
		const distance = cosineDistance(agentMemories.embedding, QUERY);
		const naive = forced.db
			.select({ body: agentMemories.body })
			.from(agentMemories)
			.where(eq(agentMemories.scope, SCOPE))
			.orderBy(asc(distance))
			.limit(10);
		const literal = `[${QUERY.join(",")}]`;
		const plan = (await forced.db.execute(
			sql`EXPLAIN SELECT body FROM agent_memories WHERE scope = ${SCOPE} ORDER BY embedding <=> ${literal}::vector LIMIT 10`,
		)) as unknown as { rows: unknown[] };
		expect(JSON.stringify(plan.rows)).toContain("agent_memories_embedding_hnsw");
		expect(await naive).toHaveLength(0);
	}, 60_000);

	it("recall still returns limit rows of its scope, nearest first", async () => {
		const forcedStore = createSemanticMemoryStore(forced.db, { clock });
		const found = await forcedStore.recall({ scope: SCOPE, embedding: QUERY, limit: 10 });
		expect(bodies(found)).toEqual(Array.from({ length: 10 }, (_, index) => `mine ${index}`));
		const all = await forcedStore.recall({ scope: SCOPE, embedding: QUERY, limit: 50 });
		expect(all).toHaveLength(12);
	}, 60_000);
});

describe("limit", () => {
	beforeEach(async () => {
		for (const angle of [0.1, 0.2, 0.3]) {
			await store.remember({ scope: SCOPE, body: `angle ${angle}`, embedding: tilt(angle) });
		}
	});

	it("returns at most limit memories", async () => {
		expect(await store.recall({ scope: SCOPE, embedding: QUERY, limit: 1 })).toHaveLength(1);
		expect(await store.recall({ scope: SCOPE, embedding: QUERY, limit: 2 })).toHaveLength(2);
	});

	it("returns every memory when there are fewer than limit", async () => {
		const found = await store.recall({ scope: SCOPE, embedding: QUERY, limit: 50 });
		expect(bodies(found)).toEqual(["angle 0.1", "angle 0.2", "angle 0.3"]);
	});

	it("returns an empty list when the scope holds no memory", async () => {
		await handle.db.execute(sql`TRUNCATE agent_memories`);
		expect(await store.recall({ scope: SCOPE, embedding: QUERY, limit: 5 })).toEqual([]);
	});

	it("accepts the documented maximum and refuses one more", async () => {
		expect(MEMORY_RECALL_MAX_LIMIT).toBe(100);
		expect(
			await store.recall({ scope: SCOPE, embedding: QUERY, limit: MEMORY_RECALL_MAX_LIMIT }),
		).toHaveLength(3);
		const error = await rejection(
			store.recall({ scope: SCOPE, embedding: QUERY, limit: MEMORY_RECALL_MAX_LIMIT + 1 }),
		);
		expect((error as PlatformError).code).toBe("invalid-request");
	});

	const badLimits: Array<[string, number]> = [
		["0", 0],
		["a negative number", -1],
		["a fraction", 1.5],
		["a fraction below one", 0.5],
		["NaN", Number.NaN],
		["Infinity", Number.POSITIVE_INFINITY],
		["minus Infinity", Number.NEGATIVE_INFINITY],
		["a very large integer", 1_000_000_000],
		["MAX_SAFE_INTEGER", Number.MAX_SAFE_INTEGER],
		["a float beyond the integer range", 1e300],
	];

	it.each(badLimits)("refuses %s as limit and sends no statement", async (_name, limit) => {
		const spy = watched(handle.db);
		const spied = createSemanticMemoryStore(spy.db, { clock });
		const error = await rejection(spied.recall({ scope: SCOPE, embedding: QUERY, limit }));
		expect(error).toBeInstanceOf(PlatformError);
		expect((error as PlatformError).code).toBe("invalid-request");
		expect(spy.calls).toEqual([]);
	});
});

describe("ties", () => {
	it("puts the newer memory first when similarity is equal", async () => {
		await store.remember({ scope: SCOPE, body: "older", embedding: tilt(0.3) });
		clock.advanceBy(1000);
		await store.remember({ scope: SCOPE, body: "newer", embedding: tilt(0.3) });
		const found = await store.recall({ scope: SCOPE, embedding: QUERY, limit: 2 });
		expect(bodies(found)).toEqual(["newer", "older"]);
		expect(found[0]?.similarity).toBe(found[1]?.similarity);
	});

	it("orders equal similarity and equal time by id, the same way on every call", async () => {
		for (let index = 0; index < 8; index += 1) {
			await store.remember({ scope: SCOPE, body: `twin ${index}`, embedding: tilt(0.3) });
		}
		const first = await store.recall({ scope: SCOPE, embedding: QUERY, limit: 8 });
		const second = await store.recall({ scope: SCOPE, embedding: QUERY, limit: 8 });
		const ids = first.map((memory) => memory.id);
		expect(ids).toEqual([...ids].sort());
		expect(second.map((memory) => memory.id)).toEqual(ids);
	});

	it("keeps a tie from pushing out a nearer memory when limit cuts the list", async () => {
		await store.remember({ scope: SCOPE, body: "tie a", embedding: tilt(0.3) });
		await store.remember({ scope: SCOPE, body: "tie b", embedding: tilt(0.3) });
		await store.remember({ scope: SCOPE, body: "nearest", embedding: tilt(0.05) });
		const found = await store.recall({ scope: SCOPE, embedding: QUERY, limit: 2 });
		expect(found[0]?.body).toBe("nearest");
	});
});

describe("embedding validation", () => {
	const at = (index: number, replacement: number) =>
		QUERY.map((value, position) => (position === index ? replacement : value));

	const bad: Array<[string, number[]]> = [
		["an empty vector", []],
		["767 dimensions", new Array<number>(767).fill(0.1)],
		["769 dimensions", new Array<number>(769).fill(0.1)],
		["1,536 dimensions", new Array<number>(1536).fill(0.1)],
		["a NaN element", at(5, Number.NaN)],
		["an Infinity element", at(5, Number.POSITIVE_INFINITY)],
		["a minus Infinity element", at(767, Number.NEGATIVE_INFINITY)],
		["an element beyond float32 range", at(3, 1e39)],
		["an element whose square overflows float32", at(0, 1e30)],
		["a string element that looks like a number", at(2, "0.5" as unknown as number)],
		["the zero vector", new Array<number>(DIMENSIONS).fill(0)],
		["only negative zeros", new Array<number>(DIMENSIONS).fill(-0)],
		["a vector whose float32 norm underflows to zero", at(0, 1e-30)],
	];

	it.each(bad)("remember refuses %s and sends no statement", async (_name, embedding) => {
		const spy = watched(handle.db);
		const spied = createSemanticMemoryStore(spy.db, { clock });
		const error = await rejection(spied.remember({ scope: SCOPE, body: "x", embedding }));
		expect(error).toBeInstanceOf(PlatformError);
		expect((error as PlatformError).code).toBe("invalid-request");
		expect(spy.calls).toEqual([]);
		expect(await rowCount()).toBe(0);
	});

	it.each(bad)("recall refuses %s and sends no statement", async (_name, embedding) => {
		const spy = watched(handle.db);
		const spied = createSemanticMemoryStore(spy.db, { clock });
		const error = await rejection(spied.recall({ scope: SCOPE, embedding, limit: 3 }));
		expect((error as PlatformError).code).toBe("invalid-request");
		expect(spy.calls).toEqual([]);
	});

	it("refuses an embedding that is not an array", async () => {
		const error = await rejection(
			store.remember({ scope: SCOPE, body: "x", embedding: "nope" as unknown as number[] }),
		);
		expect((error as PlatformError).code).toBe("invalid-request");
	});

	it("accepts a negative or small vector that still has a direction", async () => {
		await store.remember({ scope: SCOPE, body: "small", embedding: at(0, 1e-4) });
		await store.remember({
			scope: SCOPE,
			body: "negative",
			embedding: QUERY.map((value) => -value),
		});
		const found = await store.recall({ scope: SCOPE, embedding: at(0, 1e-4), limit: 2 });
		expect(bodies(found)).toEqual(["small", "negative"]);
		expect(found[1]?.similarity).toBeCloseTo(-1, 5);
	});
});

describe("body and scope validation", () => {
	it("keeps a body of exactly 2,000 code points and refuses 2,001", async () => {
		expect(MEMORY_BODY_MAX_LENGTH).toBe(2000);
		const stored = await store.remember({
			scope: SCOPE,
			body: "x".repeat(2000),
			embedding: QUERY,
		});
		expect(stored.body).toHaveLength(2000);
		const error = await rejection(
			store.remember({ scope: SCOPE, body: "x".repeat(2001), embedding: QUERY }),
		);
		expect((error as PlatformError).code).toBe("invalid-request");
		expect(await rowCount()).toBe(1);
	});

	it("counts code points, so 2,000 emoji fit and 2,001 do not, whatever the UTF-16 length", async () => {
		const stored = await store.remember({
			scope: SCOPE,
			body: EMOJI.repeat(2000),
			embedding: QUERY,
		});
		expect(stored.body.length).toBe(4000);
		const error = await rejection(
			store.remember({ scope: SCOPE, body: EMOJI.repeat(2001), embedding: QUERY }),
		);
		expect((error as PlatformError).code).toBe("invalid-request");
	});

	it("counts 2,000 Japanese characters as within the limit", async () => {
		await store.remember({ scope: SCOPE, body: "あ".repeat(2000), embedding: QUERY });
		expect(await rowCount()).toBe(1);
	});

	const invalid: Array<[string, { scope: string; body: string }]> = [
		["an empty body", { scope: SCOPE, body: "" }],
		["a body over 2,000 characters", { scope: SCOPE, body: "y".repeat(2001) }],
		["a NUL in the body", { scope: SCOPE, body: "a\u0000b" }],
		["a lone high surrogate in the body", { scope: SCOPE, body: "a\ud800b" }],
		["a lone low surrogate in the body", { scope: SCOPE, body: "a\udc00b" }],
		["an empty scope", { scope: "", body: "x" }],
		["a NUL in the scope", { scope: "a\u0000b", body: "x" }],
		["a lone surrogate in the scope", { scope: "a\ud800b", body: "x" }],
	];

	it.each(invalid)("remember refuses %s and sends no statement", async (_name, input) => {
		const spy = watched(handle.db);
		const spied = createSemanticMemoryStore(spy.db, { clock });
		const error = await rejection(spied.remember({ ...input, embedding: QUERY }));
		expect((error as PlatformError).code).toBe("invalid-request");
		expect(spy.calls).toEqual([]);
		expect(await rowCount()).toBe(0);
	});

	const badScopes: Array<[string, string]> = [
		["an empty scope", ""],
		["a NUL in the scope", "a\u0000b"],
		["a lone surrogate in the scope", "a\udc00b"],
	];

	it.each(badScopes)("recall refuses %s and sends no statement", async (_name, scope) => {
		const spy = watched(handle.db);
		const spied = createSemanticMemoryStore(spy.db, { clock });
		const error = await rejection(spied.recall({ scope, embedding: QUERY, limit: 3 }));
		expect((error as PlatformError).code).toBe("invalid-request");
		expect(spy.calls).toEqual([]);
	});

	it("keeps text with well-formed surrogate pairs and any script", async () => {
		await store.remember({ scope: `${EMOJI}範囲`, body: `${EMOJI}記憶 ünï`, embedding: QUERY });
		const found = await store.recall({ scope: `${EMOJI}範囲`, embedding: QUERY, limit: 1 });
		expect(found[0]?.body).toBe(`${EMOJI}記憶 ünï`);
	});

	it("validates a megabyte of body without scanning it more than once per rule", async () => {
		const started = performance.now();
		const error = await rejection(
			store.remember({ scope: SCOPE, body: "\ud800".repeat(2_000_000), embedding: QUERY }),
		);
		expect((error as PlatformError).code).toBe("invalid-request");
		expect(performance.now() - started).toBeLessThan(1000);
	});
});

describe("error messages keep the memory text out", () => {
	const SECRET = "SECRET-MEMORY-BODY-91c2";

	it("does not echo the body of a refused call", async () => {
		const tooLong = await rejection(
			store.remember({ scope: SCOPE, body: `${SECRET}${"x".repeat(2000)}`, embedding: QUERY }),
		);
		const nul = await rejection(
			store.remember({ scope: SCOPE, body: `${SECRET}\u0000`, embedding: QUERY }),
		);
		const badEmbedding = await rejection(
			store.remember({ scope: SCOPE, body: SECRET, embedding: [1] }),
		);
		for (const caught of [tooLong, nul, badEmbedding]) {
			const text = JSON.stringify([(caught as Error).message, (caught as PlatformError).details]);
			expect(text).not.toContain(SECRET);
		}
	});

	it("turns a database failure into an error without the text, the statement or a cause", async () => {
		const dead = await createPgliteDatabase();
		await dead.close();
		// Precondition: the driver error itself does carry the text.
		const raw = await rejection(
			dead.db.insert(agentMemories).values({
				id: randomUUID(),
				scope: SCOPE,
				body: SECRET,
				embedding: QUERY,
				createdAt: new Date(START),
			}),
		);
		expect(String((raw as Error).message)).toContain(SECRET);

		const deadStore = createSemanticMemoryStore(dead.db, { clock });
		const error = await rejection(
			deadStore.remember({ scope: SCOPE, body: SECRET, embedding: QUERY }),
		);
		expect(error).toBeInstanceOf(PlatformError);
		expect((error as PlatformError).code).toBe("source-unavailable");
		expect(
			JSON.stringify([(error as Error).message, (error as PlatformError).details]),
		).not.toContain(SECRET);
		expect((error as Error).cause).toBeUndefined();

		const recallError = await rejection(
			deadStore.recall({ scope: SECRET, embedding: QUERY, limit: 3 }),
		);
		expect((recallError as PlatformError).code).toBe("source-unavailable");
		expect(
			JSON.stringify([(recallError as Error).message, (recallError as PlatformError).details]),
		).not.toContain(SECRET);
		expect((recallError as Error).cause).toBeUndefined();
		// Migrating a second in-memory database is slow when other suites run at the same time.
	}, 30_000);
});
