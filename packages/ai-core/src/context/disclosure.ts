import { estimateTokens } from "../summarize/tokens";

/** Largest tool output (in estimated tokens) that goes to the model unchanged. */
export const TOOL_OUTPUT_MAX_TOKENS = 2000;

/** Characters per `readToolOutput` call that the guide suggests. */
const GUIDE_READ_CHARS = 2000;

/**
 * Upper bound on the characters one token can cover, used only to bound how much text is
 * tokenized while fitting a preview. Longer runs just give a shorter (still valid) preview.
 */
const MAX_CHARS_PER_TOKEN = 32;

/** Where a run keeps the whole of an output that did not fit; `readToolOutput` reads it back. */
export interface ToolOutputStore {
	/** Keeps `text` (the output as serialized) and returns the handle that reads it back. */
	put(entry: { toolName: string; text: string }): string;
}

export type DisclosedOutput =
	| { disclosed: false; output: unknown }
	| {
			disclosed: true;
			handle: string;
			preview: string;
			totalTokens: number;
			guide: string;
	  };

export type DiscloseToolOutputParams = {
	toolName: string;
	output: unknown;
	maxTokens?: number;
	store: ToolOutputStore;
};

/**
 * Passes an output that fits in `maxTokens` through unchanged. A larger one goes whole into the
 * store, and the model gets a preview (never above `maxTokens`) plus a guide to read the rest.
 */
export function discloseToolOutput(params: DiscloseToolOutputParams): DisclosedOutput {
	const { toolName, output, store, maxTokens = TOOL_OUTPUT_MAX_TOKENS } = params;
	const itemTexts = Array.isArray(output) ? output.map(serializeItem) : undefined;
	const text = itemTexts ? `[${itemTexts.join(",")}]` : serializeValue(output);
	const totalTokens = estimateTokens(text);
	if (totalTokens <= maxTokens) {
		return { disclosed: false, output };
	}

	const handle = store.put({ toolName, text });
	const preview = itemTexts
		? previewItems(itemTexts, totalTokens, maxTokens)
		: previewText(text, totalTokens, maxTokens);
	return { disclosed: true, handle, preview, totalTokens, guide: buildGuide(handle, text.length) };
}

function buildGuide(handle: string, characters: number): string {
	return (
		"The output was too large, so only a preview is shown. Read the rest with " +
		`readToolOutput({ "handle": ${JSON.stringify(handle)}, "offset": 0, "limit": ${GUIDE_READ_CHARS} }); ` +
		`offset and limit count characters of the stored output (${characters} in total).`
	);
}

function previewItems(
	itemTexts: readonly string[],
	totalTokens: number,
	maxTokens: number,
): string {
	const total = itemTexts.length;
	const shown = (n: number) =>
		`[${itemTexts.slice(0, n).join(",")}] (showing ${n} of ${total} items)`;
	// Every item takes at least one token, so no more than `maxTokens` items can fit.
	const best = largestFitting(shown, Math.min(total, maxTokens), maxTokens);
	return best ?? countOnly(`[${total} items, ${totalTokens} tokens]`, maxTokens);
}

function previewText(text: string, totalTokens: number, maxTokens: number): string {
	const head = (n: number) =>
		`${text.slice(0, wholeCodePoints(text, n))} ... [truncated, ${totalTokens} tokens in total]`;
	const best = largestFitting(
		head,
		Math.min(text.length, maxTokens * MAX_CHARS_PER_TOKEN),
		maxTokens,
	);
	return best ?? countOnly(`[${totalTokens} tokens]`, maxTokens);
}

function countOnly(summary: string, maxTokens: number): string {
	return estimateTokens(summary) <= maxTokens ? summary : "";
}

/**
 * Builds the preview for the largest `n` in `0..upper` whose result fits in `maxTokens`, by
 * bisection. Only a result that was measured to fit is returned, so a size that is not strictly
 * monotone in `n` can make the preview shorter but never too long.
 */
function largestFitting(
	build: (n: number) => string,
	upper: number,
	maxTokens: number,
): string | undefined {
	let best = build(0);
	if (estimateTokens(best) > maxTokens) {
		return undefined;
	}
	let low = 0;
	let high = upper + 1;
	while (high - low > 1) {
		const mid = Math.floor((low + high) / 2);
		const candidate = build(mid);
		if (estimateTokens(candidate) <= maxTokens) {
			low = mid;
			best = candidate;
		} else {
			high = mid;
		}
	}
	return best;
}

/** Moves a cut point back so it does not fall between the two halves of a surrogate pair. */
function wholeCodePoints(text: string, end: number): number {
	if (end > 0 && end < text.length) {
		const before = text.charCodeAt(end - 1);
		const after = text.charCodeAt(end);
		if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) {
			return end - 1;
		}
	}
	return end;
}

function serializeValue(value: unknown): string {
	if (typeof value === "string") {
		return value;
	}
	try {
		return JSON.stringify(value, createSafeReplacer()) ?? String(value);
	} catch {
		return "[unserializable output]";
	}
}

/** An array item as JSON writes it: values with no JSON form become `null`. */
function serializeItem(value: unknown): string {
	try {
		return JSON.stringify(value, createSafeReplacer()) ?? "null";
	} catch {
		return '"[unserializable output]"';
	}
}

/** Writes bigint as a string and a reference back to an ancestor as "[Circular]". */
function createSafeReplacer() {
	const ancestors: unknown[] = [];
	return function (this: unknown, _key: string, value: unknown): unknown {
		if (typeof value === "bigint") {
			return value.toString();
		}
		if (typeof value !== "object" || value === null) {
			return value;
		}
		while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
			ancestors.pop();
		}
		if (ancestors.includes(value)) {
			return "[Circular]";
		}
		ancestors.push(value);
		return value;
	};
}
