import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PlatformError } from "../../errors";
import { createFakeClock, type FakeClock } from "../../ports/clock";
import { createPgliteDatabase, type RagDatabase, type RagDatabaseHandle } from "../../rag/db";
import { agentNotes } from "../../rag/db/schema";
import { createNoteStore, type NoteStore } from "./note-store";

const START = Date.parse("2026-12-16T00:00:00.000Z");
const SCOPE = "agent-a:conversation-1";
const EMOJI = "\u{1F600}"; // one code point, two UTF-16 units

let handle: RagDatabaseHandle;
let clock: FakeClock;
let store: NoteStore;

beforeAll(async () => {
	handle = await createPgliteDatabase();
});

afterAll(async () => {
	await handle.close();
});

beforeEach(async () => {
	await handle.db.execute(sql`TRUNCATE agent_notes`);
	clock = createFakeClock(START);
	store = createNoteStore(handle.db, { clock });
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error("expected the call to be rejected");
}

/** Wraps the database so every method call is recorded: a rejected input must leave it empty. */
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

async function rowCount(): Promise<number> {
	const rows = await handle.db.select().from(agentNotes);
	return rows.length;
}

describe("write and read", () => {
	it("stores a note and reads it back by scope and by key", async () => {
		const written = await store.write({ scope: SCOPE, key: "plan", content: "step 1" });
		expect(written).toEqual({
			scope: SCOPE,
			key: "plan",
			content: "step 1",
			updatedAt: new Date(START),
		});
		expect(await store.read({ scope: SCOPE })).toEqual([written]);
		expect(await store.read({ scope: SCOPE, key: "plan" })).toEqual([written]);
	});

	it("returns an empty list for a key that was never written", async () => {
		await store.write({ scope: SCOPE, key: "plan", content: "x" });
		expect(await store.read({ scope: SCOPE, key: "missing" })).toEqual([]);
		expect(await store.read({ scope: "nobody" })).toEqual([]);
	});

	it("reads all notes in code point order of the key, whatever the write order", async () => {
		for (const key of ["b", "\u{1F600}", "a", "é", "\uff5e", "Z", "9", "B", "10", "a1"]) {
			await store.write({ scope: SCOPE, key, content: key });
		}
		const keys = (await store.read({ scope: SCOPE })).map((note) => note.key);
		expect(keys).toEqual(["10", "9", "B", "Z", "a", "a1", "b", "é", "\uff5e", "\u{1F600}"]);
		expect((await store.read({ scope: SCOPE })).map((note) => note.key)).toEqual(keys);
	});

	it("keeps empty content, a key made of spaces and text of any script", async () => {
		await store.write({ scope: SCOPE, key: "empty", content: "" });
		await store.write({ scope: SCOPE, key: "   ", content: "spaces" });
		await store.write({ scope: SCOPE, key: "メモ", content: "日本語" });
		const notes = await store.read({ scope: SCOPE });
		expect(notes.map((note) => [note.key, note.content])).toEqual([
			["   ", "spaces"],
			["empty", ""],
			["メモ", "日本語"],
		]);
	});
});

describe("overwrite", () => {
	it("replaces the content of the same scope and key and moves updatedAt to the clock", async () => {
		await store.write({ scope: SCOPE, key: "plan", content: "old" });
		clock.advanceBy(60_000);
		const second = await store.write({ scope: SCOPE, key: "plan", content: "new" });
		expect(second.updatedAt).toEqual(new Date(START + 60_000));
		expect(await store.read({ scope: SCOPE })).toEqual([
			{ scope: SCOPE, key: "plan", content: "new", updatedAt: new Date(START + 60_000) },
		]);
		expect(await rowCount()).toBe(1);
	});

	it("takes updatedAt from the injected clock, not from the system time", async () => {
		const fixed = createFakeClock(Date.parse("2001-02-03T04:05:06.000Z"));
		const fixedStore = createNoteStore(handle.db, { clock: fixed });
		const note = await fixedStore.write({ scope: SCOPE, key: "k", content: "c" });
		expect(note.updatedAt).toEqual(new Date("2001-02-03T04:05:06.000Z"));
	});

	it("leaves the same key of another scope alone", async () => {
		await store.write({ scope: "one", key: "plan", content: "1" });
		await store.write({ scope: "two", key: "plan", content: "2" });
		await store.write({ scope: "one", key: "plan", content: "1b" });
		expect((await store.read({ scope: "two", key: "plan" })).map((n) => n.content)).toEqual(["2"]);
		expect((await store.read({ scope: "one", key: "plan" })).map((n) => n.content)).toEqual(["1b"]);
	});

	it("lets two concurrent writes to one key both succeed and leave a single row", async () => {
		const results = await Promise.allSettled([
			store.write({ scope: SCOPE, key: "race", content: "first" }),
			store.write({ scope: SCOPE, key: "race", content: "second" }),
			store.write({ scope: SCOPE, key: "race", content: "third" }),
		]);
		expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
		const notes = await store.read({ scope: SCOPE, key: "race" });
		expect(notes).toHaveLength(1);
		expect(["first", "second", "third"]).toContain(notes[0]?.content);
	});

	it("changes a row with one statement, so a write needs no earlier read", async () => {
		const spy = watched(handle.db);
		const spied = createNoteStore(spy.db, { clock });
		await spied.write({ scope: SCOPE, key: "plan", content: "x" });
		expect(spy.calls).toEqual(["insert"]);
	});
});

describe("scope isolation", () => {
	const SCOPES = [
		"agent",
		"agent-1",
		"Agent",
		"AGENT",
		"agent%",
		"agent_",
		"a%",
		"ag_nt",
		"%",
		"_",
	];

	it("returns only the notes of the exact scope, for read-all and for read-by-key", async () => {
		for (const scope of SCOPES) {
			await store.write({ scope, key: "shared", content: `in ${scope}` });
			await store.write({ scope, key: `only-${scope}`, content: scope });
		}
		for (const scope of SCOPES) {
			const all = await store.read({ scope });
			expect(all.map((note) => note.key)).toEqual([`only-${scope}`, "shared"]);
			expect(all.every((note) => note.scope === scope)).toBe(true);
			const byKey = await store.read({ scope, key: "shared" });
			expect(byKey.map((note) => note.content)).toEqual([`in ${scope}`]);
		}
	});

	it("does not treat the key as a pattern", async () => {
		await store.write({ scope: SCOPE, key: "abc", content: "1" });
		await store.write({ scope: SCOPE, key: "a%", content: "2" });
		expect((await store.read({ scope: SCOPE, key: "a%" })).map((n) => n.content)).toEqual(["2"]);
		expect(await store.read({ scope: SCOPE, key: "a_c" })).toEqual([]);
	});
});

describe("limits count code points like the database check", () => {
	it("accepts a key of 100 code points and refuses 101, whatever the UTF-16 length", async () => {
		const ok = EMOJI.repeat(100);
		expect(ok.length).toBe(200);
		await store.write({ scope: SCOPE, key: ok, content: "c" });
		expect(await store.read({ scope: SCOPE, key: ok })).toHaveLength(1);
		const error = await rejection(
			store.write({ scope: SCOPE, key: EMOJI.repeat(101), content: "c" }),
		);
		expect(error).toBeInstanceOf(PlatformError);
		expect((error as PlatformError).code).toBe("invalid-request");
		expect(await rowCount()).toBe(1);
	});

	it("accepts content of 4,000 code points and refuses 4,001", async () => {
		await store.write({ scope: SCOPE, key: "big", content: EMOJI.repeat(4000) });
		expect((await store.read({ scope: SCOPE, key: "big" }))[0]?.content).toBe(EMOJI.repeat(4000));
		const error = await rejection(
			store.write({ scope: SCOPE, key: "big2", content: EMOJI.repeat(4001) }),
		);
		expect((error as PlatformError).code).toBe("invalid-request");
		expect(await rowCount()).toBe(1);
	});

	it("counts a combining sequence per code point, the way char_length does", async () => {
		const decomposed = "é".repeat(50); // 100 code points, 50 graphemes
		await store.write({ scope: SCOPE, key: decomposed, content: "c" });
		const error = await rejection(
			store.write({ scope: SCOPE, key: `${decomposed}e`, content: "c" }),
		);
		expect((error as PlatformError).code).toBe("invalid-request");
	});
});

describe("input that never reaches the database", () => {
	const longKey = EMOJI.repeat(101);
	const longContent = "x".repeat(4001);
	const nul = "a\u0000b";
	const loneHigh = "a\ud800b";
	const loneLow = "a\udc00b";

	const writes: Array<[string, { scope: string; key: string; content: string }]> = [
		["an empty key", { scope: SCOPE, key: "", content: "c" }],
		["a key over 100 characters", { scope: SCOPE, key: longKey, content: "c" }],
		["content over 4,000 characters", { scope: SCOPE, key: "k", content: longContent }],
		["an empty scope", { scope: "", key: "k", content: "c" }],
		["a NUL in the scope", { scope: nul, key: "k", content: "c" }],
		["a NUL in the key", { scope: SCOPE, key: nul, content: "c" }],
		["a NUL in the content", { scope: SCOPE, key: "k", content: nul }],
		["a lone high surrogate in the scope", { scope: loneHigh, key: "k", content: "c" }],
		["a lone low surrogate in the key", { scope: SCOPE, key: loneLow, content: "c" }],
		["a lone surrogate in the content", { scope: SCOPE, key: "k", content: loneHigh }],
	];

	it.each(writes)(
		"write refuses %s with a validation error and sends no statement",
		async (_name, input) => {
			const spy = watched(handle.db);
			const spied = createNoteStore(spy.db, { clock });
			const error = await rejection(spied.write(input));
			expect(error).toBeInstanceOf(PlatformError);
			expect((error as PlatformError).code).toBe("invalid-request");
			expect(spy.calls).toEqual([]);
			expect(await rowCount()).toBe(0);
		},
	);

	const reads: Array<[string, { scope: string; key?: string }]> = [
		["an empty scope", { scope: "" }],
		["a NUL in the scope", { scope: nul }],
		["a lone surrogate in the scope", { scope: loneHigh }],
		["an empty key", { scope: SCOPE, key: "" }],
		["a NUL in the key", { scope: SCOPE, key: nul }],
		["a lone surrogate in the key", { scope: SCOPE, key: loneLow }],
		["a key over 100 characters", { scope: SCOPE, key: longKey }],
	];

	it.each(reads)(
		"read refuses %s with a validation error and sends no statement",
		async (_name, input) => {
			const spy = watched(handle.db);
			const spied = createNoteStore(spy.db, { clock });
			const error = await rejection(spied.read(input));
			expect((error as PlatformError).code).toBe("invalid-request");
			expect(spy.calls).toEqual([]);
		},
	);

	it("reads the 0-length content and well-formed surrogate pairs without complaint", async () => {
		await store.write({ scope: SCOPE, key: `${EMOJI}key`, content: `${EMOJI}` });
		expect(await store.read({ scope: SCOPE, key: `${EMOJI}key` })).toHaveLength(1);
	});

	it("validates a megabyte of content without scanning it more than once per rule", async () => {
		const started = performance.now();
		const error = await rejection(
			store.write({ scope: SCOPE, key: "k", content: "\ud800".repeat(2_000_000) }),
		);
		expect((error as PlatformError).code).toBe("invalid-request");
		expect(performance.now() - started).toBeLessThan(1000);
	});
});

describe("error messages keep the note content out", () => {
	const SECRET = "SECRET-NOTE-CONTENT-7f3a";

	it("does not echo the content of a refused write", async () => {
		const error = await rejection(
			store.write({ scope: SCOPE, key: "", content: `${SECRET}${"x".repeat(4000)}` }),
		);
		const text = JSON.stringify([(error as Error).message, (error as PlatformError).details]);
		expect(text).not.toContain(SECRET);
		const nulError = await rejection(
			store.write({ scope: SCOPE, key: "k", content: `${SECRET}\u0000` }),
		);
		expect(
			JSON.stringify([(nulError as Error).message, (nulError as PlatformError).details]),
		).not.toContain(SECRET);
	});

	it("turns a database failure into an error without the content, the statement or a cause", async () => {
		const dead = await createPgliteDatabase();
		await dead.close();
		// Precondition: the driver error itself does carry the content.
		const raw = await rejection(
			dead.db.insert(agentNotes).values({
				scope: SCOPE,
				key: "k",
				content: SECRET,
				updatedAt: new Date(START),
			}),
		);
		expect(String((raw as Error).message)).toContain(SECRET);

		const deadStore = createNoteStore(dead.db, { clock });
		const error = await rejection(deadStore.write({ scope: SCOPE, key: "k", content: SECRET }));
		expect(error).toBeInstanceOf(PlatformError);
		expect((error as PlatformError).code).toBe("source-unavailable");
		expect(
			JSON.stringify([(error as Error).message, (error as PlatformError).details]),
		).not.toContain(SECRET);
		expect((error as Error).cause).toBeUndefined();

		const readError = await rejection(deadStore.read({ scope: SCOPE }));
		expect((readError as PlatformError).code).toBe("source-unavailable");
		expect((readError as Error).cause).toBeUndefined();
		// Migrating a second in-memory database is slow when other suites run at the same time.
	}, 30_000);
});
