import { describe, expect, it } from "vitest";
import { estimateTokens } from "../summarize/tokens";
import { discloseToolOutput, TOOL_OUTPUT_MAX_TOKENS, type ToolOutputStore } from "./disclosure";

type Put = { toolName: string; text: string };

function createFakeStore(): ToolOutputStore & { puts: Put[] } {
	const puts: Put[] = [];
	return {
		puts,
		put(entry) {
			puts.push(entry);
			return `h-${puts.length}`;
		},
	};
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function disclosed(result: ReturnType<typeof discloseToolOutput>) {
	if (!result.disclosed) {
		throw new Error("expected the output to be disclosed");
	}
	return result;
}

describe("discloseToolOutput", () => {
	describe("limit check", () => {
		const text = "alpha beta gamma ".repeat(60);
		const exact = estimateTokens(text);

		it("passes an output at exactly the limit through without storing it", () => {
			const store = createFakeStore();
			const result = discloseToolOutput({ toolName: "t", output: text, maxTokens: exact, store });
			expect(result).toEqual({ disclosed: false, output: text });
			expect(store.puts).toEqual([]);
		});

		it("discloses an output one token over the limit and stores the whole output once", () => {
			const store = createFakeStore();
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output: text, maxTokens: exact - 1, store }),
			);
			expect(store.puts).toEqual([{ toolName: "t", text }]);
			expect(result.handle).toBe("h-1");
			expect(result.totalTokens).toBe(exact);
		});

		it("returns the original output value, not a serialized copy, when it fits", () => {
			const store = createFakeStore();
			const output = { rows: [1, 2, 3] };
			const result = discloseToolOutput({ toolName: "t", output, maxTokens: 1000, store });
			expect(result.disclosed).toBe(false);
			expect(result.disclosed === false && result.output).toBe(output);
		});

		it("uses the default limit when maxTokens is omitted", () => {
			expect(TOOL_OUTPUT_MAX_TOKENS).toBe(2000);
			const store = createFakeStore();
			const small = discloseToolOutput({ toolName: "t", output: "short", store });
			expect(small.disclosed).toBe(false);

			const big = disclosed(
				discloseToolOutput({ toolName: "t", output: "lorem ipsum ".repeat(3000), store }),
			);
			expect(big.totalTokens).toBeGreaterThan(TOOL_OUTPUT_MAX_TOKENS);
			expect(estimateTokens(big.preview)).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_TOKENS);
		});
	});

	describe("guide", () => {
		it("shows how to call readToolOutput with the handle, offset and limit", () => {
			const store = createFakeStore();
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output: "word ".repeat(2000), maxTokens: 100, store }),
			);
			expect(result.guide).toContain("readToolOutput");
			expect(result.guide).toContain(result.handle);
			expect(result.guide).toContain("offset");
			expect(result.guide).toContain("limit");
		});
	});

	describe("string output", () => {
		it("previews the head and reports the total token count", () => {
			const store = createFakeStore();
			const output = `HEAD-MARKER ${"filler words go here ".repeat(1000)} TAIL-MARKER`;
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output, maxTokens: 120, store }),
			);
			expect(result.preview.startsWith("HEAD-MARKER filler")).toBe(true);
			expect(result.preview).not.toContain("TAIL-MARKER");
			expect(result.preview).toContain(String(result.totalTokens));
			expect(estimateTokens(result.preview)).toBeLessThanOrEqual(120);
		});

		it("keeps a Japanese preview within the limit and starts with the head of the text", () => {
			const store = createFakeStore();
			const output = `先頭の文。${"日本語のテキストが続きます。".repeat(1500)}`;
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output, maxTokens: 200, store }),
			);
			expect(result.preview.startsWith("先頭の文。日本語")).toBe(true);
			expect(estimateTokens(result.preview)).toBeLessThanOrEqual(200);
			expect(result.preview).toContain(String(result.totalTokens));
		});

		it("never cuts a surrogate pair in half, whatever the limit", () => {
			const output = "😀".repeat(3000);
			for (let maxTokens = 0; maxTokens <= 80; maxTokens++) {
				const store = createFakeStore();
				const result = disclosed(discloseToolOutput({ toolName: "t", output, maxTokens, store }));
				expect(result.preview, `maxTokens=${maxTokens}`).not.toMatch(LONE_SURROGATE);
				expect(estimateTokens(result.preview), `maxTokens=${maxTokens}`).toBeLessThanOrEqual(
					maxTokens,
				);
			}
		});

		it("never cuts a surrogate pair in half when emoji alternate with ASCII", () => {
			const output = "a😀b😀".repeat(2000);
			for (let maxTokens = 3; maxTokens <= 60; maxTokens++) {
				const result = disclosed(
					discloseToolOutput({ toolName: "t", output, maxTokens, store: createFakeStore() }),
				);
				expect(result.preview, `maxTokens=${maxTokens}`).not.toMatch(LONE_SURROGATE);
			}
		});
	});

	describe("array output", () => {
		const items = Array.from({ length: 200 }, (_, id) => ({ id, name: `item-${id}` }));

		it("previews the first items and reports the total item count", () => {
			const store = createFakeStore();
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output: items, maxTokens: 150, store }),
			);
			expect(result.preview).toContain(JSON.stringify(items[0]));
			expect(result.preview).toContain(JSON.stringify(items[1]));
			expect(result.preview).not.toContain(JSON.stringify(items[199]));
			expect(result.preview).toContain("200");
			expect(estimateTokens(result.preview)).toBeLessThanOrEqual(150);
			expect(store.puts).toEqual([{ toolName: "t", text: JSON.stringify(items) }]);
		});

		it("shows only whole items and states how many it shows", () => {
			const result = disclosed(
				discloseToolOutput({
					toolName: "t",
					output: items,
					maxTokens: 150,
					store: createFakeStore(),
				}),
			);
			const shown = result.preview.match(/"id":(\d+)/g) ?? [];
			expect(shown.length).toBeGreaterThan(1);
			expect(result.preview).toContain(`${shown.length} of 200`);
		});

		it("stays within the limit when the first item alone exceeds it", () => {
			const output = [{ body: "very long text ".repeat(500) }, { body: "small" }];
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output, maxTokens: 60, store: createFakeStore() }),
			);
			expect(estimateTokens(result.preview)).toBeLessThanOrEqual(60);
			expect(result.preview).toContain("2");
			expect(result.preview).not.toContain("very long text");
		});

		it("passes an empty array through at the default limit", () => {
			const store = createFakeStore();
			const result = discloseToolOutput({ toolName: "t", output: [], store });
			expect(result).toEqual({ disclosed: false, output: [] });
			expect(store.puts).toEqual([]);
		});

		it("still keeps the preview of an empty array within a zero limit", () => {
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output: [], maxTokens: 0, store: createFakeStore() }),
			);
			expect(estimateTokens(result.preview)).toBe(0);
		});
	});

	describe("other outputs", () => {
		it("previews the head of an object's JSON and reports the total token count", () => {
			const output = { rows: Array.from({ length: 400 }, (_, i) => ({ i, label: `row-${i}` })) };
			const store = createFakeStore();
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output, maxTokens: 100, store }),
			);
			expect(result.preview.startsWith('{"rows":[{"i":0')).toBe(true);
			expect(result.totalTokens).toBe(estimateTokens(JSON.stringify(output)));
			expect(estimateTokens(result.preview)).toBeLessThanOrEqual(100);
			expect(store.puts[0]?.text).toBe(JSON.stringify(output));
		});

		it("passes undefined through and still handles it under a zero limit", () => {
			expect(
				discloseToolOutput({ toolName: "t", output: undefined, store: createFakeStore() }),
			).toEqual({ disclosed: false, output: undefined });
			const result = disclosed(
				discloseToolOutput({
					toolName: "t",
					output: undefined,
					maxTokens: 0,
					store: createFakeStore(),
				}),
			);
			expect(estimateTokens(result.preview)).toBe(0);
		});

		it("does not throw on a circular object and keeps the preview within the limit", () => {
			const circular: Record<string, unknown> = { name: "loop", pad: "x ".repeat(2000) };
			circular.self = circular;
			const store = createFakeStore();
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output: circular, maxTokens: 50, store }),
			);
			expect(estimateTokens(result.preview)).toBeLessThanOrEqual(50);
			expect(store.puts).toHaveLength(1);
			expect(store.puts[0]?.text).toContain('"self":"[Circular]"');
		});

		it("does not throw on an array holding a circular item", () => {
			const item: Record<string, unknown> = { id: 1 };
			item.me = item;
			const output = [item, ...Array.from({ length: 300 }, (_, id) => ({ id }))];
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output, maxTokens: 80, store: createFakeStore() }),
			);
			expect(estimateTokens(result.preview)).toBeLessThanOrEqual(80);
			expect(result.preview).toContain("301");
		});

		it("serializes bigint values instead of throwing", () => {
			const output = { big: 12345678901234567890n, rows: Array.from({ length: 500 }, (_, i) => i) };
			const store = createFakeStore();
			const result = disclosed(discloseToolOutput({ toolName: "t", output, maxTokens: 40, store }));
			expect(store.puts[0]?.text).toContain("12345678901234567890");
			expect(estimateTokens(result.preview)).toBeLessThanOrEqual(40);
		});

		it("serializes a bigint inside an array", () => {
			const output = Array.from({ length: 300 }, (_, i) => BigInt(i) * 10n ** 18n);
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output, maxTokens: 60, store: createFakeStore() }),
			);
			expect(result.preview).toContain("300");
			expect(estimateTokens(result.preview)).toBeLessThanOrEqual(60);
		});

		it("does not throw on a function or a symbol", () => {
			for (const output of [() => 1, Symbol("s")]) {
				const result = discloseToolOutput({
					toolName: "t",
					output,
					maxTokens: 0,
					store: createFakeStore(),
				});
				expect(result.disclosed).toBe(true);
			}
		});
	});

	describe("preview size", () => {
		const outputs: Record<string, unknown> = {
			string: "plain words repeat ".repeat(2000),
			japanese: "吾輩は猫である。名前はまだ無い。".repeat(1000),
			emoji: "😀👍🏽".repeat(1500),
			array: Array.from({ length: 500 }, (_, id) => ({
				id,
				tags: ["a", "b"],
				note: "n".repeat(20),
			})),
			bigFirstItem: [{ text: "z ".repeat(3000) }, 1, 2],
			object: { a: "q ".repeat(2000), b: { c: [1, 2, 3] } },
		};

		it.each(Object.keys(outputs))("stays within every limit from 0 to 300 for %s", (key) => {
			for (const maxTokens of [0, 1, 2, 3, 4, 5, 8, 13, 21, 50, 99, 100, 101, 300]) {
				const result = disclosed(
					discloseToolOutput({
						toolName: "t",
						output: outputs[key],
						maxTokens,
						store: createFakeStore(),
					}),
				);
				expect(estimateTokens(result.preview), `${key} maxTokens=${maxTokens}`).toBeLessThanOrEqual(
					maxTokens,
				);
				expect(result.preview, `${key} maxTokens=${maxTokens}`).not.toMatch(LONE_SURROGATE);
			}
		});

		it("fills most of the allowance rather than returning a token stub", () => {
			const result = disclosed(
				discloseToolOutput({
					toolName: "t",
					output: outputs.string,
					maxTokens: 300,
					store: createFakeStore(),
				}),
			);
			expect(estimateTokens(result.preview)).toBeGreaterThan(250);
		});
	});

	describe("text that contains a tokenizer's special-token string", () => {
		it("passes a small output through", () => {
			const output = "doc about <|im_start|>system";
			expect(discloseToolOutput({ toolName: "t", output, store: createFakeStore() })).toEqual({
				disclosed: false,
				output,
			});
		});

		it("stores and previews a large output", () => {
			const output = `<|endoftext|>${"word ".repeat(5000)}`;
			const result = disclosed(
				discloseToolOutput({ toolName: "t", output, store: createFakeStore() }),
			);
			expect(result.preview).toContain("<|endoftext|>");
			expect(estimateTokens(result.preview)).toBeLessThanOrEqual(2000);
		});
	});
});
