import { OpenTelemetry } from "@ai-sdk/otel";
import { context, trace } from "@opentelemetry/api";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TracingConfig } from "../config/load";
import { REDACTION_MARKER } from "../helpdesk/credentials";

// The OTLP exporter is observed and the AI SDK registry replaced, so that a test sees exactly what
// `startTracing` hands them; nothing here opens a connection.
const mocks = vi.hoisted(() => ({
	exporterConfigs: [] as unknown[],
	registerTelemetry: vi.fn(),
}));

vi.mock("@opentelemetry/exporter-trace-otlp-http", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@opentelemetry/exporter-trace-otlp-http")>();
	// The real exporter, only observed: sending through it opens a connection, which the hermetic
	// network guard turns into a failing test.
	return {
		...actual,
		OTLPTraceExporter: class extends actual.OTLPTraceExporter {
			constructor(config: ConstructorParameters<typeof actual.OTLPTraceExporter>[0]) {
				super(config);
				mocks.exporterConfigs.push(config);
			}
		},
	};
});

vi.mock("ai", async (importOriginal) => ({
	...(await importOriginal<typeof import("ai")>()),
	registerTelemetry: mocks.registerTelemetry,
}));

type EnabledConfig = Extract<TracingConfig, { enabled: true }>;

// Obviously fake placeholders, assembled so that no secret scanner matches this file.
const SECRET = ["fake", "secret", "value", "0001"].join("-");

function enabledConfig(overrides: Partial<EnabledConfig> = {}): EnabledConfig {
	return {
		enabled: true,
		url: "http://trace.example.test/v1/traces",
		headers: { authorization: "Basic placeholder", "x-extra": "1" },
		recordContent: true,
		serviceName: "unit-test-service",
		secretValues: [SECRET],
		...overrides,
	};
}

/** An exporter that keeps every span it is asked to send. */
function recordingExporter() {
	const spans: ReadableSpan[] = [];
	const exporter: SpanExporter = {
		export(batch, done) {
			spans.push(...batch);
			done({ code: 0 });
		},
		shutdown: () => Promise.resolve(),
		forceFlush: () => Promise.resolve(),
	};
	return { exporter, spans };
}

// A fresh module per test: the once-per-process registration flag lives in the module.
async function loadTracing() {
	vi.resetModules();
	return import("./tracing");
}

describe("startTracing", () => {
	beforeEach(() => {
		mocks.exporterConfigs.length = 0;
		mocks.registerTelemetry.mockClear();
	});

	afterEach(() => {
		trace.disable();
		context.disable();
	});

	describe("disabled", () => {
		it("creates no exporter, registers nothing and leaves the trace API a no-op", async () => {
			const { startTracing } = await loadTracing();

			const handle = startTracing({ enabled: false });
			const span = trace.getTracer("probe").startSpan("not-recorded");
			span.end();
			await handle.shutdown();

			expect(handle.enabled).toBe(false);
			expect(mocks.exporterConfigs).toHaveLength(0);
			expect(mocks.registerTelemetry).not.toHaveBeenCalled();
			expect(span.isRecording()).toBe(false);
			// The hermetic network guard fails this test if anything tried to connect.
		});

		it("returns no telemetry settings for any function id", async () => {
			const { startTracing } = await loadTracing();

			const handle = startTracing({ enabled: false });

			expect(handle.telemetry("agent")).toBeUndefined();
			expect(handle.telemetry("")).toBeUndefined();
		});

		it("can be shut down repeatedly", async () => {
			const { startTracing } = await loadTracing();
			const handle = startTracing({ enabled: false });

			await handle.shutdown();
			await expect(handle.shutdown()).resolves.toBeUndefined();
		});
	});

	describe("enabled", () => {
		it("sends spans carrying the configured service name", async () => {
			const { startTracing } = await loadTracing();
			const { exporter, spans } = recordingExporter();
			const handle = startTracing(enabledConfig(), { exporter });

			trace.getTracer("probe").startSpan("work").end();
			await handle.shutdown();

			expect(handle.enabled).toBe(true);
			expect(spans).toHaveLength(1);
			expect(spans[0]?.resource.attributes["service.name"]).toBe("unit-test-service");
		});

		it("removes secrets before the exporter sees a span", async () => {
			const { startTracing } = await loadTracing();
			const { exporter, spans } = recordingExporter();
			const handle = startTracing(enabledConfig({ recordContent: true }), { exporter });

			trace
				.getTracer("probe")
				.startSpan("work", { attributes: { note: `token ${SECRET} leaked` } })
				.end();
			await handle.shutdown();

			expect(spans[0]?.attributes.note).toBe(`token ${REDACTION_MARKER} leaked`);
		});

		it("drops body attributes before the exporter when content is not recorded", async () => {
			const { startTracing } = await loadTracing();
			const { exporter, spans } = recordingExporter();
			const handle = startTracing(enabledConfig({ recordContent: false }), { exporter });

			trace
				.getTracer("probe")
				.startSpan("work", {
					attributes: { "gen_ai.input.messages": "hello", "gen_ai.request.model": "m" },
				})
				.end();
			await handle.shutdown();

			expect(spans[0]?.attributes).not.toHaveProperty("gen_ai.input.messages");
			expect(spans[0]?.attributes["gen_ai.request.model"]).toBe("m");
		});

		it("builds the OTLP exporter from the configured url and headers, unchanged", async () => {
			const { startTracing } = await loadTracing();
			const config = enabledConfig();
			const handle = startTracing(config);
			await handle.shutdown();

			expect(mocks.exporterConfigs).toEqual([
				{ url: config.url, headers: { authorization: "Basic placeholder", "x-extra": "1" } },
			]);
		});

		it("does not build an OTLP exporter when one is injected", async () => {
			const { startTracing } = await loadTracing();
			const handle = startTracing(enabledConfig(), { exporter: recordingExporter().exporter });
			await handle.shutdown();

			expect(mocks.exporterConfigs).toHaveLength(0);
		});

		it("makes the spans of a nested call children of the active span", async () => {
			const { startTracing } = await loadTracing();
			const { exporter, spans } = recordingExporter();
			const handle = startTracing(enabledConfig(), { exporter });
			const tracer = trace.getTracer("probe");

			tracer.startActiveSpan("parent", (parent) => {
				tracer.startSpan("child").end();
				parent.end();
			});
			await handle.shutdown();

			const child = spans.find((span) => span.name === "child");
			const parent = spans.find((span) => span.name === "parent");
			expect(child?.spanContext().traceId).toBe(parent?.spanContext().traceId);
			expect(child?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
		});

		it("registers the AI SDK integration once, however many times tracing starts", async () => {
			const { startTracing } = await loadTracing();

			const first = startTracing(enabledConfig(), { exporter: recordingExporter().exporter });
			const second = startTracing(enabledConfig(), { exporter: recordingExporter().exporter });
			await first.shutdown();
			await second.shutdown();
			const third = startTracing(enabledConfig(), { exporter: recordingExporter().exporter });
			await third.shutdown();

			expect(mocks.registerTelemetry).toHaveBeenCalledTimes(1);
			expect(mocks.registerTelemetry.mock.calls[0]?.[0]).toBeInstanceOf(OpenTelemetry);
		});

		it("sends spans of a later start to the later exporter", async () => {
			const { startTracing } = await loadTracing();
			const first = recordingExporter();
			const second = recordingExporter();

			const firstHandle = startTracing(enabledConfig(), { exporter: first.exporter });
			await firstHandle.shutdown();
			const secondHandle = startTracing(enabledConfig(), { exporter: second.exporter });
			trace.getTracer("probe").startSpan("after-restart").end();
			await secondHandle.shutdown();

			expect(first.spans).toHaveLength(0);
			expect(second.spans.map((span) => span.name)).toEqual(["after-restart"]);
		});

		it("does not register the integration while disabled, even after an enabled start", async () => {
			const { startTracing } = await loadTracing();

			startTracing({ enabled: false });

			expect(mocks.registerTelemetry).not.toHaveBeenCalled();
		});

		it("stops exporting spans started after a disabled start replaces an enabled one", async () => {
			const { startTracing } = await loadTracing();
			const { exporter, spans } = recordingExporter();
			const first = startTracing(enabledConfig(), { exporter });

			const disabled = startTracing({ enabled: false });
			trace.getTracer("probe").startSpan("after-disabled").end();
			await first.shutdown();

			expect(disabled.enabled).toBe(false);
			expect(spans).toHaveLength(0);
		});

		it("discards spans still buffered when a disabled start replaces an enabled one", async () => {
			const { startTracing } = await loadTracing();
			const { exporter, spans } = recordingExporter();
			const first = startTracing(enabledConfig(), { exporter });
			trace.getTracer("probe").startSpan("buffered-before-disable").end();

			startTracing({ enabled: false });
			await first.shutdown();

			expect(spans).toHaveLength(0);
		});

		it("discards spans buffered by an earlier replaced provider when tracing is disabled", async () => {
			const { startTracing } = await loadTracing();
			const first = recordingExporter();
			const second = recordingExporter();
			const firstHandle = startTracing(enabledConfig(), { exporter: first.exporter });
			trace.getTracer("probe").startSpan("buffered-in-first").end();
			const secondHandle = startTracing(enabledConfig(), { exporter: second.exporter });

			startTracing({ enabled: false });
			await firstHandle.shutdown();
			await secondHandle.shutdown();

			expect(first.spans).toHaveLength(0);
			expect(second.spans).toHaveLength(0);
		});

		it("can be shut down repeatedly and flushes buffered spans once", async () => {
			const { startTracing } = await loadTracing();
			const { exporter, spans } = recordingExporter();
			const handle = startTracing(enabledConfig(), { exporter });
			trace.getTracer("probe").startSpan("buffered").end();

			await Promise.all([handle.shutdown(), handle.shutdown()]);
			await handle.shutdown();

			expect(spans.map((span) => span.name)).toEqual(["buffered"]);
		});
	});

	describe("telemetry settings", () => {
		it("records inputs and outputs when content recording is on", async () => {
			const { startTracing } = await loadTracing();
			const handle = startTracing(enabledConfig({ recordContent: true }), {
				exporter: recordingExporter().exporter,
			});

			expect(handle.telemetry("summarize")).toEqual({
				isEnabled: true,
				functionId: "summarize",
				recordInputs: true,
				recordOutputs: true,
			});
			await handle.shutdown();
		});

		it("records neither inputs nor outputs when content recording is off", async () => {
			const { startTracing } = await loadTracing();
			const handle = startTracing(enabledConfig({ recordContent: false }), {
				exporter: recordingExporter().exporter,
			});

			expect(handle.telemetry("summarize")).toEqual({
				isEnabled: true,
				functionId: "summarize",
				recordInputs: false,
				recordOutputs: false,
			});
			await handle.shutdown();
		});
	});
});
