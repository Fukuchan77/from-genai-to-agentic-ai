import { describe, expect, expectTypeOf, it } from "vitest";
import type { TracingConfig as LoadedTracingConfig } from "../config/load";
import * as observability from "./index";

describe("observability public API", () => {
	it.each([
		"startTracing",
		"withSpan",
		"withRunSpan",
		"createTracingObserver",
		"recordInjectionDetection",
		"createRedactingProcessor",
	] as const)("exports the function %s", (name) => {
		const api: Readonly<Record<string, unknown>> = observability;
		expect(typeof api[name]).toBe("function");
	});

	it("re-exports the tracing config type that the platform config carries", () => {
		expectTypeOf<observability.TracingConfig>().toEqualTypeOf<LoadedTracingConfig>();
	});
});
