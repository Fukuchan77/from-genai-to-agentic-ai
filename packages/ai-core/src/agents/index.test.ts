import { describe, expect, expectTypeOf, it } from "vitest";
import type { GuardedAgentOptions, StepToolCall, StepView, TelemetrySettings } from "./index";
import * as agents from "./index";

describe("agents public API", () => {
	it("exports the guarded agent", () => {
		expect(typeof agents.createGuardedAgent).toBe("function");
	});

	it("exports the types of the approval, the telemetry settings and the observed step", () => {
		// A type-only check: removing a type from the index makes the `import type` above fail to
		// type-check even though the test itself still runs.
		expectTypeOf<GuardedAgentOptions<Record<string, never>>["approval"]>().not.toBeNever();
		expectTypeOf<GuardedAgentOptions<Record<string, never>>["telemetry"]>().toEqualTypeOf<
			TelemetrySettings | undefined
		>();
		expectTypeOf<StepView["toolCalls"]>().toEqualTypeOf<readonly StepToolCall[]>();
		expectTypeOf<StepView["text"]>().toEqualTypeOf<string>();
	});
});
