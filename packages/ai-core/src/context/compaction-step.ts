import type { PrepareStepFunction, PrepareStepResult, ToolSet } from "ai";
import { ConfigError } from "../config/load";
import type { ModelEntry } from "../models/types";
import { type CompactionOutcome, type CompactionSummarizer, compactMessages } from "./compaction";
import { compactionThreshold } from "./token-budget";

/** How many of the latest exchanges stay verbatim when the caller does not say. */
export const DEFAULT_KEEP_RECENT_EXCHANGES = 4;

export interface CompactionStepOptions {
	/** The model the run uses; its context window sets the threshold. */
	readonly entry: ModelEntry;
	readonly summarizer: CompactionSummarizer;
	/** Share of the context window at which compaction starts (between 0 and 1, default 0.7). */
	readonly ratio?: number | undefined;
	/**
	 * Receives the outcome of every step: `skipped`, `compacted` or `failed`. It only observes: it
	 * gets its own deep copy, so changing a message there changes neither what is sent nor the
	 * history, and an error it throws, or a rejection it returns, is ignored. A history nested too
	 * deeply to copy is reported with an empty message list.
	 */
	readonly onRecord?: ((outcome: CompactionOutcome) => void) | undefined;
	/** Latest exchanges kept verbatim; the latest user message is kept in addition to them. */
	readonly keepRecentExchanges?: number | undefined;
	/**
	 * Cancels the summarizer. The SDK gives `prepareStep` no abort signal, so without this a
	 * summarising call keeps running after the run was aborted.
	 */
	readonly signal?: AbortSignal | undefined;
}

/**
 * A deep copy of message data. `structuredClone` is not used for the whole value because it refuses
 * the URL objects that image and file parts may hold.
 */
function detach(value: unknown, copies = new Map<object, unknown>()): unknown {
	if (typeof value !== "object" || value === null) return value;
	const known = copies.get(value);
	if (known !== undefined) return known;
	if (value instanceof URL) return new URL(value.href);
	// Copies the bytes of the view only, not the rest of a pooled buffer behind it.
	if (value instanceof Uint8Array) return new Uint8Array(value);
	if (value instanceof ArrayBuffer) return value.slice(0);
	if (value instanceof Date) return new Date(value.getTime());
	const copy: object = Array.isArray(value) ? new Array(value.length) : {};
	copies.set(value, copy);
	for (const [key, item] of Object.entries(value)) {
		// Defined rather than assigned, so a key such as `__proto__` stays an ordinary property.
		Object.defineProperty(copy, key, {
			value: detach(item, copies),
			enumerable: true,
			writable: true,
			configurable: true,
		});
	}
	return copy;
}

/** The outcome an observer gets: none of its messages is one the run goes on using. */
function snapshot(outcome: CompactionOutcome): CompactionOutcome {
	try {
		return detach(outcome) as CompactionOutcome;
	} catch {
		// Too deeply nested to copy: the observer still learns what happened.
		return { ...outcome, messages: [] };
	}
}

function report(onRecord: CompactionStepOptions["onRecord"], outcome: CompactionOutcome): void {
	if (onRecord === undefined) return;
	try {
		// An async function is assignable to a `void` callback, so its rejection is caught too.
		void Promise.resolve(onRecord(snapshot(outcome))).catch(() => {});
	} catch {
		// Recording is an observation; it must not end the run or undo the compaction.
	}
}

/**
 * Compaction as a `prepareStep`: before a step whose history is over the threshold, older messages
 * are replaced by a summary, as `compactMessages` decides. A long tool loop answering one question
 * has its own earlier exchanges summarized. The SDK carries a `messages` override forward, so later
 * steps start from the compacted history. In every other case nothing is overridden. Only
 * `messages` is ever returned: the system prompt and the tool choice stay as they were.
 */
export function createCompactionStep<TOOLS extends ToolSet = ToolSet>(
	options: CompactionStepOptions,
): PrepareStepFunction<TOOLS> {
	const { summarizer, onRecord, signal } = options;
	const keepRecentExchanges = options.keepRecentExchanges ?? DEFAULT_KEEP_RECENT_EXCHANGES;
	const thresholdTokens = compactionThreshold(options.entry, options.ratio);
	// Checked here so a bad setting fails where it is made, not at the first step of a run.
	if (!Number.isFinite(thresholdTokens) || thresholdTokens < 0) {
		throw new ConfigError("The model's context window must be a finite number of at least 0.");
	}
	if (!Number.isInteger(keepRecentExchanges) || keepRecentExchanges < 0) {
		throw new ConfigError(
			`keepRecentExchanges must be an integer of at least 0 (got ${String(keepRecentExchanges)}).`,
		);
	}

	return async ({ messages }) => {
		const outcome = await compactMessages({
			messages,
			thresholdTokens,
			keepRecentExchanges,
			summarizer,
			signal,
		});
		report(onRecord, outcome);
		return outcome.status === "compacted" ? { messages: [...outcome.messages] } : undefined;
	};
}

type StepOverrides<TOOLS extends ToolSet> = NonNullable<PrepareStepResult<TOOLS>>;
type ProviderOverrides = NonNullable<StepOverrides<ToolSet>["providerOptions"]>;

function mergeProviderOptions(
	earlier: ProviderOverrides,
	later: ProviderOverrides,
): ProviderOverrides {
	const merged: ProviderOverrides = { ...earlier };
	for (const [provider, settings] of Object.entries(later)) {
		merged[provider] = { ...merged[provider], ...settings };
	}
	return merged;
}

/**
 * Adds one step's overrides to those collected so far. A field a step leaves undefined keeps the
 * earlier value and otherwise the later step wins, except that `activeTools` restrictions add up
 * (only tools every restricting step allows) and `providerOptions` merge per provider.
 */
function mergeOverrides<TOOLS extends ToolSet>(
	earlier: StepOverrides<TOOLS>,
	later: StepOverrides<TOOLS>,
): StepOverrides<TOOLS> {
	// The deprecated `system` is folded into `instructions`: the SDK reads `instructions` first, so
	// keeping both would let an earlier step's value beat a later one's.
	const { system, instructions = system, ...fields } = later;
	const defined = Object.fromEntries(
		Object.entries({ ...fields, instructions }).filter(([, value]) => value !== undefined),
	);
	const merged: StepOverrides<TOOLS> = { ...earlier, ...defined };
	const allowed = later.activeTools;
	if (earlier.activeTools && allowed) {
		merged.activeTools = earlier.activeTools.filter((name) => allowed.includes(name));
	}
	if (earlier.providerOptions && later.providerOptions) {
		merged.providerOptions = mergeProviderOptions(earlier.providerOptions, later.providerOptions);
	}
	return merged;
}

/**
 * Runs several `prepareStep` functions as one, in order. Each sees the messages, instructions,
 * model, contexts and sandbox the earlier ones chose, and each gets its own copy of the message
 * list. The result holds only the fields some step set, or is undefined when none did. A step that
 * throws stops the chain.
 */
export function composePrepareSteps<TOOLS extends ToolSet = ToolSet>(
	...steps: readonly PrepareStepFunction<TOOLS>[]
): PrepareStepFunction<TOOLS> {
	return async (options) => {
		let overrides: StepOverrides<TOOLS> = {};
		for (const step of steps) {
			const result = await step({
				...options,
				messages: [...(overrides.messages ?? options.messages)],
				instructions: overrides.instructions ?? options.instructions,
				model: overrides.model ?? options.model,
				toolsContext: overrides.toolsContext ?? options.toolsContext,
				runtimeContext: overrides.runtimeContext ?? options.runtimeContext,
				...(overrides.experimental_sandbox
					? { experimental_sandbox: overrides.experimental_sandbox }
					: {}),
			});
			if (result) overrides = mergeOverrides<TOOLS>(overrides, result);
		}
		return Object.keys(overrides).length > 0 ? overrides : undefined;
	};
}
