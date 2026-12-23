import type { PrepareStepFunction, ToolSet } from "ai";
import type { AnyAciTool } from "../../aci/types";
import { ConfigError } from "../../config/load";
import type { ResolvedEmbeddingModel } from "../../models";
import type { ModelEntry } from "../../models/types";
import type { Clock } from "../../ports/clock";
import type { RagDatabase } from "../../rag/db";
import type { CompactionSummarizer } from "../compaction";
import { type CompactionStepOptions, createCompactionStep } from "../compaction-step";
import { createNoteStore } from "./note-store";
import { createSemanticMemoryStore } from "./semantic-store";
import { createNoteTools, createSemanticMemoryTools } from "./tools";

/**
 * The three memories an agent can be given:
 * - `short-term`: the run's own messages, kept within the context window by compaction.
 * - `semantic`: long-term knowledge, recalled by closeness of meaning.
 * - `state`: keyed notes in an external store, outside the message history.
 */
export const MEMORY_KINDS = ["short-term", "semantic", "state"] as const;

export type MemoryKind = (typeof MEMORY_KINDS)[number];

export interface AgentMemoryConfig {
	/** The namespace of the stored notes and memories. */
	readonly scope: string;
	readonly kinds: readonly MemoryKind[];
	/** For `short-term` only; without it the compaction step uses its defaults. */
	readonly compaction?:
		| { readonly ratio: number; readonly keepRecentExchanges: number }
		| undefined;
}

/** Each kind needs only its own dependencies; `entry` and `clock` are always given. */
export interface AgentMemoryDeps {
	/** Needed by `semantic` and `state`. */
	readonly db?: RagDatabase | undefined;
	/** Needed by `semantic`. */
	readonly embedding?: ResolvedEmbeddingModel | undefined;
	/** Needed by `short-term`. */
	readonly summarizer?: CompactionSummarizer | undefined;
	/** The model the agent runs on; its context window sets the compaction threshold. */
	readonly entry: ModelEntry;
	readonly clock: Clock;
	/** Receives the outcome of every compaction step (`short-term`). */
	readonly onRecord?: CompactionStepOptions["onRecord"];
	/**
	 * Cancels the summarizer (`short-term`). A run's abort does not reach `prepareStep`, so a caller
	 * that wants its cancellation or time limit to stop a summarising call composes them here.
	 */
	readonly signal?: AbortSignal | undefined;
}

export interface AgentMemory {
	/** To be registered through `buildToolSet`; the writing tools need an approval gate. */
	readonly tools: readonly AnyAciTool[];
	/** Present exactly when `short-term` is configured. */
	readonly prepareStep?: PrepareStepFunction<ToolSet>;
	/** The configured kinds, each once, in the order of `MEMORY_KINDS`. */
	readonly kinds: readonly MemoryKind[];
}

function required<T>(value: T | undefined, name: keyof AgentMemoryDeps, kind: MemoryKind): T {
	// A missing dependency is an error, never a memory that is quietly left out.
	if (value === undefined) {
		throw new ConfigError(`メモリの種別 ${kind} には ${name} が必要です。`);
	}
	return value;
}

/** The configured kinds, deduplicated and ordered so the tool list does not depend on the caller. */
function selectKinds(kinds: readonly MemoryKind[]): MemoryKind[] {
	const configured = new Set<string>(kinds);
	const selected = MEMORY_KINDS.filter((kind) => configured.has(kind));
	if (selected.length !== configured.size) {
		throw new ConfigError(`メモリの種別は ${MEMORY_KINDS.join(", ")} のいずれかです。`);
	}
	return selected;
}

/**
 * Assembles an agent's memory from the configured kinds: the compaction step for `short-term`, the
 * note tools for `state` and the remember / recall tools for `semantic`, and nothing for a kind
 * that is not configured. Notes live in the store rather than in the messages, so they survive
 * compaction and are read back with `readNotes`. A missing dependency, an unknown kind or a bad
 * compaction setting is a `ConfigError` here, before any run starts.
 */
export function createAgentMemory(config: AgentMemoryConfig, deps: AgentMemoryDeps): AgentMemory {
	const { scope, compaction } = config;
	const { clock } = deps;
	const kinds = selectKinds(config.kinds);
	const tools: AnyAciTool[] = [];
	let prepareStep: PrepareStepFunction<ToolSet> | undefined;

	for (const kind of kinds) {
		if (kind === "short-term") {
			prepareStep = createCompactionStep({
				entry: deps.entry,
				summarizer: required(deps.summarizer, "summarizer", kind),
				ratio: compaction?.ratio,
				keepRecentExchanges: compaction?.keepRecentExchanges,
				onRecord: deps.onRecord,
				signal: deps.signal,
			});
		} else if (kind === "semantic") {
			const db = required(deps.db, "db", kind);
			const embedding = required(deps.embedding, "embedding", kind);
			const store = createSemanticMemoryStore(db, { clock });
			const { remember, recall } = createSemanticMemoryTools({ scope, store, embedding });
			tools.push(remember, recall);
		} else {
			const store = createNoteStore(required(deps.db, "db", kind), { clock });
			const { writeNote, readNotes } = createNoteTools({ scope, store });
			tools.push(writeNote, readNotes);
		}
	}

	return { tools, kinds, ...(prepareStep ? { prepareStep } : {}) };
}
