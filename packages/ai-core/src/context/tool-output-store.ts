import { randomUUID } from "node:crypto";
import { z } from "zod";
import { defineAciTool } from "../aci/define-tool";
import type { AciTool } from "../aci/types";
import { EXTERNAL_CONTENT_KINDS, type ExternalContentKind } from "../agents/observer";
import { ConfigError } from "../config/load";
import type { RunSafety } from "../safety/external-content";
import type { ToolOutputStore } from "./disclosure";

export const READ_TOOL_OUTPUT_TOOL_NAME = "readToolOutput";

/** Most characters one `readToolOutput` call returns, so a read never overflows the context again. */
export const READ_TOOL_OUTPUT_MAX_LIMIT = 4000;

/** Where the content of a stored output came from, when it came from outside the trust boundary. */
export interface ToolOutputOrigin {
	readonly kind: ExternalContentKind;
	readonly source: string;
}

export interface StoredToolOutput {
	readonly toolName: string;
	readonly text: string;
	/** Present only for an output that was external content when it was stored. */
	readonly origin?: ToolOutputOrigin | undefined;
}

/**
 * A run's `ToolOutputStore` that can also be read back. Handles are unguessable and belong to the
 * store that issued them, so another run's handle finds nothing here.
 */
export interface ReadableToolOutputStore extends ToolOutputStore {
	get(handle: string): StoredToolOutput | undefined;
	/**
	 * A view over the same store whose `put` remembers `origin` with each output, for a tool that
	 * returns external content. `readToolOutput` then delimits fragments under that origin.
	 */
	forOrigin(origin: ToolOutputOrigin): ToolOutputStore;
}

/** Creates the store of one run. It lives in the process, with the run, and is never written out. */
export function createToolOutputStore(): ReadableToolOutputStore {
	const entries = new Map<string, StoredToolOutput>();

	function putWith(
		entry: { toolName: string; text: string },
		origin: ToolOutputOrigin | undefined,
	): string {
		const handle = `out-${randomUUID()}`;
		entries.set(handle, {
			toolName: entry.toolName,
			text: entry.text,
			...(origin === undefined ? {} : { origin }),
		});
		return handle;
	}

	return {
		put: (entry) => putWith(entry, undefined),
		get: (handle) => entries.get(handle),
		forOrigin: (origin) => {
			if (!(EXTERNAL_CONTENT_KINDS as readonly string[]).includes(origin.kind)) {
				throw new RangeError(`unknown external content kind: ${String(origin.kind)}`);
			}
			const kept: ToolOutputOrigin = Object.freeze({ kind: origin.kind, source: origin.source });
			return { put: (entry) => putWith(entry, kept) };
		},
	};
}

const READ_TOOL_OUTPUT_DESCRIPTION = [
	"ツールの出力が大きすぎて抜粋だけが示されたとき、保存された出力の続きを文字数で指定して読む。",
	"使うとき: 抜粋の案内（handle、offset、limit）が示され、抜粋の外にある部分が必要なとき。",
	"使わないとき: 抜粋だけで答えられるとき、案内に handle が無いとき（元のツールをもう一度呼ぶ）。",
	'例: handle="out-1234", offset=0, limit=2000（保存した出力の先頭から 2000 文字）',
].join("\n");

const NOT_FOUND_NOTICE =
	"指定された handle の出力は見つかりません。案内に示された handle をそのまま指定するか、元のツールをもう一度呼んでください。";

const LOW_SURROGATE = /[\uDC00-\uDFFF]/u;
const HIGH_SURROGATE = /[\uD800-\uDBFF]/u;

/** True when `index` falls between the two halves of a surrogate pair. */
function insidePair(text: string, index: number): boolean {
	return (
		index > 0 &&
		index < text.length &&
		HIGH_SURROGATE.test(text.charAt(index - 1)) &&
		LOW_SURROGATE.test(text.charAt(index))
	);
}

export interface ReadToolOutputOptions {
	/**
	 * The run's guard, required. A fragment of an output that was external content passes through
	 * its `ingest`, so the run is tainted and the origin recorded. A tool built without it could
	 * hand external text to the model without tainting the run, so construction refuses.
	 */
	readonly safety: RunSafety;
}

/**
 * The `readToolOutput` tool: reads a fragment of an output that was kept in the run's store.
 * `offset` and `limit` count characters of the stored text. A fragment of external content is
 * delimited under its original kind and source, never under this tool's name.
 */
export function createReadToolOutputTool(
	store: ReadableToolOutputStore,
	options: ReadToolOutputOptions,
): AciTool<{ handle: string; offset: number; limit: number }, string> {
	// The type already demands it; this guards callers that bypass the type system.
	const safety = (options as Partial<ReadToolOutputOptions> | undefined)?.safety;
	if (safety === undefined || safety === null) {
		throw new ConfigError(
			"createReadToolOutputTool needs the run's RunSafety: without it a fragment of external content would not taint the run.",
		);
	}
	return defineAciTool({
		name: READ_TOOL_OUTPUT_TOOL_NAME,
		description: READ_TOOL_OUTPUT_DESCRIPTION,
		inputSchema: z.object({
			handle: z.string().min(1).max(200).describe("抜粋の案内に示された handle"),
			offset: z.number().int().min(0).describe("読み始める文字位置（0 から数える）"),
			limit: z
				.number()
				.int()
				.min(1)
				.max(READ_TOOL_OUTPUT_MAX_LIMIT)
				.describe(`読む文字数（1 以上 ${READ_TOOL_OUTPUT_MAX_LIMIT} 以下）`),
		}),
		risk: "read-only",
		execute: ({ handle, offset, limit }) => {
			const stored = store.get(handle);
			if (stored === undefined) return NOT_FOUND_NOTICE;

			const { text, origin } = stored;
			// Cut points never split a surrogate pair: a start inside one moves past it and an end
			// inside one takes it whole, so reads at consecutive offsets still tile the text.
			const start = insidePair(text, offset) ? offset + 1 : offset;
			if (start >= text.length) {
				return `offset ${offset} は保存した出力（全 ${text.length} 文字）の末尾以降です。`;
			}
			const rawEnd = Math.min(text.length, Math.max(offset + limit, start + 1));
			const end = insidePair(text, rawEnd) ? rawEnd + 1 : rawEnd;
			const fragment = text.slice(start, end);
			const header = `[保存した出力の ${start}-${end} 文字目（終端は含まない）/ 全 ${text.length} 文字]`;
			if (origin === undefined) return `${header}\n${fragment}`;
			return `${header}\n${safety.ingest({ ...origin, text: fragment })}`;
		},
	});
}
