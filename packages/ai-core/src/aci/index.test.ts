import { describe, expect, expectTypeOf, it } from "vitest";
import type {
	AciToolContext,
	ApprovalGateHandle,
	GuardedToolSet,
	RiskAwareToolSet,
	ToolRuntime,
} from "./index";
import * as aci from "./index";

describe("aci public API", () => {
	it("exports the tool set builder with the accessors that bind a tool set to an approval gate", () => {
		for (const name of [
			"buildToolSet",
			"asRiskAware",
			"fatalLatchOf",
			"gateHandleOf",
			"defineAciTool",
		]) {
			expect(typeof (aci as Record<string, unknown>)[name], name).toBe("function");
		}
	});

	it("exports the runtime settings a caller passes to buildToolSet", () => {
		// A type-only check: removing a type from the index makes the `import type` above fail to
		// type-check even though the test itself still runs.
		expectTypeOf<ToolRuntime["safety"]>().not.toBeNever();
		expectTypeOf<ToolRuntime["disclosure"]>().not.toBeNever();
		expectTypeOf<ToolRuntime["mode"]>().toEqualTypeOf<"normal" | "read-only" | undefined>();
		expectTypeOf<ToolRuntime["gate"]>().toEqualTypeOf<ApprovalGateHandle | undefined>();
		expectTypeOf<AciToolContext["approvalId"]>().toEqualTypeOf<string | undefined>();
	});

	it("types the tool set that answers risk and input questions as a guarded tool set", () => {
		expectTypeOf<RiskAwareToolSet>().toExtend<GuardedToolSet>();
		expectTypeOf<RiskAwareToolSet["riskOf"]>().parameters.toEqualTypeOf<[toolName: string]>();
		expectTypeOf<RiskAwareToolSet["inspectInput"]>().parameters.toEqualTypeOf<
			[toolName: string, input: unknown]
		>();
	});
});
