import { ConfigError, loadPlatformConfig } from "@platform/ai-core/config";
import type { startTracing as StartTracing, TracingHandle } from "@platform/ai-core/observability";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatConfigError, register, resetTracingStartForTesting } from "./instrumentation";

vi.mock("@platform/ai-core/config", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@platform/ai-core/config")>();
	return { ...actual, loadPlatformConfig: vi.fn(actual.loadPlatformConfig) };
});

// `loads` tells whether the module, and the OpenTelemetry SDK behind it, was loaded at all, so the
// tests must not import a value from it themselves.
const observability = vi.hoisted(() => ({
	loads: 0,
	real: undefined as typeof StartTracing | undefined,
	startTracing: vi.fn<typeof StartTracing>(),
}));

vi.mock("@platform/ai-core/observability", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@platform/ai-core/observability")>();
	observability.loads += 1;
	observability.real = actual.startTracing;
	return { ...actual, startTracing: observability.startTracing };
});

// Read before any test runs: what importing `instrumentation.ts` alone pulled in.
const loadsAtImport = observability.loads;

function stubLiveWithoutKey(provider = "anthropic"): void {
	vi.stubEnv("NEXT_RUNTIME", "nodejs");
	vi.stubEnv("AI_TEST_RUN_MODE", "live");
	vi.stubEnv("AI_LIVE_PROVIDER", provider);
	vi.stubEnv("ANTHROPIC_API_KEY", "");
	vi.stubEnv("AZURE_API_KEY", "");
	vi.stubEnv("AZURE_RESOURCE_NAME", "");
}

const TRACE_URL = "http://trace.example.test/v1/traces";

/** A handle that stands for a started provider, so that no test registers a real one. */
const STARTED_HANDLE: TracingHandle = {
	enabled: true,
	telemetry: () => undefined,
	shutdown: () => Promise.resolve(),
};

function stubNodeMock(): void {
	vi.stubEnv("NEXT_RUNTIME", "nodejs");
	vi.stubEnv("AI_TEST_RUN_MODE", "mock");
}

function stubTracingEnabled(): void {
	vi.stubEnv("TRACE_ENABLED", "true");
	vi.stubEnv("TRACE_EXPORTER_URL", TRACE_URL);
	vi.stubEnv("TRACE_EXPORTER_HEADERS", "authorization=Basic placeholder");
}

beforeEach(() => {
	// Whatever the shell running the tests exports, tracing is off unless a test turns it on.
	vi.stubEnv("TRACE_ENABLED", "");
	resetTracingStartForTesting();
	observability.startTracing.mockReset().mockImplementation((...args) => {
		if (observability.real === undefined) throw new Error("observability was not loaded");
		return observability.real(...args);
	});
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.mocked(loadPlatformConfig).mockClear();
});

// First in the file: the module registry keeps a module once loaded, so these can only be observed
// before any test has started tracing.
describe("register and the OpenTelemetry packages", () => {
	it("are not loaded by importing the instrumentation file", () => {
		expect(loadsAtImport).toBe(0);
	});

	it("are not loaded outside the Node.js runtime", async () => {
		stubNodeMock();
		stubTracingEnabled();
		vi.stubEnv("NEXT_RUNTIME", "edge");

		await register();

		expect(observability.loads).toBe(0);
	});
});

describe("register and tracing", () => {
	it("starts tracing once with the validated tracing config", async () => {
		stubNodeMock();
		stubTracingEnabled();
		observability.startTracing.mockReturnValue(STARTED_HANDLE);

		await register();

		expect(observability.startTracing).toHaveBeenCalledExactlyOnceWith(
			loadPlatformConfig(process.env, { features: [] }).tracing,
		);
		expect(observability.startTracing.mock.calls[0]?.[0]).toMatchObject({
			enabled: true,
			url: TRACE_URL,
			headers: { authorization: "Basic placeholder" },
		});
	});

	it("validates the configuration before it starts tracing", async () => {
		stubNodeMock();
		stubTracingEnabled();
		observability.startTracing.mockReturnValue(STARTED_HANDLE);

		await register();

		const [validated] = vi.mocked(loadPlatformConfig).mock.invocationCallOrder;
		const [started] = observability.startTracing.mock.invocationCallOrder;
		expect(validated).toBeLessThan(Number(started));
	});

	it("does not start tracing when the configuration is rejected", async () => {
		stubNodeMock();
		stubTracingEnabled();
		vi.stubEnv("AGENT_MAX_STEPS", "zero");
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(register()).rejects.toBeInstanceOf(ConfigError);

		expect(observability.startTracing).not.toHaveBeenCalled();
	});

	it("does not start tracing again when it is called again", async () => {
		stubNodeMock();
		stubTracingEnabled();
		observability.startTracing.mockReturnValue(STARTED_HANDLE);

		await register();
		await register();

		expect(observability.startTracing).toHaveBeenCalledTimes(1);
	});

	it("starts tracing once for concurrent calls, and no call returns before it has started", async () => {
		stubNodeMock();
		stubTracingEnabled();
		observability.startTracing.mockReturnValue(STARTED_HANDLE);

		const first = register();
		const second = register();
		await second;

		expect(observability.startTracing).toHaveBeenCalledTimes(1);
		await first;
		expect(observability.startTracing).toHaveBeenCalledTimes(1);
	});

	it("passes the disabled config on while tracing is off, so no provider is created", async () => {
		stubNodeMock();
		// Exporter settings alone must not turn tracing on.
		vi.stubEnv("TRACE_EXPORTER_URL", TRACE_URL);

		await register();

		expect(observability.startTracing).toHaveBeenCalledExactlyOnceWith({ enabled: false });
		expect(observability.startTracing.mock.results[0]?.value).toMatchObject({ enabled: false });
	});

	it("fails on a tracing start error without repeating anything the error says", async () => {
		stubNodeMock();
		stubTracingEnabled();
		// Assembled so that no secret scanner matches this file.
		const secret = ["fake", "secret", "value", "0001"].join("-");
		observability.startTracing.mockImplementation(() => {
			throw new TypeError(`could not parse the URL http://user:${secret}@trace.example.test`);
		});

		const failure = await register().then(
			() => undefined,
			(error: unknown) => error,
		);

		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).toContain("trace-start-failed: TypeError");
		expect((failure as Error).cause).toBeUndefined();
		expect(`${String(failure)}\n${(failure as Error).stack}`).not.toContain(secret);
	});

	it("keeps failing after a failed start instead of starting a second time", async () => {
		stubNodeMock();
		stubTracingEnabled();
		observability.startTracing.mockImplementation(() => {
			throw new RangeError("unexpected");
		});

		await expect(register()).rejects.toThrow("trace-start-failed: RangeError");
		await expect(register()).rejects.toThrow("trace-start-failed: RangeError");

		expect(observability.startTracing).toHaveBeenCalledTimes(1);
	});

	it("reports a thrown value that is not an error by its type only", async () => {
		stubNodeMock();
		stubTracingEnabled();
		observability.startTracing.mockImplementation(() => {
			throw "a bare string";
		});

		await expect(register()).rejects.toThrow(/trace-start-failed: string）$/u);
	});
});

describe("register", () => {
	it("validates silently in mock mode", async () => {
		vi.stubEnv("NEXT_RUNTIME", "nodejs");
		vi.stubEnv("AI_TEST_RUN_MODE", "mock");
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(register()).resolves.toBeUndefined();

		expect(error).not.toHaveBeenCalled();
	});

	it("lists every missing variable with its feature and stops startup", async () => {
		stubLiveWithoutKey("azure");
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(register()).rejects.toBeInstanceOf(ConfigError);

		expect(error).toHaveBeenCalledTimes(1);
		const output = String(error.mock.calls[0]?.[0]);
		expect(output).toContain("AZURE_API_KEY");
		expect(output).toContain("AZURE_RESOURCE_NAME");
		expect(output).toContain("live-azure");
		expect(output).not.toContain("ANTHROPIC_API_KEY");
	});

	it("reports a malformed variable without a missing-variable list", async () => {
		vi.stubEnv("NEXT_RUNTIME", "nodejs");
		vi.stubEnv("AI_TEST_RUN_MODE", "mock");
		vi.stubEnv("AGENT_MAX_STEPS", "zero");
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(register()).rejects.toBeInstanceOf(ConfigError);

		expect(String(error.mock.calls[0]?.[0])).toContain("AGENT_MAX_STEPS");
	});

	it("rethrows unexpected errors without formatting them as configuration errors", async () => {
		vi.stubEnv("NEXT_RUNTIME", "nodejs");
		vi.mocked(loadPlatformConfig).mockImplementationOnce(() => {
			throw new RangeError("unexpected");
		});
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(register()).rejects.toBeInstanceOf(RangeError);

		expect(error).not.toHaveBeenCalled();
	});

	it("does nothing outside the Node.js runtime", async () => {
		stubLiveWithoutKey();
		vi.stubEnv("NEXT_RUNTIME", "edge");
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

		await expect(register()).resolves.toBeUndefined();

		expect(error).not.toHaveBeenCalled();
	});
});

describe("formatConfigError", () => {
	it("names each missing variable and feature on its own line", () => {
		const text = formatConfigError(
			new ConfigError("必須の環境変数が不足しています", [
				{ variable: "TAVILY_API_KEY", feature: "web-search" },
				{ variable: "OPENAI_API_KEY", feature: "live-openai" },
			]),
		);

		expect(text.split("\n")).toEqual(
			expect.arrayContaining([
				expect.stringContaining("TAVILY_API_KEY（機能: web-search）"),
				expect.stringContaining("OPENAI_API_KEY（機能: live-openai）"),
			]),
		);
	});

	it("never prints environment values", () => {
		vi.stubEnv("OPENAI_API_KEY", "sk-should-not-appear-0123456789");
		const text = formatConfigError(
			new ConfigError("x", [{ variable: "OPENAI_API_KEY", feature: "live-openai" }]),
		);
		expect(text).not.toContain("sk-should-not-appear");
	});
});
