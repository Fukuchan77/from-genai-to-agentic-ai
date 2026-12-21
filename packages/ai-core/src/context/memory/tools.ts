import { z } from "zod";
import { defineAciTool } from "../../aci/define-tool";
import type { AciTool } from "../../aci/types";
import { ConfigError } from "../../config/load";
import type { ResolvedEmbeddingModel } from "../../models";
import { embedQuery } from "../../rag/embedding";
import { NOTE_CONTENT_MAX_LENGTH, NOTE_KEY_MAX_LENGTH, type NoteStore } from "./note-store";
import {
	MEMORY_BODY_MAX_LENGTH,
	MEMORY_RECALL_MAX_LIMIT,
	type SemanticMemoryStore,
} from "./semantic-store";

/**
 * The agent's memory tools. The scope is an argument of the factory and never an input field: an
 * agent can read and write only the namespace it was created for, whatever a prompt tells it.
 * `writeNote` and `remember` change stored state, so they are `write` tools and `buildToolSet`
 * accepts them only with an approval gate; the stores re-check every limit before a statement runs.
 */

const NOTE_TOOL_DESCRIPTION = {
	write: [
		"キーを付けてノートを保存する。同じキーのノートは上書きされ、会話の要約（Compaction）の後も残る。",
		"使うとき: 後のステップで必要になる決定事項・進捗・重要な値を、会話から離して残したいとき。",
		"使わないとき: 一時的な考えの整理（think を使う）、過去の知識の想起に使う長文の事実の保存（remember を使う）。",
		'例: key="decision", content="料金プランは月額制で進める"',
	],
	read: [
		"保存したノートを読む。キーを省くと、保存したノートをすべて返す。",
		"使うとき: 会話が長くなった後や新しい作業を始めるときに、残しておいた決定事項や進捗を確かめたいとき。",
		"使わないとき: 意味の近さで過去の知識を探したいとき（recall を使う）、ノートを保存したいとき（writeNote を使う）。",
		'例: key="decision"（キーを省くと全件）',
	],
} as const;

const SEMANTIC_TOOL_DESCRIPTION = {
	remember: [
		"後の会話でも思い出せるように、事実や学んだことを長期の記憶に 1 件保存する。",
		"使うとき: ユーザーの好み、確認済みの事実、今後も役立つ知識を、別の会話でも使えるように残したいとき。",
		"使わないとき: 今の作業の進捗や決定事項の保存（writeNote を使う）、一時的な考えの整理（think を使う）。",
		'例: text="ユーザーは回答を箇条書きで受け取りたい"',
	],
	recall: [
		"長期の記憶から、問い合わせに意味の近いものを近い順に取り出す。",
		"使うとき: 過去に保存した事実や好みが今の質問に関係しそうなとき。",
		"使わないとき: キーで決まっているノートを読みたいとき（readNotes を使う）、外部の最新情報が必要なとき。",
		'例: query="ユーザーの回答形式の好み", limit=3',
	],
} as const;

/** Code points in `text`, like Postgres `char_length`; counting stops past `limit`. */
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
 * Text the tables can store: at most `limit` code points (not UTF-16 units), no NUL and no lone
 * surrogate. Checked here as well so an oversized text is refused before it is sent to an
 * embedding model.
 */
function storableText(limit: number, minimum: 0 | 1) {
	return z
		.string()
		.refine(
			(text) =>
				text.length >= minimum &&
				!exceedsCodePoints(text, limit) &&
				!text.includes("\u0000") &&
				text.isWellFormed(),
			{
				message: `${minimum === 1 ? "1" : "0"} 〜 ${limit} 文字で、NUL と不正なサロゲート文字を含まない文字列にしてください。`,
			},
		);
}

function assertScope(scope: string): void {
	if (scope === "") throw new ConfigError("メモリのツールの scope が空です。");
}

const noteKey = () =>
	storableText(NOTE_KEY_MAX_LENGTH, 1).describe(
		`ノートのキー（1〜${NOTE_KEY_MAX_LENGTH} 文字）。同じキーのノートは上書きされる`,
	);

export interface NoteToolsOptions {
	/** The namespace the agent reads and writes; fixed here, never an input of a tool. */
	readonly scope: string;
	readonly store: NoteStore;
}

export interface NoteTools {
	readonly writeNote: AciTool<{ key: string; content: string }, { key: string; updatedAt: string }>;
	readonly readNotes: AciTool<
		{ key?: string | undefined },
		{ key: string; content: string; updatedAt: string }[]
	>;
}

/** `writeNote` (`write`) and `readNotes` (`read-only`) over one scope of the note store. */
export function createNoteTools({ scope, store }: NoteToolsOptions): NoteTools {
	assertScope(scope);

	const writeNote = defineAciTool({
		name: "writeNote",
		description: NOTE_TOOL_DESCRIPTION.write.join("\n"),
		inputSchema: z.strictObject({
			key: noteKey(),
			content: storableText(NOTE_CONTENT_MAX_LENGTH, 0).describe(
				`ノートの本文（最大 ${NOTE_CONTENT_MAX_LENGTH} 文字）`,
			),
		}),
		risk: "write",
		execute: async ({ key, content }) => {
			const note = await store.write({ scope, key, content });
			return { key: note.key, updatedAt: note.updatedAt.toISOString() };
		},
	});

	const readNotes = defineAciTool({
		name: "readNotes",
		description: NOTE_TOOL_DESCRIPTION.read.join("\n"),
		inputSchema: z.strictObject({
			key: noteKey().optional().describe("読むノートのキー。省くと保存したノートをすべて返す"),
		}),
		risk: "read-only",
		execute: async ({ key }) => {
			const notes = await store.read({ scope, ...(key === undefined ? {} : { key }) });
			return notes.map((note) => ({
				key: note.key,
				content: note.content,
				updatedAt: note.updatedAt.toISOString(),
			}));
		},
	});

	return { writeNote, readNotes };
}

export interface SemanticMemoryToolsOptions {
	/** The namespace the agent reads and writes; fixed here, never an input of a tool. */
	readonly scope: string;
	readonly store: SemanticMemoryStore;
	/** Embeds both the saved text and the query, so they live in one vector space. */
	readonly embedding: ResolvedEmbeddingModel;
}

export interface SemanticMemoryTools {
	readonly remember: AciTool<{ text: string }, { id: string }>;
	readonly recall: AciTool<
		{ query: string; limit: number },
		{ text: string; similarity: number; savedAt: string }[]
	>;
}

/** Similarity as the model sees it: three decimals are enough to tell a close memory from a far one. */
function roundSimilarity(value: number): number {
	return Math.round(value * 1000) / 1000;
}

/** `remember` (`write`) and `recall` (`read-only`) over one scope of the semantic memory store. */
export function createSemanticMemoryTools({
	scope,
	store,
	embedding,
}: SemanticMemoryToolsOptions): SemanticMemoryTools {
	assertScope(scope);

	const remember = defineAciTool({
		name: "remember",
		description: SEMANTIC_TOOL_DESCRIPTION.remember.join("\n"),
		inputSchema: z.strictObject({
			text: storableText(MEMORY_BODY_MAX_LENGTH, 1).describe(
				`保存する事実（1〜${MEMORY_BODY_MAX_LENGTH} 文字）。1 件に 1 つの事実を書く`,
			),
		}),
		risk: "write",
		execute: async ({ text }, { abortSignal }) => {
			const vector = await embedQuery({
				resolved: embedding,
				value: text,
				signal: abortSignal,
			});
			const memory = await store.remember({ scope, body: text, embedding: vector });
			return { id: memory.id };
		},
	});

	const recall = defineAciTool({
		name: "recall",
		description: SEMANTIC_TOOL_DESCRIPTION.recall.join("\n"),
		inputSchema: z.strictObject({
			query: storableText(MEMORY_BODY_MAX_LENGTH, 1).describe(
				`思い出したい内容を表す文（1〜${MEMORY_BODY_MAX_LENGTH} 文字）`,
			),
			limit: z
				.number()
				.int()
				.min(1)
				.max(MEMORY_RECALL_MAX_LIMIT)
				.describe(`取り出す件数（1〜${MEMORY_RECALL_MAX_LIMIT}）`),
		}),
		risk: "read-only",
		execute: async ({ query, limit }, { abortSignal }) => {
			const vector = await embedQuery({
				resolved: embedding,
				value: query,
				signal: abortSignal,
			});
			const memories = await store.recall({ scope, embedding: vector, limit });
			return memories.map((memory) => ({
				text: memory.body,
				similarity: roundSimilarity(memory.similarity),
				savedAt: memory.createdAt.toISOString(),
			}));
		},
	});

	return { remember, recall };
}
