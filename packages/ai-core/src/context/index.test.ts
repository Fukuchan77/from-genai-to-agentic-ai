import { describe, expect, it } from "vitest";
import * as context from "./index";

describe("context public API", () => {
	it("re-exports the system prompt template and its fixed clause", () => {
		expect(typeof context.defineSystemPrompt).toBe("function");
		expect(typeof context.EXTERNAL_CONTENT_CLAUSE).toBe("string");
		expect(context.EXTERNAL_CONTENT_CLAUSE).not.toBe("");
		expect(context.SYSTEM_PROMPT_HEADINGS).toHaveProperty("goal");
	});
});
