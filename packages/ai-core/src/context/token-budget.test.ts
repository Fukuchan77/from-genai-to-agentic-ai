import type { ModelMessage, ToolResultPart } from "ai";
import { describe, expect, it } from "vitest";
import { ConfigError } from "../config/load";
import { defaultModelFor, getModelEntry } from "../models/catalog";
import type { ModelEntry } from "../models/types";
import { estimateTokens } from "../summarize/tokens";
import {
	BINARY_PART_TOKENS,
	compactionThreshold,
	DEFAULT_COMPACTION_RATIO,
	estimateMessagesTokens,
} from "./token-budget";

const mockEntry = getModelEntry(defaultModelFor("mock", "mock", "structured"));

function entryWithContext(contextWindow: number): ModelEntry {
	return { ...mockEntry, contextWindow };
}

const sentence = "The deploy failed because the migration lock was never released.";
const longText = Array.from({ length: 200 }, (_, index) => `${index}: ${sentence}`).join("\n");

function toolMessage(output: ToolResultPart["output"], toolName = "lookup"): ModelMessage {
	return {
		role: "tool",
		content: [{ type: "tool-result", toolCallId: "call-1", toolName, output }],
	};
}

describe("compactionThreshold", () => {
	it("defaults to 70% of the context window", () => {
		expect(DEFAULT_COMPACTION_RATIO).toBe(0.7);
		expect(compactionThreshold(entryWithContext(10_000))).toBe(7_000);
	});

	it("is the floor of contextWindow times the ratio", () => {
		expect(compactionThreshold(entryWithContext(1_000), 0.5)).toBe(500);
		expect(compactionThreshold(entryWithContext(1_001), 0.5)).toBe(500);
		expect(compactionThreshold(entryWithContext(1_003), 0.5)).toBe(501);
		expect(compactionThreshold(entryWithContext(999), 0.999)).toBe(998);
	});

	it("uses the model entry's own window, not a fixed one", () => {
		expect(compactionThreshold(entryWithContext(20_000))).toBe(14_000);
		expect(compactionThreshold(entryWithContext(2_000))).toBe(1_400);
	});

	it.each([
		["zero", 0],
		["one", 1],
		["negative", -0.1],
		["above one", 1.5],
		["NaN", Number.NaN],
		["Infinity", Number.POSITIVE_INFINITY],
		["negative Infinity", Number.NEGATIVE_INFINITY],
	])("rejects a ratio of %s with a ConfigError", (_label, ratio) => {
		expect(() => compactionThreshold(entryWithContext(10_000), ratio)).toThrow(ConfigError);
	});

	it("names the rejected ratio in the message", () => {
		expect(() => compactionThreshold(entryWithContext(10_000), 1)).toThrow(/ratio.*1/);
	});

	it("accepts ratios just inside the bounds", () => {
		expect(compactionThreshold(entryWithContext(10_000), Number.EPSILON)).toBe(0);
		expect(compactionThreshold(entryWithContext(10_000), 1 - Number.EPSILON)).toBe(9_999);
	});
});

describe("estimateMessagesTokens", () => {
	it("is 0 for an empty list", () => {
		expect(estimateMessagesTokens([])).toBe(0);
	});

	it("counts string content with the shared text estimator", () => {
		expect(estimateMessagesTokens([{ role: "user", content: longText }])).toBe(
			estimateTokens(longText),
		);
		expect(estimateMessagesTokens([{ role: "system", content: sentence }])).toBe(
			estimateTokens(sentence),
		);
	});

	it("sums the messages", () => {
		const messages: ModelMessage[] = [
			{ role: "user", content: sentence },
			{ role: "assistant", content: longText },
		];
		expect(estimateMessagesTokens(messages)).toBe(
			estimateTokens(sentence) + estimateTokens(longText),
		);
	});

	it("counts the text parts of array content", () => {
		const messages: ModelMessage[] = [
			{
				role: "user",
				content: [
					{ type: "text", text: sentence },
					{ type: "text", text: longText },
				],
			},
		];
		expect(estimateMessagesTokens(messages)).toBe(
			estimateTokens(sentence) + estimateTokens(longText),
		);
	});

	it("counts reasoning text", () => {
		const messages: ModelMessage[] = [
			{ role: "assistant", content: [{ type: "reasoning", text: longText }] },
		];
		expect(estimateMessagesTokens(messages)).toBe(estimateTokens(longText));
	});

	it("is 0 for empty content", () => {
		expect(estimateMessagesTokens([{ role: "user", content: "" }])).toBe(0);
		expect(estimateMessagesTokens([{ role: "assistant", content: [] }])).toBe(0);
	});

	it("counts a tool call's name and serialized input", () => {
		const input = { query: longText, limit: 5 };
		const messages: ModelMessage[] = [
			{
				role: "assistant",
				content: [{ type: "tool-call", toolCallId: "call-1", toolName: "lookup", input }],
			},
		];
		expect(estimateMessagesTokens(messages)).toBe(
			estimateTokens("lookup") + estimateTokens(JSON.stringify(input)),
		);
	});

	describe("tool result outputs", () => {
		it("counts text and error-text values", () => {
			const base = estimateTokens("lookup");
			expect(estimateMessagesTokens([toolMessage({ type: "text", value: longText })])).toBe(
				base + estimateTokens(longText),
			);
			expect(estimateMessagesTokens([toolMessage({ type: "error-text", value: longText })])).toBe(
				base + estimateTokens(longText),
			);
		});

		it("counts json and error-json values by their serialization", () => {
			const value = { rows: [{ id: 1, note: longText }] };
			const base = estimateTokens("lookup");
			expect(estimateMessagesTokens([toolMessage({ type: "json", value })])).toBe(
				base + estimateTokens(JSON.stringify(value)),
			);
			expect(estimateMessagesTokens([toolMessage({ type: "error-json", value })])).toBe(
				base + estimateTokens(JSON.stringify(value)),
			);
		});

		it("counts the reason of an execution denial, and nothing without one", () => {
			const base = estimateTokens("lookup");
			expect(
				estimateMessagesTokens([toolMessage({ type: "execution-denied", reason: longText })]),
			).toBe(base + estimateTokens(longText));
			expect(estimateMessagesTokens([toolMessage({ type: "execution-denied" })])).toBe(base);
		});

		it("counts text parts of a content output and a file part with inline text", () => {
			const base = estimateTokens("lookup");
			expect(
				estimateMessagesTokens([
					toolMessage({
						type: "content",
						value: [
							{ type: "text", text: sentence },
							{
								type: "file",
								mediaType: "text/plain",
								data: { type: "text", text: longText },
							},
						],
					}),
				]),
			).toBe(base + estimateTokens(sentence) + estimateTokens(longText));
		});

		it("counts url and reference parts of a content output by their text", () => {
			const base = estimateTokens("lookup");
			const url = "https://example.com/report.pdf";
			const reference = { openai: "file-abc123" };
			expect(
				estimateMessagesTokens([
					toolMessage({
						type: "content",
						value: [
							{ type: "file-url", url },
							{ type: "image-url", url },
							{ type: "file-id", fileId: "file-1" },
							{ type: "image-file-id", fileId: reference },
							{ type: "file-reference", providerReference: reference },
							{ type: "image-file-reference", providerReference: reference },
							{
								type: "file",
								mediaType: "application/pdf",
								data: { type: "url", url: new URL(url) },
							},
							{
								type: "file",
								mediaType: "application/pdf",
								data: { type: "reference", reference },
							},
						],
					}),
				]),
			).toBe(
				base +
					estimateTokens(url) * 2 +
					estimateTokens(JSON.stringify("file-1")) +
					estimateTokens(JSON.stringify(reference)) * 3 +
					estimateTokens(url) +
					estimateTokens(JSON.stringify(reference)),
			);
		});

		it("counts a custom content part as nothing", () => {
			expect(
				estimateMessagesTokens([toolMessage({ type: "content", value: [{ type: "custom" }] })]),
			).toBe(estimateTokens("lookup"));
		});

		it("counts every tool result in a message, not only the first", () => {
			const message: ModelMessage = {
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "a",
						toolName: "one",
						output: { type: "text", value: sentence },
					},
					{
						type: "tool-result",
						toolCallId: "b",
						toolName: "two",
						output: { type: "text", value: longText },
					},
				],
			};
			expect(estimateMessagesTokens([message])).toBe(
				estimateTokens("one") +
					estimateTokens(sentence) +
					estimateTokens("two") +
					estimateTokens(longText),
			);
		});

		it("counts a tool result that is carried in an assistant message", () => {
			const message: ModelMessage = {
				role: "assistant",
				content: [
					{
						type: "tool-result",
						toolCallId: "a",
						toolName: "lookup",
						output: { type: "text", value: longText },
					},
				],
			};
			expect(estimateMessagesTokens([message])).toBe(
				estimateTokens("lookup") + estimateTokens(longText),
			);
		});

		it("adds the tool messages to the total", () => {
			const withoutTool: ModelMessage[] = [{ role: "user", content: sentence }];
			const withTool = [...withoutTool, toolMessage({ type: "text", value: longText })];
			expect(estimateMessagesTokens(withTool)).toBe(
				estimateMessagesTokens(withoutTool) + estimateTokens("lookup") + estimateTokens(longText),
			);
		});
	});

	describe("binary parts", () => {
		const bigBase64 = "QUJD".repeat(50_000);

		it("counts a base64 string, bytes and buffers as one flat cost regardless of size", () => {
			const parts = [
				{ type: "file" as const, mediaType: "image/png", data: bigBase64 },
				{ type: "file" as const, mediaType: "image/png", data: new Uint8Array(200_000) },
				{ type: "file" as const, mediaType: "image/png", data: new ArrayBuffer(200_000) },
				{ type: "file" as const, mediaType: "image/png", data: Buffer.alloc(200_000) },
				{
					type: "file" as const,
					mediaType: "image/png",
					data: { type: "data" as const, data: bigBase64 },
				},
				{ type: "image" as const, image: bigBase64 },
				{ type: "image" as const, image: new Uint8Array(200_000) },
			];
			for (const part of parts) {
				expect(estimateMessagesTokens([{ role: "user", content: [part] }])).toBe(
					BINARY_PART_TOKENS,
				);
			}
		});

		it("does not let a larger payload cost more", () => {
			const small = estimateMessagesTokens([
				{ role: "user", content: [{ type: "image", image: "QUJD" }] },
			]);
			const large = estimateMessagesTokens([
				{ role: "user", content: [{ type: "image", image: bigBase64 }] },
			]);
			expect(large).toBe(small);
		});

		it("counts a url image or file by its url text, not as binary", () => {
			const url = new URL("https://example.com/a/very/long/path/to/an/image.png");
			expect(
				estimateMessagesTokens([{ role: "user", content: [{ type: "image", image: url }] }]),
			).toBe(estimateTokens(url.href));
			expect(
				estimateMessagesTokens([
					{ role: "user", content: [{ type: "file", mediaType: "image/png", data: url }] },
				]),
			).toBe(estimateTokens(url.href));
		});

		it("counts a provider reference by its serialization", () => {
			const reference = { anthropic: "file_01abc" };
			expect(
				estimateMessagesTokens([{ role: "user", content: [{ type: "image", image: reference }] }]),
			).toBe(estimateTokens(JSON.stringify(reference)));
		});

		it("counts a file part with inline text by that text", () => {
			expect(
				estimateMessagesTokens([
					{
						role: "user",
						content: [
							{
								type: "file",
								mediaType: "text/plain",
								data: { type: "text", text: longText },
							},
						],
					},
				]),
			).toBe(estimateTokens(longText));
		});

		it("counts reasoning files and assistant file parts as binary", () => {
			expect(
				estimateMessagesTokens([
					{
						role: "assistant",
						content: [{ type: "reasoning-file", mediaType: "image/png", data: bigBase64 }],
					},
				]),
			).toBe(BINARY_PART_TOKENS);
			expect(
				estimateMessagesTokens([
					{
						role: "assistant",
						content: [{ type: "file", mediaType: "image/png", data: bigBase64 }],
					},
				]),
			).toBe(BINARY_PART_TOKENS);
		});

		it("counts inline binary parts of a tool output as flat costs", () => {
			const base = estimateTokens("lookup");
			expect(
				estimateMessagesTokens([
					toolMessage({
						type: "content",
						value: [
							{ type: "file-data", data: bigBase64, mediaType: "application/pdf" },
							{ type: "image-data", data: bigBase64, mediaType: "image/png" },
							{
								type: "file",
								mediaType: "image/png",
								data: { type: "data", data: new Uint8Array(100_000) },
							},
						],
					}),
				]),
			).toBe(base + BINARY_PART_TOKENS * 3);
		});

		it("is an estimate of a few hundred to a few thousand tokens per image", () => {
			expect(BINARY_PART_TOKENS).toBeGreaterThanOrEqual(256);
			expect(BINARY_PART_TOKENS).toBeLessThanOrEqual(4_096);
		});
	});

	describe("values that cannot be serialized", () => {
		it("counts a circular tool input as a placeholder and does not throw", () => {
			const input: Record<string, unknown> = { name: "x" };
			input.self = input;
			const messages: ModelMessage[] = [
				{
					role: "assistant",
					content: [{ type: "tool-call", toolCallId: "c", toolName: "lookup", input }],
				},
			];
			const tokens = estimateMessagesTokens(messages);
			expect(Number.isFinite(tokens)).toBe(true);
			expect(tokens).toBeGreaterThan(estimateTokens("lookup"));
		});

		it("counts a BigInt tool output as a placeholder and does not throw", () => {
			const tokens = estimateMessagesTokens([
				toolMessage({ type: "json", value: { count: 10n } as never }),
			]);
			expect(tokens).toBeGreaterThan(estimateTokens("lookup"));
			expect(Number.isFinite(tokens)).toBe(true);
		});

		it("counts a toJSON that throws as a placeholder", () => {
			const input = {
				toJSON() {
					throw new Error("boom");
				},
			};
			const tokens = estimateMessagesTokens([
				{
					role: "assistant",
					content: [{ type: "tool-call", toolCallId: "c", toolName: "lookup", input }],
				},
			]);
			expect(tokens).toBeGreaterThan(estimateTokens("lookup"));
		});

		it("gives an unserializable value the same cost whatever it is", () => {
			const circular: Record<string, unknown> = {};
			circular.self = circular;
			const toolInput = (input: unknown): ModelMessage => ({
				role: "assistant",
				content: [{ type: "tool-call", toolCallId: "c", toolName: "lookup", input }],
			});
			expect(estimateMessagesTokens([toolInput(circular)])).toBe(
				estimateMessagesTokens([toolInput({ n: 1n })]),
			);
		});

		it("counts an undefined tool input as nothing", () => {
			const tokens = estimateMessagesTokens([
				{
					role: "assistant",
					content: [{ type: "tool-call", toolCallId: "c", toolName: "lookup", input: undefined }],
				},
			]);
			expect(tokens).toBe(estimateTokens("lookup"));
		});
	});

	describe("unknown shapes", () => {
		it("counts an unknown tool output variant as one opaque part", () => {
			const output = { type: "future-variant", value: longText } as never;
			expect(estimateMessagesTokens([toolMessage(output)])).toBe(
				estimateTokens("lookup") + BINARY_PART_TOKENS,
			);
		});

		it("counts an unknown content part variant as one opaque part", () => {
			const part = { type: "future-part", payload: longText } as never;
			expect(estimateMessagesTokens([{ role: "user", content: [part] }])).toBe(BINARY_PART_TOKENS);
		});

		it("counts an unknown tool output content part as one opaque part", () => {
			const part = { type: "future-content", payload: longText } as never;
			expect(estimateMessagesTokens([toolMessage({ type: "content", value: [part] })])).toBe(
				estimateTokens("lookup") + BINARY_PART_TOKENS,
			);
		});

		it("counts file data with an unknown tag as one opaque part", () => {
			const data = { type: "future-data", payload: longText } as never;
			expect(
				estimateMessagesTokens([
					{ role: "user", content: [{ type: "file", mediaType: "image/png", data }] },
				]),
			).toBe(BINARY_PART_TOKENS);
		});

		it("counts a custom message part as nothing", () => {
			expect(
				estimateMessagesTokens([
					{ role: "assistant", content: [{ type: "custom", kind: "acme.widget" }] },
				]),
			).toBe(0);
		});

		it("counts approval parts by their reason only", () => {
			const messages: ModelMessage[] = [
				{
					role: "assistant",
					content: [
						{
							type: "tool-approval-request",
							approvalId: "a",
							toolCallId: "c",
							reason: longText,
						},
					],
				},
				{
					role: "tool",
					content: [{ type: "tool-approval-response", approvalId: "a", approved: false }],
				},
			];
			expect(estimateMessagesTokens(messages)).toBe(estimateTokens(longText));
		});
	});

	it("counts a special-token string in a message or tool result as ordinary text", () => {
		const text = "what is <|endoftext|>?";
		expect(estimateMessagesTokens([{ role: "user", content: text }])).toBe(estimateTokens(text));
	});
});
