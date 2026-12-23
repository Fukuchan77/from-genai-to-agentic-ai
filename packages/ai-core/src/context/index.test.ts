import { describe, expect, it } from "vitest";
import * as context from "./index";

describe("context public API", () => {
	it("re-exports the system prompt template and its fixed clause", () => {
		expect(typeof context.defineSystemPrompt).toBe("function");
		expect(typeof context.EXTERNAL_CONTENT_CLAUSE).toBe("string");
		expect(context.EXTERNAL_CONTENT_CLAUSE).not.toBe("");
		expect(context.SYSTEM_PROMPT_HEADINGS).toHaveProperty("goal");
	});

	it.each([
		"compactionThreshold",
		"estimateMessagesTokens",
		"compactMessages",
		"createModelSummarizer",
		"createCompactionStep",
		"composePrepareSteps",
		"discloseToolOutput",
		"createToolOutputStore",
		"createReadToolOutputTool",
		"createAgentMemory",
		"createNoteStore",
		"createSemanticMemoryStore",
		"createNoteTools",
		"createSemanticMemoryTools",
		"runConversation",
	] as const)("exports the function %s", (name) => {
		const api: Readonly<Record<string, unknown>> = context;
		expect(typeof api[name]).toBe("function");
	});

	it("exports the settings and vocabulary of compaction, disclosure and memory", () => {
		expect(context.DEFAULT_COMPACTION_RATIO).toBe(0.7);
		expect(context.DEFAULT_KEEP_RECENT_EXCHANGES).toBeGreaterThan(0);
		expect(context.READ_TOOL_OUTPUT_TOOL_NAME).toBe("readToolOutput");
		expect(context.READ_TOOL_OUTPUT_MAX_LIMIT).toBeGreaterThan(0);
		expect(context.MEMORY_KINDS).toEqual(["short-term", "semantic", "state"]);
	});

	it("exports the schemas the compaction command validates with", () => {
		expect(context.compactionSummarySchema.safeParse({}).success).toBe(false);
		expect(context.compactLogArgsSchema.safeParse({ log: "a.json", memory: "state" }).success).toBe(
			true,
		);
		expect(
			context.conversationLogSchema.safeParse({ messages: [{ role: "user", content: "q" }] })
				.success,
		).toBe(true);
	});
});
