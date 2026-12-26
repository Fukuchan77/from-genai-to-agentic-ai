import { describe, expect, it } from "vitest";
import * as safety from "./index";

const api: Readonly<Record<string, unknown>> = safety;

describe("safety public API", () => {
	it.each([
		"decideApproval",
		"createApprovalGate",
		"createJsonlAuditLog",
		"createMemoryAuditLog",
		"createRunSafety",
		"wrapExternalContent",
		"detectInjection",
		"inspectText",
		"sanitizeText",
		"sanitizeStructured",
		"createSanitizingUIStream",
		"createGithubIssueTool",
		"startSafetyRun",
		"resumeSafetyRun",
		"recordDecision",
		"allDecided",
	] as const)("exports the function %s", (name) => {
		expect(typeof api[name]).toBe("function");
	});

	it("exports the closed vocabularies and the agent's prompt", () => {
		expect(safety.AUDIT_DECISIONS).toContain("expired");
		expect(safety.INJECTION_KINDS).toContain("instruction-override");
		expect(safety.REMOVED_KINDS).toContain("script");
		expect(safety.GITHUB_ISSUE_TOOL_NAME).toBe("createGithubIssue");
		expect(safety.SAFETY_SYSTEM_PROMPT.render()).toContain("アシスタント");
	});

	it("exports the schemas the routes validate with", () => {
		expect(safety.safetyRunRequestSchema.safeParse({}).success).toBe(false);
		expect(
			safety.safetyApprovalRequestSchema.safeParse({ approvalId: "a", approved: true }).success,
		).toBe(true);
	});
});
