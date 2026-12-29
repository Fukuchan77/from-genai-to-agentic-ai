import { randomUUID } from "node:crypto";
import { asc, cosineDistance, desc, eq, sql } from "drizzle-orm";
import { PlatformError } from "../../errors";
import { type Clock, systemClock } from "../../ports/clock";
import type { RagDatabase } from "../../rag/db";
import { agentMemories, EMBEDDING_DIMENSIONS } from "../../rag/db/schema";

/** Same limit as the CHECK constraint on `agent_memories`; it counts code points. */
export const MEMORY_BODY_MAX_LENGTH = 2000;
/** A recall returns a handful of memories for a prompt; a larger `limit` is a mistake, not a need. */
export const MEMORY_RECALL_MAX_LIMIT = 100;

export interface Memory {
	readonly id: string;
	readonly scope: string;
	readonly body: string;
	readonly createdAt: Date;
}

export interface RecalledMemory extends Memory {
	/** Cosine similarity to the query, 1 for the same direction down to -1 for the opposite one. */
	readonly similarity: number;
}

export interface RememberParams {
	readonly scope: string;
	readonly body: string;
	readonly embedding: readonly number[];
}

export interface RecallParams {
	readonly scope: string;
	readonly embedding: readonly number[];
	/** An integer from 1 to {@link MEMORY_RECALL_MAX_LIMIT}. */
	readonly limit: number;
}

export interface SemanticMemoryStore {
	remember(params: RememberParams): Promise<Memory>;
	/**
	 * The memories of exactly this scope, the most similar first, at most `limit`. Equal similarity
	 * puts the newer memory first, then the smaller id.
	 */
	recall(params: RecallParams): Promise<readonly RecalledMemory[]>;
}

export interface SemanticMemoryStoreOptions {
	/** Source of `createdAt`; SQL never calls `now()`. */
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

function checkBody(body: string): void {
	if (body === "") throw invalid("body が空です。", { field: "body" });
	if (exceedsCodePoints(body, MEMORY_BODY_MAX_LENGTH)) {
		throw invalid(`body は ${MEMORY_BODY_MAX_LENGTH} 文字以内にしてください。`, {
			field: "body",
			maxLength: MEMORY_BODY_MAX_LENGTH,
		});
	}
	checkText("body", body);
}

function checkLimit(limit: number): void {
	if (!Number.isInteger(limit) || limit < 1 || limit > MEMORY_RECALL_MAX_LIMIT) {
		throw invalid(`limit は 1 以上 ${MEMORY_RECALL_MAX_LIMIT} 以下の整数にしてください。`, {
			field: "limit",
			max: MEMORY_RECALL_MAX_LIMIT,
		});
	}
}

/**
 * The right dimension, only finite float32 values, and a direction: the cosine distance of a zero
 * vector is undefined, and the database would store NaN or fail. The squares are summed in float32
 * like pgvector does, so a vector whose norm underflows or overflows there is refused here too.
 */
function checkEmbedding(embedding: readonly number[]): void {
	if (!Array.isArray(embedding) || embedding.length !== EMBEDDING_DIMENSIONS) {
		throw invalid(`埋め込みは ${EMBEDDING_DIMENSIONS} 次元の配列にしてください。`, {
			field: "embedding",
			expected: EMBEDDING_DIMENSIONS,
		});
	}
	let normSquared = 0;
	for (const value of embedding) {
		const single = typeof value === "number" ? Math.fround(value) : Number.NaN;
		if (!Number.isFinite(single)) {
			throw invalid("埋め込みに有限の数値でない要素があります。", { field: "embedding" });
		}
		normSquared = Math.fround(normSquared + Math.fround(single * single));
	}
	if (!(normSquared > 0) || !Number.isFinite(normSquared)) {
		throw invalid("埋め込みのノルムが 0 または大きすぎ、コサイン類似度を計算できません。", {
			field: "embedding",
		});
	}
}

/**
 * Runs a statement and replaces any driver failure. The driver's message holds the statement and its
 * parameters, which include the memory text, so neither the message nor a `cause` is passed on.
 */
async function guarded<T>(statement: () => Promise<T>): Promise<T> {
	try {
		return await statement();
	} catch {
		throw new PlatformError("source-unavailable", "記憶を保存または想起できませんでした。");
	}
}

/**
 * Long-term semantic memory. Inputs are checked here, before any statement is sent, with the same
 * limits the table enforces.
 *
 * A recall ranks the rows of one scope exactly. The HNSW index returns only about `ef_search` of
 * the nearest rows of every scope and filters the scope afterwards, so when many memories of other
 * scopes are nearer it would return fewer than `limit` rows, or none (pgvector 1.0 scans further by
 * default, but only up to `hnsw.max_scan_tuples`). The ordering expression below does not match the
 * index's operator, so the planner cannot choose that index whatever the table size; it reads the
 * scope's rows (through the scope index) and sorts them.
 */
export function createSemanticMemoryStore(
	db: RagDatabase,
	options: SemanticMemoryStoreOptions = {},
): SemanticMemoryStore {
	const clock = options.clock ?? systemClock;

	return {
		async remember({ scope, body, embedding }) {
			checkScope(scope);
			checkBody(body);
			checkEmbedding(embedding);
			const row = { id: randomUUID(), scope, body, createdAt: new Date(clock.now()) };
			await guarded(() => db.insert(agentMemories).values({ ...row, embedding: [...embedding] }));
			return row;
		},

		async recall({ scope, embedding, limit }) {
			checkScope(scope);
			checkLimit(limit);
			checkEmbedding(embedding);
			const distance = cosineDistance(agentMemories.embedding, [...embedding]);
			const rows = await guarded(() =>
				db
					.select({
						id: agentMemories.id,
						scope: agentMemories.scope,
						body: agentMemories.body,
						createdAt: agentMemories.createdAt,
						similarity: sql<number>`1 - (${distance})`,
					})
					.from(agentMemories)
					.where(eq(agentMemories.scope, scope))
					// `+ 0` keeps the ranking off the HNSW index; see the note above.
					.orderBy(
						asc(sql`(${distance}) + 0`),
						desc(agentMemories.createdAt),
						asc(agentMemories.id),
					)
					.limit(limit),
			);
			return rows.map((row) => ({ ...row, similarity: Number(row.similarity) }));
		},
	};
}
