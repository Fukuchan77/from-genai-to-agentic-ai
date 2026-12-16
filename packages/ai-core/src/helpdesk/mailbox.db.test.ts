import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformError } from "../errors";
import { createFakeClock, type FakeClock } from "../ports/clock";
import { createPgliteDatabase, type RagDatabase, type RagDatabaseHandle } from "../rag/db";
import { helpdeskOutbox } from "../rag/db/schema";
import { createMailbox, type Mailbox, TicketNotFoundError } from "./mailbox";
import { createTicketStore, type TicketStore } from "./ticket-store";

const START = Date.parse("2026-10-18T00:00:00.000Z");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let handle: RagDatabaseHandle;
let clock: FakeClock;
let mailbox: Mailbox;
let tickets: TicketStore;
let ticketId: string;

beforeAll(async () => {
	handle = await createPgliteDatabase();
});

afterAll(async () => {
	await handle.close();
});

beforeEach(async () => {
	await handle.db.execute(
		sql`TRUNCATE helpdesk_outbox, helpdesk_plan_revisions, helpdesk_tickets CASCADE`,
	);
	clock = createFakeClock(START);
	mailbox = createMailbox(handle.db, { clock });
	tickets = createTicketStore(handle.db, { clock });
	ticketId = (await tickets.create({ inquiry: "パスワードを忘れました" })).id;
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error("expected the call to be rejected");
}

async function storedRows() {
	return await handle.db.select().from(helpdeskOutbox);
}

/** A driver error as drizzle wraps it: the SQLSTATE sits on the `cause`. */
function driverFailure(code: string, message: string): Error {
	return new Error("Failed query: insert into helpdesk_outbox ...", {
		cause: Object.assign(new Error(message), { code }),
	});
}

/** A database whose insert fails the way a driver does; nothing else is reachable. */
function failingDatabase(error: Error): RagDatabase {
	return {
		insert: () => ({ values: () => ({ returning: () => Promise.reject(error) }) }),
	} as unknown as RagDatabase;
}

describe("send", () => {
	it("returns the entry and stores one row with the approval id and the clock's time", async () => {
		const entry = await mailbox.send({
			ticketId,
			body: "再設定のリンクを送りました。",
			approvalId: "ap-1",
		});

		expect(entry.id).toMatch(UUID);
		expect(entry).toEqual({
			id: entry.id,
			ticketId,
			body: "再設定のリンクを送りました。",
			approvalId: "ap-1",
			sentAt: new Date(START),
		});
		expect(await storedRows()).toEqual([
			{
				id: entry.id,
				ticketId,
				body: "再設定のリンクを送りました。",
				approvalId: "ap-1",
				sentAt: new Date(START),
			},
		]);
	});

	it("takes sentAt from the clock at each send and gives each entry its own id", async () => {
		const first = await mailbox.send({ ticketId, body: "一通目", approvalId: "ap-1" });
		clock.advanceBy(5_000);
		const second = await mailbox.send({ ticketId, body: "二通目", approvalId: "ap-2" });

		expect(first.sentAt).toEqual(new Date(START));
		expect(second.sentAt).toEqual(new Date(START + 5_000));
		expect(second.id).not.toBe(first.id);
	});

	const VERBATIM: readonly (readonly [string, string])[] = [
		["leading and trailing spaces", "  お問い合わせありがとうございます。  "],
		["a tab and a no-break space at the edges", "\t本文 "],
		["CRLF line breaks", "一行目\r\n二行目\r\n"],
		["trailing newlines", "本文\n\n\n"],
		["a leading newline", "\n本文"],
		["emoji and a ZWJ sequence", "完了 🎉 👩‍💻"],
		["a decomposed (NFD) character", "é ガ"],
		["a precomposed (NFC) character next to its decomposed twin", "é é"],
		["a zero-width space and a BOM inside", "a​b﻿c"],
		["SQL-looking text", "'; DROP TABLE helpdesk_outbox; --"],
	];

	it.each(VERBATIM)("stores the approved body unchanged: %s", async (_name, body) => {
		const entry = await mailbox.send({ ticketId, body, approvalId: "ap-1" });

		expect(entry.body).toBe(body);
		const [row] = await storedRows();
		expect(row?.body).toBe(body);
	});

	it("keeps NFC and NFD forms distinct in storage (no normalization)", async () => {
		const composed = await mailbox.send({ ticketId, body: "é", approvalId: "ap-1" });
		const decomposed = await mailbox.send({ ticketId, body: "é", approvalId: "ap-2" });

		expect(composed.body).not.toBe(decomposed.body);
		const bodies = (await mailbox.list(ticketId)).map((entry) => entry.body);
		expect(bodies).toContain("é");
		expect(bodies).toContain("é");
	});

	it("stores a very large body in full", async () => {
		const body = `${"あ".repeat(200_000)} end `;

		const entry = await mailbox.send({ ticketId, body, approvalId: "ap-1" });

		expect(entry.body).toBe(body);
		const [row] = await storedRows();
		expect(row?.body).toBe(body);
	});

	it("records the same approval id twice when asked twice: single use is the ledger's job", async () => {
		await mailbox.send({ ticketId, body: "同じ承認", approvalId: "ap-same" });
		await mailbox.send({ ticketId, body: "同じ承認", approvalId: "ap-same" });

		expect(await storedRows()).toHaveLength(2);
	});

	it("keeps an approval id with surrounding spaces as given", async () => {
		const entry = await mailbox.send({ ticketId, body: "本文", approvalId: " ap 1 " });

		expect(entry.approvalId).toBe(" ap 1 ");
	});
});

describe("send to a ticket that does not exist", () => {
	it("is a typed not-found error and stores nothing", async () => {
		const error = await rejection(
			mailbox.send({ ticketId: "T-9999", body: "届かない本文", approvalId: "ap-1" }),
		);

		expect(error).toBeInstanceOf(TicketNotFoundError);
		expect(error).toBeInstanceOf(PlatformError);
		expect(error).toMatchObject({ code: "invalid-request", details: { ticketId: "T-9999" } });
		expect((error as Error).message).not.toContain("届かない本文");
		expect((error as Error).cause).toBeUndefined();
		expect(await storedRows()).toEqual([]);
	});

	it("does not leak the driver's message, which names the constraint and the values", async () => {
		const error = (await rejection(
			mailbox.send({ ticketId: "T-9999", body: "秘密の本文", approvalId: "ap-secret" }),
		)) as Error;

		expect(error.message).not.toMatch(/helpdesk_outbox|violates|foreign key|ap-secret|秘密/i);
	});

	it("is decided by the foreign-key violation itself, with no separate read that can race", async () => {
		const database = failingDatabase(driverFailure("23503", "violates foreign key constraint"));

		const error = await rejection(
			createMailbox(database, { clock }).send({
				ticketId: "T-0001",
				body: "本文",
				approvalId: "a",
			}),
		);

		expect(error).toBeInstanceOf(TicketNotFoundError);
	});

	it("recognises the violation when the SQLSTATE is nested deeper in the cause chain", async () => {
		const nested = new Error("outer", { cause: driverFailure("23503", "inner") });

		const error = await rejection(
			createMailbox(failingDatabase(nested), { clock }).send({
				ticketId: "T-0001",
				body: "本文",
				approvalId: "a",
			}),
		);

		expect(error).toBeInstanceOf(TicketNotFoundError);
	});

	it("is not found after the ticket was deleted, and a reply goes with its ticket", async () => {
		await mailbox.send({ ticketId, body: "本文", approvalId: "ap-1" });
		await tickets.reset();

		expect(await storedRows()).toEqual([]);
		const error = await rejection(mailbox.send({ ticketId, body: "本文", approvalId: "ap-2" }));
		expect(error).toBeInstanceOf(TicketNotFoundError);
	});
});

describe("send refuses bad input before the database", () => {
	const EMPTY_INPUTS: readonly (readonly [
		string,
		{ ticketId?: string; body?: string; approvalId?: string },
	])[] = [
		["an empty body", { body: "" }],
		["a whitespace-only body", { body: " \t\r\n　" }],
		["an empty approval id", { approvalId: "" }],
		["a whitespace-only approval id", { approvalId: "  " }],
		["an empty ticket id", { ticketId: "" }],
		["a whitespace-only ticket id", { ticketId: " " }],
	];

	it.each(EMPTY_INPUTS)("%s is invalid-request and stores nothing", async (_name, override) => {
		const error = await rejection(
			mailbox.send({ ticketId, body: "本文", approvalId: "ap-1", ...override }),
		);

		expect(error).toBeInstanceOf(PlatformError);
		expect(error).toMatchObject({ code: "invalid-request" });
		expect(error).not.toBeInstanceOf(TicketNotFoundError);
		expect(await storedRows()).toEqual([]);
	});

	const UNSTORABLE: readonly (readonly [string, string])[] = [
		["a NUL character", "前\u0000後"],
		["a lone high surrogate", "前\uD83D後"],
		["a lone low surrogate", "前\uDE00後"],
	];

	for (const field of ["body", "approvalId", "ticketId"] as const) {
		it.each(UNSTORABLE)(
			`${field} with %s is invalid-request and never reaches the database`,
			async (_name, text) => {
				const database = failingDatabase(driverFailure("XX000", "must not be reached"));
				const input = { ticketId, body: "本文", approvalId: "ap-1", [field]: text };

				const error = await rejection(createMailbox(database, { clock }).send(input));

				expect(error).toMatchObject({ code: "invalid-request" });
				expect((error as Error).message).not.toContain(text);
				expect(await storedRows()).toEqual([]);
			},
		);
	}

	it("accepts a well-formed surrogate pair", async () => {
		const entry = await mailbox.send({ ticketId, body: "😀", approvalId: "ap-1" });

		expect(entry.body).toBe("😀");
	});
});

describe("send when the database fails", () => {
	it("is source-unavailable with a fixed message: no body, no approval id, no cause", async () => {
		const secret = "token=<fake-token-1234>";
		const error = (await rejection(
			createMailbox(failingDatabase(driverFailure("08006", `connection lost near ${secret}`)), {
				clock,
			}).send({ ticketId, body: `本文 ${secret}`, approvalId: "ap-secret" }),
		)) as PlatformError;

		expect(error).toBeInstanceOf(PlatformError);
		expect(error).not.toBeInstanceOf(TicketNotFoundError);
		expect(error.code).toBe("source-unavailable");
		expect(error.message).not.toMatch(/fake-token|ap-secret|connection lost|insert into/);
		expect(error.cause).toBeUndefined();
		expect(JSON.stringify(error.details)).not.toMatch(/fake-token|ap-secret/);
	});

	it("treats a different integrity error (a unique-key conflict) as a failure, not a missing ticket", async () => {
		const error = await rejection(
			createMailbox(failingDatabase(driverFailure("23505", "duplicate key")), { clock }).send({
				ticketId,
				body: "本文",
				approvalId: "ap-1",
			}),
		);

		expect(error).toMatchObject({ code: "source-unavailable" });
		expect(error).not.toBeInstanceOf(TicketNotFoundError);
	});

	it("is source-unavailable when the insert returns no row", async () => {
		const database = {
			insert: () => ({ values: () => ({ returning: () => Promise.resolve([]) }) }),
		} as unknown as RagDatabase;

		const error = await rejection(
			createMailbox(database, { clock }).send({ ticketId, body: "本文", approvalId: "ap-1" }),
		);

		expect(error).toMatchObject({ code: "source-unavailable" });
	});
});

describe("list", () => {
	async function insertRow(id: string, forTicket: string, sentAtMs: number, body = id) {
		await handle.db
			.insert(helpdeskOutbox)
			.values({ id, ticketId: forTicket, body, approvalId: "ap", sentAt: new Date(sentAtMs) });
	}

	it("returns the sending records in sent_at order, not in insertion order", async () => {
		await insertRow("00000000-0000-4000-8000-000000000003", ticketId, START + 3_000, "三");
		await insertRow("00000000-0000-4000-8000-000000000001", ticketId, START + 1_000, "一");
		await insertRow("00000000-0000-4000-8000-000000000002", ticketId, START + 2_000, "二");

		const bodies = (await mailbox.list(ticketId)).map((entry) => entry.body);

		expect(bodies).toEqual(["一", "二", "三"]);
	});

	it("returns the oldest send first for entries sent through the mailbox", async () => {
		await mailbox.send({ ticketId, body: "一", approvalId: "ap-1" });
		clock.advanceBy(1);
		await mailbox.send({ ticketId, body: "二", approvalId: "ap-2" });
		clock.advanceBy(1);
		await mailbox.send({ ticketId, body: "三", approvalId: "ap-3" });

		expect((await mailbox.list(ticketId)).map((entry) => entry.body)).toEqual(["一", "二", "三"]);
	});

	it("breaks a tie on sent_at by id, so the order is the same on every call", async () => {
		await insertRow("00000000-0000-4000-8000-00000000000b", ticketId, START, "b");
		await insertRow("00000000-0000-4000-8000-00000000000c", ticketId, START, "c");
		await insertRow("00000000-0000-4000-8000-00000000000a", ticketId, START, "a");

		const first = (await mailbox.list(ticketId)).map((entry) => entry.body);
		const second = (await mailbox.list(ticketId)).map((entry) => entry.body);

		expect(first).toEqual(["a", "b", "c"]);
		expect(second).toEqual(first);
	});

	it("gives the same order for sends that share a timestamp, though that order is by id rather than the sending order", async () => {
		const sent = [];
		for (const body of ["一", "二", "三", "四"]) {
			sent.push(await mailbox.send({ ticketId, body, approvalId: `ap-${body}` }));
		}

		const listed = (await mailbox.list(ticketId)).map((entry) => entry.id);

		expect(listed).toEqual(sent.map((entry) => entry.id).sort());
	});

	it("filters by ticket, and lists every ticket's records when no ticket is given", async () => {
		const other = (await tickets.create({ inquiry: "別の問い合わせ" })).id;
		await mailbox.send({ ticketId, body: "A1", approvalId: "ap-1" });
		clock.advanceBy(10);
		await mailbox.send({ ticketId: other, body: "B1", approvalId: "ap-2" });
		clock.advanceBy(10);
		await mailbox.send({ ticketId, body: "A2", approvalId: "ap-3" });

		expect((await mailbox.list(ticketId)).map((entry) => entry.body)).toEqual(["A1", "A2"]);
		expect((await mailbox.list(other)).map((entry) => entry.body)).toEqual(["B1"]);
		expect((await mailbox.list()).map((entry) => entry.body)).toEqual(["A1", "B1", "A2"]);
	});

	it("returns entries with every field, bodies unchanged", async () => {
		const sent = await mailbox.send({ ticketId, body: " 本文\r\n", approvalId: "ap-1" });

		expect(await mailbox.list(ticketId)).toEqual([sent]);
	});

	it("returns an empty list for a ticket with no replies, an unknown ticket, and an empty mailbox", async () => {
		expect(await mailbox.list(ticketId)).toEqual([]);
		expect(await mailbox.list("T-9999")).toEqual([]);
		expect(await mailbox.list()).toEqual([]);
	});

	it("refuses an empty or unstorable ticket id", async () => {
		for (const bad of ["", "  ", "T\u00000001", "T\uD83D"]) {
			expect(await rejection(mailbox.list(bad))).toMatchObject({ code: "invalid-request" });
		}
	});

	it("turns a database failure into a fixed source-unavailable error", async () => {
		const database = {
			select: () => ({
				from: () => ({
					where: () => ({
						orderBy: () => Promise.reject(driverFailure("08006", `lost near ${ticketId}`)),
					}),
				}),
			}),
		} as unknown as RagDatabase;

		const error = await rejection(createMailbox(database, { clock }).list(ticketId));

		expect(error).toMatchObject({ code: "source-unavailable" });
		expect((error as Error).message).not.toContain(ticketId);
		expect((error as Error).cause).toBeUndefined();
	});
});

describe("nothing leaves the process", () => {
	it("makes no network call when sending or listing", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		try {
			await mailbox.send({ ticketId, body: "外へは送らない", approvalId: "ap-1" });
			await mailbox.list(ticketId);

			expect(fetchSpy).not.toHaveBeenCalled();
		} finally {
			fetchSpy.mockRestore();
		}
	});

	it("imports no network, process or file-system module", () => {
		const source = readFileSync(new URL("./mailbox.ts", import.meta.url), "utf8");
		const imported = [...source.matchAll(/^import[^;]*?from "([^"]+)";/gms)].map(
			(match) => match[1],
		);

		expect(imported.length).toBeGreaterThan(0);
		for (const specifier of imported) {
			expect(specifier).toMatch(/^(\.\.?\/|drizzle-orm$|node:crypto$)/);
		}
		expect(source).not.toMatch(
			/\bfetch\s*\(|XMLHttpRequest|WebSocket|node:(net|http|https|dns|tls|dgram|child_process|fs)/,
		);
	});
});
