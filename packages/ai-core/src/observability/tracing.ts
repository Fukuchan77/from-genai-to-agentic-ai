import { OpenTelemetry } from "@ai-sdk/otel";
import { context, trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
	BatchSpanProcessor,
	NodeTracerProvider,
	type SpanExporter,
} from "@opentelemetry/sdk-trace-node";
import { registerTelemetry, type TelemetryOptions } from "ai";
import type { TracingConfig } from "../config/load";
import { createRedactingProcessor } from "./redact";

/** Test seams: a real run builds the OTLP exporter from the config. */
export type StartTracingDeps = {
	/** Replaces the OTLP exporter, so a test can read the spans that would be sent. */
	readonly exporter?: SpanExporter;
};

export type TracingHandle = {
	readonly enabled: boolean;
	/**
	 * The per-call telemetry settings for an AI SDK call, or `undefined` while tracing is off so the
	 * call carries no telemetry options at all.
	 */
	telemetry(functionId: string): TelemetryOptions | undefined;
	/** Sends the spans still buffered, then stops the provider. Safe to call more than once. */
	shutdown(): Promise<void>;
};

const DISABLED_HANDLE: TracingHandle = Object.freeze({
	enabled: false,
	telemetry: () => undefined,
	shutdown: () => Promise.resolve(),
});

// The AI SDK integration is registered once per process: a second registration would make every
// call emit each span twice. Its tracer is a proxy to the global provider, so it keeps working
// when a later `startTracing` replaces the provider.
let telemetryRegistered = false;
let activeProvider: NodeTracerProvider | undefined;

/**
 * Starts trace export when the config enables it. While disabled nothing is created: no provider,
 * no exporter, no registration, so `@opentelemetry/api` stays a no-op and no connection is tried.
 * Every span goes through the redacting processor before it reaches the exporter.
 */
export function startTracing(config: TracingConfig, deps: StartTracingDeps = {}): TracingHandle {
	if (!config.enabled) return DISABLED_HANDLE;

	const exporter =
		deps.exporter ?? new OTLPTraceExporter({ url: config.url, headers: { ...config.headers } });
	const processor = createRedactingProcessor(new BatchSpanProcessor(exporter), {
		secretValues: config.secretValues,
		recordContent: config.recordContent,
	});
	const provider = new NodeTracerProvider({
		resource: resourceFromAttributes({ "service.name": config.serviceName }),
		spanProcessors: [processor],
	});

	// The global provider and context manager can be set only once; a new start replaces the old.
	if (activeProvider !== undefined) disableGlobals();
	// `register` also installs the context manager that makes nested spans children of the active one.
	provider.register();
	activeProvider = provider;

	if (!telemetryRegistered) {
		registerTelemetry(new OpenTelemetry());
		telemetryRegistered = true;
	}

	let stopping: Promise<void> | undefined;
	return {
		enabled: true,
		telemetry: (functionId) => ({
			isEnabled: true,
			functionId,
			recordInputs: config.recordContent,
			recordOutputs: config.recordContent,
		}),
		shutdown: () => {
			stopping ??= provider.shutdown().finally(() => {
				if (activeProvider === provider) disableGlobals();
			});
			return stopping;
		},
	};
}

function disableGlobals(): void {
	trace.disable();
	context.disable();
	activeProvider = undefined;
}
