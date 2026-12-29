import type { ToolRisk } from "../aci/types";
import {
	INJECTION_KINDS,
	type InjectionFinding,
	MAX_EXCERPT_CHARACTERS,
} from "../safety/injection-patterns";
import type { AgentRunSummary, RunObserver } from "./guarded-agent";

/** A run summary with the name of the agent that produced it (for the Agent Inspector, 003 C9). */
export interface RunEvent {
	readonly agent: string | undefined;
	readonly summary: AgentRunSummary;
}

/**
 * A `RunObserver` that tags the summary with the agent's name before handing it on. `RunObserver`
 * itself is unchanged: this only wraps a handler, so M1 observers keep working and a missing name
 * leaves `agent` undefined.
 */
export function createNamedObserver(
	agent: string | undefined,
	handler: (event: RunEvent) => void,
): RunObserver {
	if (agent === "") throw new RangeError("agent name must not be empty.");
	return { onRunEnd: (summary) => handler({ agent, summary }) };
}

/** One tool call of a finished step: what was called, with what input, and how risky the tool is. */
export interface StepToolCall {
	readonly name: string;
	readonly input: unknown;
	readonly risk: ToolRisk;
}

/** What a `RunObserver` sees when one step of a run ends. */
export interface StepView {
	readonly toolCalls: readonly StepToolCall[];
	/** The text the model produced in this step. */
	readonly text: string;
}

// `RunObserver` is declared with the agent; the optional step hook is added here so that an
// observer written for the run summary alone keeps compiling and the agent is not edited for it.
declare module "./guarded-agent" {
	interface RunObserver {
		/** Called after each step of a run, in order, before `onRunEnd`. */
		onStepEnd?(step: StepView): void;
	}
}

/** The kinds of external content a run can take in. */
export const EXTERNAL_CONTENT_KINDS = [
	"arxiv-abstract",
	"file-content",
	"mcp-response",
	"web-page",
	"rag-result",
	"tool-result",
	"compaction-summary",
] as const;
export type ExternalContentKind = (typeof EXTERNAL_CONTENT_KINDS)[number];

/** The longest `source` a record may carry: an origin is short, so a longer one is content. */
export const MAX_EXTERNAL_SOURCE_CHARACTERS = 512;

/** Where external content came from. Never the content itself. */
export interface ExternalContentIngestion {
	readonly kind: ExternalContentKind;
	/** A path, an arXiv ID or `server:tool`: enough to find the origin, never the text. */
	readonly source: string;
	/**
	 * What the injection detector found in the content: kinds and short excerpts, never the whole
	 * text. An empty list means it looked at the content and found nothing; a record without the key
	 * was made by a caller that did not look.
	 */
	readonly findings?: readonly InjectionFinding[] | undefined;
	/** The agent that took it in; set by a log's `forAgent` view. */
	readonly agent?: string | undefined;
}

export interface ExternalContentLog {
	record(ingestion: ExternalContentIngestion): void;
	entries(): readonly ExternalContentIngestion[];
	/** A view over the same log that stamps `agent` on every record, so 004 can tell who read what. */
	forAgent(agent: string): ExternalContentLog;
}

/** Copies the findings into frozen records of exactly two fields, or throws on a malformed list. */
function copyFindings(findings: unknown): readonly InjectionFinding[] {
	if (!Array.isArray(findings)) throw new RangeError("findings must be a list.");
	if (findings.length > INJECTION_KINDS.length) {
		throw new RangeError(`findings must have at most ${INJECTION_KINDS.length} entries.`);
	}
	const copy = findings.map((finding: unknown): InjectionFinding => {
		const { kind, excerpt } = (finding ?? {}) as { kind?: unknown; excerpt?: unknown };
		if (!(INJECTION_KINDS as readonly unknown[]).includes(kind)) {
			throw new RangeError(`unknown injection kind: ${String(kind)}`);
		}
		if (typeof excerpt !== "string" || Array.from(excerpt).length > MAX_EXCERPT_CHARACTERS) {
			throw new RangeError(
				`an excerpt must be a string of at most ${MAX_EXCERPT_CHARACTERS} characters.`,
			);
		}
		return Object.freeze({ kind: kind as InjectionFinding["kind"], excerpt });
	});
	return Object.freeze(copy);
}

/**
 * The hook where tools report that external content entered the run. It keeps the kind, the
 * source and the detector's findings, never the content itself; `RunSafety` reads the run's taint
 * from what the tools ingest, not from this log.
 */
export function createExternalContentLog(): ExternalContentLog {
	const log: ExternalContentIngestion[] = [];
	function view(agent: string | undefined): ExternalContentLog {
		return {
			record: ({ kind, source, findings, agent: given }) => {
				if (!(EXTERNAL_CONTENT_KINDS as readonly string[]).includes(kind)) {
					throw new RangeError(`unknown external content kind: ${String(kind)}`);
				}
				if (source === "") throw new RangeError("source must not be empty.");
				if (Array.from(source).length > MAX_EXTERNAL_SOURCE_CHARACTERS) {
					throw new RangeError(
						`source must be at most ${MAX_EXTERNAL_SOURCE_CHARACTERS} characters: it names an origin, not the content.`,
					);
				}
				const checked = findings === undefined ? undefined : copyFindings(findings);
				const by = agent ?? given;
				log.push(
					Object.freeze({
						kind,
						source,
						...(checked === undefined ? {} : { findings: checked }),
						...(by === undefined ? {} : { agent: by }),
					}),
				);
			},
			entries: () => [...log],
			forAgent: (name) => {
				if (name === "") throw new RangeError("agent name must not be empty.");
				return view(name);
			},
		};
	}
	return view(undefined);
}
