import { describe, expect, it } from "vitest";
import { countTextTokens, estimateTokens } from "./tokens";

describe("token counts of text that contains a tokenizer's special-token string", () => {
	it.each(["<|endoftext|>", "<|im_start|>", "<|im_end|>", "<|fim_prefix|>", "<|endofprompt|>"])(
		"counts %s as ordinary text instead of throwing",
		(special) => {
			// As ordinary text the marker takes several tokens; as a control token it would take one.
			expect(countTextTokens(special)).toBeGreaterThan(1);
			expect(estimateTokens(`a page about ${special} markers`)).toBeGreaterThan(
				estimateTokens("a page about markers"),
			);
		},
	);

	it("does not change the count of ordinary text", () => {
		expect(countTextTokens("hello world")).toBe(2);
		expect(countTextTokens("")).toBe(0);
	});
});
