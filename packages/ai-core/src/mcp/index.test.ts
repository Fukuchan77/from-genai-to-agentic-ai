import { describe, expect, it } from "vitest";
import * as mcp from "./index";

describe("mcp public API", () => {
	it("re-exports the functions and constants of every module", () => {
		for (const name of [
			"adaptMcpTool",
			"classifyMcpToolResult",
			"buildAllowedSchemas",
			"connectMcpServers",
			"riskFromAnnotations",
			"publicMcpStatus",
			"mcpChatRequestSchema",
			"filesServerConfig",
			"githubServerConfig",
			"githubWriteServerConfig",
			"GITHUB_ISSUE_WRITE_TOOL",
			"GITHUB_ISSUE_WRITE_INPUTS",
			"GITHUB_READ_ONLY_TOOLS",
		]) {
			expect(mcp, name).toHaveProperty(name);
			expect(typeof (mcp as Record<string, unknown>)[name], name).not.toBe("undefined");
		}
	});
});
