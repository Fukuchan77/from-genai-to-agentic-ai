import { OpenTelemetry } from "@ai-sdk/otel";
import { context, type Tracer, trace } from "@opentelemetry/api";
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

export type StartTracingDeps = {
	/**
	 * Replaces the OTLP exporter, so a test can read the spans that would be sent. A real run builds
	 * the exporter from the config.
	 */
	readonly exporter?: SpanExporter;
	/**
	 * Told, at most once per start, that spans could not be sent. It gets a fixed code and nothing of
	 * the error. Defaults to `console.warn`.
	 */
	readonly onWarning?: (code: string) => void;
};

export type TracingHandle = {
	readonly enabled: boolean;
	/**
	 * The per-call telemetry settings for an AI SDK call, or `undefined` while tracing is off so the
	 * call carries no telemetry options at all.
	 */
	telemetry(functionId: string): TelemetryOptions | undefined;
	/**
	 * Sends the spans still buffered, then stops the provider. Safe to call more than once. A failure
	 * to send or stop is warned about, never thrown: tracing must not fail the work it observes.
	 */
	shutdown(): Promise<void>;
};

const DISABLED_HANDLE: TracingHandle = Object.freeze({
	enabled: false,
	telemetry: () => undefined,
	shutdown: () => Promise.resolve(),
});

const EXPORT_FAILED_CODE = "trace-export-failed";

// The AI SDK integration is registered once per process: a second registration would make every
// call emit each span twice.
let telemetryRegistered = false;
let activeProvider: NodeTracerProvider | undefined;
// Export gates of every provider started and not yet shut down, the replaced ones included: a
// disabled start closes them all, because a replaced provider still holds buffered spans.
const openExportGates = new Set<{ open: boolean }>();

/**
 * Starts trace export when the config enables it. While disabled nothing is created: no provider,
 * no exporter, no registration, so `@opentelemetry/api` stays a no-op and no connection is tried.
 * A disabled start after an enabled one detaches the global tracer and context at once and closes
 * the exporter of every provider not yet shut down: spans still buffered then are discarded, not
 * sent, because nothing may reach the collector once tracing is off. The earlier handles'
 * `shutdown` still releases their providers.
 * Every span goes through the redacting processor before it reaches the exporter.
 */
export function startTracing(config: TracingConfig, deps: StartTracingDeps = {}): TracingHandle {
	if (!config.enabled) {
		for (const gate of openExportGates) gate.open = false;
		openExportGates.clear();
		if (activeProvider !== undefined) disableGlobals();
		return DISABLED_HANDLE;
	}

	const gate = { open: true };
	const reportFailure = warnOnce(deps.onWarning ?? ((code) => console.warn(code)));
	const exporter = gatedExporter(
		deps.exporter ?? new OTLPTraceExporter({ url: config.url, headers: { ...config.headers } }),
		gate,
		reportFailure,
	);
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
	openExportGates.add(gate);

	if (!telemetryRegistered) {
		registerTelemetry(new OpenTelemetry({ tracer: currentTracer }));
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
			// Rejects when the exporter cannot stop or never answers the last batch.
			stopping ??= provider
				.shutdown()
				.catch(reportFailure)
				.finally(() => {
					openExportGates.delete(gate);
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

/**
 * Looks the global tracer up for every span. A tracer kept from `trace.getTracer` stays bound to
 * the first provider it sent a span to, so the AI SDK's spans would be lost after a restart.
 */
const currentTracer: Tracer = {
	startSpan: (name, options, parent) => trace.getTracer("gen_ai").startSpan(name, options, parent),
	startActiveSpan: ((...args: Parameters<Tracer["startActiveSpan"]>) => {
		const tracer = trace.getTracer("gen_ai");
		return Reflect.apply(tracer.startActiveSpan, tracer, args);
	}) as Tracer["startActiveSpan"],
};

function warnOnce(onWarning: (code: string) => void): () => void {
	let warned = false;
	return () => {
		if (warned) return;
		warned = true;
		try {
			onWarning(EXPORT_FAILED_CODE);
		} catch {
			// A broken receiver must not turn a lost span into a failed run.
		}
	};
}

/**
 * Passes batches to `inner` while the gate is open. Once closed, a batch is reported as exported
 * without being sent, so the batch processor drops it instead of retrying.
 *
 * A batch `inner` fails to send is reported as exported too, after the warning: the processor would
 * otherwise pass the error, which can name the endpoint and quote the collector's reply, to
 * OpenTelemetry's diagnostic log, and would skip stopping the exporter at shutdown.
 */
function gatedExporter(
	inner: SpanExporter,
	gate: { readonly open: boolean },
	reportFailure: () => void,
): SpanExporter {
	return {
		export(spans, done) {
			// 0 is `ExportResultCode.SUCCESS`; `@opentelemetry/core` is not a direct dependency.
			const settle: typeof done = (result) => {
				if (result.code !== 0) reportFailure();
				done({ code: 0 });
			};
			if (!gate.open) {
				settle({ code: 0 });
				return;
			}
			try {
				inner.export(spans, settle);
			} catch {
				// 1 is `ExportResultCode.FAILED`.
				settle({ code: 1 });
			}
		},
		shutdown: () => inner.shutdown(),
		forceFlush: () => inner.forceFlush?.() ?? Promise.resolve(),
	};
}
