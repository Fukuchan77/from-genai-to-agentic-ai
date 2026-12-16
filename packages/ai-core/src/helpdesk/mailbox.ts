import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { PlatformError } from "../errors";
import { type Clock, systemClock } from "../ports/clock";
import type { RagDatabase } from "../rag/db";
import { helpdeskOutbox } from "../rag/db/schema";

/** One approved reply that the pseudo mailbox took in. Nothing was sent outside. */
export interface MailboxEntry {
	readonly id: string;
	readonly ticketId: string;
	/** Exactly the text that was approved; never trimmed, normalized or otherwise changed. */
	readonly body: string;
	/** The approval request that allowed this reply, to match it with the audit log. */
	readonly approvalId: string;
	readonly sentAt: Date;
}

export interface SendParams {
	readonly ticketId: string;
	readonly body: string;
	readonly approvalId: string;
}

export interface Mailbox {
	/**
	 * Records the reply. A body that cannot be stored unchanged is refused, never altered. Whether
	 * the approval may be used (once only) is the approval ledger's decision, not checked here.
	 */
	send(params: SendParams): Promise<MailboxEntry>;
	/**
	 * Oldest first by `sentAt`; entries with the same `sentAt` come out by id, which is stable but
	 * not the sending order (the table has no sequence column). An unknown ticket gives an empty list.
	 */
	list(ticketId?: string): Promise<readonly MailboxEntry[]>;
}

export interface MailboxOptions {
	/** Source of `sentAt`; SQL never calls `now()`. */
	readonly clock?: Clock;
}

/** The ticket does not exist; the caller can tell this apart from a database failure. */
export class TicketNotFoundError extends PlatformError {
	constructor(ticketId: string) {
		super("invalid-request", "返信先のチケットが見つかりません。", { ticketId });
	}
}

const FOREIGN_KEY_VIOLATION = "23503";

const invalid = (message: string, field: string) =>
	new PlatformError("invalid-request", message, { field });

const unavailable = () =>
	new PlatformError("source-unavailable", "疑似メールボックスを読み書きできませんでした。");

/**
 * Text Postgres cannot store: NUL, and lone surrogates (which cannot be encoded as UTF-8). Messages
 * name the field only; the text itself never goes into an error.
 */
function checkText(field: string, text: string): void {
	if (text.trim() === "") throw invalid(`${field} が空です。`, field);
	if (text.includes("\u0000")) throw invalid(`${field} に NUL 文字は使えません。`, field);
	if (!text.isWellFormed()) {
		throw invalid(`${field} に不正なサロゲート文字が含まれています。`, field);
	}
}

/** A foreign-key violation from either driver; Drizzle wraps the driver error as `cause`. */
function isForeignKeyViolation(error: unknown): boolean {
	let current: unknown = error;
	for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth += 1) {
		if ((current as { code?: unknown }).code === FOREIGN_KEY_VIOLATION) return true;
		current = (current as { cause?: unknown }).cause;
	}
	return false;
}

function toEntry(row: typeof helpdeskOutbox.$inferSelect): MailboxEntry {
	return {
		id: row.id,
		ticketId: row.ticketId,
		body: row.body,
		approvalId: row.approvalId,
		sentAt: row.sentAt,
	};
}

/**
 * The pseudo mailbox for approved help-desk replies, backed by `helpdesk_outbox`. It imports no
 * network API, so a send is a row and never a message. Inputs are checked before any statement is
 * sent. A missing ticket is decided by the foreign-key violation of the insert itself, not by a
 * read beforehand that another writer could invalidate. Any other database failure is reported with
 * a fixed message: the driver's message holds the statement and its parameters, which include the
 * reply text, so neither it nor a `cause` is passed on.
 */
export function createMailbox(db: RagDatabase, options: MailboxOptions = {}): Mailbox {
	const clock = options.clock ?? systemClock;

	return {
		async send({ ticketId, body, approvalId }) {
			checkText("ticketId", ticketId);
			checkText("body", body);
			checkText("approvalId", approvalId);
			let row: typeof helpdeskOutbox.$inferSelect | undefined;
			try {
				[row] = await db
					.insert(helpdeskOutbox)
					.values({
						id: randomUUID(),
						ticketId,
						body,
						approvalId,
						sentAt: new Date(clock.now()),
					})
					.returning();
			} catch (error) {
				if (isForeignKeyViolation(error)) throw new TicketNotFoundError(ticketId);
				throw unavailable();
			}
			if (!row) throw unavailable();
			return toEntry(row);
		},

		async list(ticketId) {
			if (ticketId !== undefined) checkText("ticketId", ticketId);
			try {
				const rows = await db
					.select()
					.from(helpdeskOutbox)
					.where(ticketId === undefined ? undefined : eq(helpdeskOutbox.ticketId, ticketId))
					.orderBy(asc(helpdeskOutbox.sentAt), asc(helpdeskOutbox.id));
				return rows.map(toEntry);
			} catch {
				throw unavailable();
			}
		},
	};
}
