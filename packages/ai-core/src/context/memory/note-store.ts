import { and, eq } from "drizzle-orm";
import { PlatformError } from "../../errors";
import { type Clock, systemClock } from "../../ports/clock";
import type { RagDatabase } from "../../rag/db";
import { agentNotes } from "../../rag/db/schema";

/** Same limits as the CHECK constraints on `agent_notes`; both count code points. */
export const NOTE_KEY_MAX_LENGTH = 100;
export const NOTE_CONTENT_MAX_LENGTH = 4000;

export interface Note {
	readonly scope: string;
	readonly key: string;
	readonly content: string;
	readonly updatedAt: Date;
}

export interface WriteNoteParams {
	readonly scope: string;
	readonly key: string;
	readonly content: string;
}

export interface ReadNotesParams {
	readonly scope: string;
	/** Absent: every note of the scope. A key nobody wrote gives an empty list, not an error. */
	readonly key?: string;
}

export interface NoteStore {
	/** One atomic upsert: the same (`scope`, `key`) is overwritten and `updatedAt` moves on. */
	write(params: WriteNoteParams): Promise<Note>;
	/** Notes of exactly this scope, ordered by key in code point order. */
	read(params: ReadNotesParams): Promise<readonly Note[]>;
}

export interface NoteStoreOptions {
	/** Source of `updatedAt`; SQL never calls `now()`. */
	readonly clock?: Clock;
}

const invalid = (message: string, details: Record<string, unknown>) =>
	new PlatformError("invalid-request", message, details);

/** Code points in `text`, like Postgres `char_length`; stops counting past `limit`. */
function exceedsCodePoints(text: string, limit: number): boolean {
	// A string with at most `limit` UTF-16 units cannot exceed `limit` code points.
	if (text.length <= limit) return false;
	let count = 0;
	for (const _ of text) {
		count += 1;
		if (count > limit) return true;
	}
	return false;
}

/** Code point order, which a plain `<` on strings is not (it compares UTF-16 units). */
function compareCodePoints(left: string, right: string): number {
	const a = left[Symbol.iterator]();
	const b = right[Symbol.iterator]();
	for (;;) {
		const x = a.next();
		const y = b.next();
		if (x.done === true || y.done === true)
			return Number(x.done !== true) - Number(y.done !== true);
		const difference = (x.value.codePointAt(0) ?? 0) - (y.value.codePointAt(0) ?? 0);
		if (difference !== 0) return difference;
	}
}

/**
 * Text Postgres cannot store: NUL, and lone surrogates (which cannot be encoded as UTF-8). Messages
 * name the field and the limit only; the text itself never goes into an error.
 */
function checkText(field: string, text: string): void {
	if (text.includes("\u0000")) throw invalid(`${field} に NUL 文字は使えません。`, { field });
	if (!text.isWellFormed()) {
		throw invalid(`${field} に不正なサロゲート文字が含まれています。`, { field });
	}
}

function checkScope(scope: string): void {
	if (scope === "") throw invalid("scope が空です。", { field: "scope" });
	checkText("scope", scope);
}

function checkKey(key: string): void {
	if (key === "") throw invalid("key が空です。", { field: "key" });
	if (exceedsCodePoints(key, NOTE_KEY_MAX_LENGTH)) {
		throw invalid(`key は ${NOTE_KEY_MAX_LENGTH} 文字以内にしてください。`, {
			field: "key",
			maxLength: NOTE_KEY_MAX_LENGTH,
		});
	}
	checkText("key", key);
}

function checkContent(content: string): void {
	if (exceedsCodePoints(content, NOTE_CONTENT_MAX_LENGTH)) {
		throw invalid(`content は ${NOTE_CONTENT_MAX_LENGTH} 文字以内にしてください。`, {
			field: "content",
			maxLength: NOTE_CONTENT_MAX_LENGTH,
		});
	}
	checkText("content", content);
}

/**
 * Runs a statement and replaces any driver failure. The driver's message holds the statement and its
 * parameters, which include the note text, so neither the message nor a `cause` is passed on.
 */
async function guarded<T>(statement: () => Promise<T>): Promise<T> {
	try {
		return await statement();
	} catch {
		throw new PlatformError("source-unavailable", "ノートを保存または読み出せませんでした。");
	}
}

/**
 * Agent notes, the external state store. Inputs are checked here, before any statement is sent, with
 * the same limits the table enforces. A write is a single `INSERT ... ON CONFLICT DO UPDATE`, so
 * concurrent writes to one key never fail with a key conflict.
 */
export function createNoteStore(db: RagDatabase, options: NoteStoreOptions = {}): NoteStore {
	const clock = options.clock ?? systemClock;

	return {
		async write({ scope, key, content }) {
			checkScope(scope);
			checkKey(key);
			checkContent(content);
			const updatedAt = new Date(clock.now());
			const [row] = await guarded(() =>
				db
					.insert(agentNotes)
					.values({ scope, key, content, updatedAt })
					.onConflictDoUpdate({
						target: [agentNotes.scope, agentNotes.key],
						set: { content, updatedAt },
					})
					.returning(),
			);
			if (!row) throw new PlatformError("source-unavailable", "ノートを保存できませんでした。");
			return row;
		},

		async read({ scope, key }) {
			checkScope(scope);
			if (key !== undefined) checkKey(key);
			const rows = await guarded(() =>
				db
					.select()
					.from(agentNotes)
					.where(
						key === undefined
							? eq(agentNotes.scope, scope)
							: and(eq(agentNotes.scope, scope), eq(agentNotes.key, key)),
					),
			);
			// Sorted here, not by ORDER BY: a database's collation decides that order, and the
			// result must not depend on the locale of the server.
			return rows.sort((left, right) => compareCodePoints(left.key, right.key));
		},
	};
}
