import type { RagEvent } from "@platform/ai-core/rag";
import { createSanitizingUIStream } from "@platform/ai-core/safety";
import type { UIMessageChunk } from "ai";
import { sanitized } from "./domain-stream";
import { toStreamErrorText } from "./errors";

// Maps the closed `RagEvent` union to UI message stream parts.
// Route Handlers call `writeRagEvents` and nothing else with the events, so the part names, ids,
// ordering and sanitizing rules live here and in one test file.

/** The part of a UI message stream writer this module uses (`UIMessageStreamWriter` fits). */
export interface RagStreamWriter {
	write(part: Record<string, unknown> & { type: string }): void;
}

const TEXT_ID = "answer";

/**
 * Every event as a part, its data sanitized: the answer, the citation cards, and the intermediate
 * results hold model text and passages of the ingested documents. The text deltas are left to
 * `createSanitizingUIStream`, which also sees a tag or link cut in two.
 */
async function* ragParts(events: AsyncIterable<RagEvent>): AsyncGenerator<UIMessageChunk, void> {
	let textOpen = false;
	for await (const event of events) {
		switch (event.type) {
			case "stage": {
				const { stage, status, detail } = event;
				yield {
					type: "data-rag-stage",
					id: `stage-${stage}`,
					data: sanitized({ stage, status, ...(detail === undefined ? {} : { detail }) }),
				};
				break;
			}
			case "trace":
				yield { type: "data-rag-trace", id: "trace", data: sanitized(event.trace) };
				break;
			case "text-delta":
				if (!textOpen) {
					yield { type: "text-start", id: TEXT_ID };
					textOpen = true;
				}
				yield { type: "text-delta", id: TEXT_ID, delta: event.text };
				break;
			case "result":
				if (textOpen) {
					yield { type: "text-end", id: TEXT_ID };
					textOpen = false;
				}
				yield { type: "data-rag-result", id: "result", data: sanitized(event.result) };
				break;
		}
	}
}

/**
 * A stream that asks `parts` only when it is read (no queue of its own, so nothing queued is lost
 * when `parts` throws) and closes it when cancelled.
 */
function streamOf(parts: AsyncGenerator<UIMessageChunk, void>): ReadableStream<UIMessageChunk> {
	return new ReadableStream<UIMessageChunk>(
		{
			async pull(controller) {
				const next = await parts.next();
				if (next.done) controller.close();
				else controller.enqueue(next.value);
			},
			async cancel() {
				await parts.return();
			},
		},
		{ highWaterMark: 0 },
	);
}

/**
 * Writes every event as a part. Stage and trace parts carry a fixed id per kind, so the client
 * keeps the newest of each. The answer's text is sent when a line or 512 characters are complete,
 * when another event follows, and when it ends. The text part is closed before the result. When the
 * stream fails or is aborted, the text still held is sent sanitized, no end or result follows, and
 * the failure propagates to the caller's `onError`.
 */
export async function writeRagEvents(
	events: AsyncIterable<RagEvent>,
	writer: RagStreamWriter,
): Promise<void> {
	const reader = createSanitizingUIStream(streamOf(ragParts(events))).getReader();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return;
			writer.write(value);
		}
	} catch (error) {
		// Stops the events when it was the writer that failed; a failed source is already stopped.
		await reader.cancel(error).catch(() => undefined);
		throw error;
	}
}

/**
 * The `onError` text of a stream that fails after it started: `code` and the Japanese message of
 * a platform or guard error, the fixed unexpected-error text for anything else (provider and SDK
 * errors can hold request content, SQL or credentials).
 */
export function toRagStreamError(error: unknown): string {
	return toStreamErrorText(error);
}
