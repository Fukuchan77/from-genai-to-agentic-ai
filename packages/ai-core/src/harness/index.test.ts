import { describe, expect, it } from "vitest";
import * as harness from "./index";

const api: Readonly<Record<string, unknown>> = harness;

describe("harness public API", () => {
	it.each([
		"runHarness",
		"runInitializer",
		"runWorkerSession",
		"parseFeatureList",
		"createHarnessTools",
		"createSessionEnd",
		"createHarnessToolRuntime",
		"verifyFeature",
		"createProgressLog",
		"writeExport",
	] as const)("exports the function %s", (name) => {
		expect(typeof api[name]).toBe("function");
	});

	it.each(["CanonicalFeatureList", "CanonicalVerificationScripts"] as const)(
		"exports the host's %s",
		(name) => {
			expect(typeof api[name]).toBe("function");
		},
	);

	it("exports the prompts of both agents and the schema of the run command", () => {
		expect(harness.INITIALIZER_PROMPT.render()).toContain("Initializer");
		expect(harness.WORKER_PROMPT.render()).toContain("Worker");
		expect(harness.harnessRunArgsSchema.safeParse({}).success).toBe(false);
	});
});
