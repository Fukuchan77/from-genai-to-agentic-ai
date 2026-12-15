import type { ModelMessage, ToolResultPart } from "ai";
import { ConfigError } from "../config/load";
import type { ModelEntry } from "../models/types";
import { estimateTokens } from "../summarize/tokens";

/** Share of the context window at which compaction starts. */
export const DEFAULT_COMPACTION_RATIO = 0.7;

/**
 * Flat estimate for one inline binary payload (an image or a file passed as bytes or base64).
 * Providers bill an image by its dimensions, not by its encoded length, so tokenizing the base64
 * text would overstate a photo by orders of magnitude; one fixed cost keeps the estimate stable.
 */
export const BINARY_PART_TOKENS = 1_024;

const UNSERIALIZABLE_PLACEHOLDER = "[unserializable value]";

/**
 * Estimated input tokens at which compaction starts: `floor(contextWindow * ratio)`. The ratio
 * must lie strictly between 0 and 1 (NaN and Infinity are rejected too).
 */
export function compactionThreshold(
	entry: ModelEntry,
	ratio: number = DEFAULT_COMPACTION_RATIO,
): number {
	if (!(ratio > 0 && ratio < 1)) {
		throw new ConfigError(
			`The compaction ratio must be greater than 0 and less than 1 (got ${String(ratio)}).`,
		);
	}
	return Math.floor(entry.contextWindow * ratio);
}

/**
 * Estimates the tokens of a model message list with the shared text estimator: text, reasoning,
 * tool call names and inputs, and tool results all count. Inline binary payloads cost a flat
 * `BINARY_PART_TOKENS` each, URLs and provider references count by their text, and a value that
 * cannot be serialized counts as a short placeholder instead of throwing.
 */
export function estimateMessagesTokens(messages: readonly ModelMessage[]): number {
	let total = 0;
	for (const message of messages) total += estimateContent(message.content);
	return total;
}

function estimateContent(content: unknown): number {
	if (typeof content === "string") return estimateTokens(content);
	if (!Array.isArray(content)) return 0;
	let total = 0;
	for (const part of content) total += estimatePart(part as MessagePart);
	return total;
}

function serializedTokens(value: unknown): number {
	let text: string | undefined;
	try {
		text = JSON.stringify(value);
	} catch {
		text = UNSERIALIZABLE_PLACEHOLDER;
	}
	return text === undefined ? 0 : estimateTokens(text);
}

type MessagePart = Exclude<ModelMessage["content"], string>[number];

function estimatePart(part: MessagePart): number {
	switch (part.type) {
		case "text":
		case "reasoning":
			return estimateTokens(part.text);
		case "image":
			return estimateData(part.image);
		case "file":
		case "reasoning-file":
			return estimateData(part.data);
		case "tool-call":
			return estimateTokens(part.toolName) + serializedTokens(part.input);
		case "tool-result":
			return estimateTokens(part.toolName) + estimateOutput(part.output);
		case "tool-approval-request":
		case "tool-approval-response":
			return part.reason === undefined ? 0 : estimateTokens(part.reason);
		case "custom":
			return 0;
		default:
			// A part type this version does not know: charge one opaque part rather than ignore it.
			return BINARY_PART_TOKENS;
	}
}

/**
 * Bytes, buffers and base64 strings cost a flat amount; a URL counts by its text; inline text
 * counts as text; a provider reference counts by its serialization.
 */
function estimateData(data: unknown): number {
	if (typeof data === "string") return BINARY_PART_TOKENS;
	if (data instanceof URL) return estimateTokens(data.href);
	if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return BINARY_PART_TOKENS;
	if (typeof data === "object" && data !== null && "type" in data) {
		const tagged = data as { type: unknown; url?: unknown; reference?: unknown; text?: unknown };
		switch (tagged.type) {
			case "data":
				return BINARY_PART_TOKENS;
			case "url":
				return estimateTokens(String(tagged.url));
			case "reference":
				return serializedTokens(tagged.reference);
			case "text":
				return estimateTokens(typeof tagged.text === "string" ? tagged.text : "");
			default:
				return BINARY_PART_TOKENS;
		}
	}
	return serializedTokens(data);
}

type ToolOutput = ToolResultPart["output"];
type ContentOutputPart = Extract<ToolOutput, { type: "content" }>["value"][number];

function estimateOutput(output: ToolOutput): number {
	switch (output.type) {
		case "text":
		case "error-text":
			return estimateTokens(output.value);
		case "json":
		case "error-json":
			return serializedTokens(output.value);
		case "execution-denied":
			return output.reason === undefined ? 0 : estimateTokens(output.reason);
		case "content": {
			let total = 0;
			for (const part of output.value) total += estimateOutputPart(part);
			return total;
		}
		default:
			return BINARY_PART_TOKENS;
	}
}

function estimateOutputPart(part: ContentOutputPart): number {
	switch (part.type) {
		case "text":
			return estimateTokens(part.text);
		case "file":
			return estimateData(part.data);
		case "file-data":
		case "image-data":
			return BINARY_PART_TOKENS;
		case "file-url":
		case "image-url":
			return estimateTokens(part.url);
		case "file-id":
		case "image-file-id":
			return serializedTokens(part.fileId);
		case "file-reference":
		case "image-file-reference":
			return serializedTokens(part.providerReference);
		case "custom":
			return 0;
		default:
			return BINARY_PART_TOKENS;
	}
}
