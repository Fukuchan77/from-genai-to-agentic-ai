import {
	type Attributes,
	type Context,
	context,
	createContextKey,
	type Exception,
	propagation,
	ROOT_CONTEXT,
	type Span,
	SpanStatusCode,
	trace,
} from "@opentelemetry/api";
import type { RunObserver } from "../agents/guarded-agent";
// Types only: the safety modules import this one, so nothing of theirs is loaded from here.
import type { ExternalContentKind } from "../agents/observer";
import type { InjectionFinding } from "../safety/injection-patterns";

const TRACER_NAME = "@platform/ai-core";
const TRACE_PARENT = "traceparent";
/** Groups the traces of one run in Langfuse; any other collector sees a plain attribute. */
const SESSION_ID = "langfuse.session.id";
const INJECTION_EVENT = "safety.injection_detected";
/** The longest origin name a detection writes on a span, in UTF-16 code units. */
export const MAX_SPAN_SOURCE_LENGTH = 128;
// An over-long origin is left out, not cut: secrets are removed by exact match at export, so a cut
// through one would send its head.
const SOURCE_OMITTED = "[omitted: too long]";
// Set by `withRunSpan`, because the active span inside a run is usually one of its steps.
const RUN_SPAN = createContextKey("@platform/ai-core run span");

/**
 * Runs `fn` inside a span: the AI SDK calls and spans it makes become children. An exception is
 * recorded on the span and rethrown unchanged. While no provider is registered only `fn` runs.
 *
 * The name must be fixed text, and no attribute value may hold a prompt, a tool argument or an
 * output. Neither is recognised as body text before export, so it would be sent even when content
 * recording is off. Pass identifiers, counts and closed codes; the AI SDK's own spans carry the
 * bodies under keys that the content setting controls.
 */
export function withSpan<T>(
	name: string,
	attributes: Readonly<Record<string, string | number | boolean>>,
	fn: () => Promise<T>,
): Promise<T> {
	const parent = context.active();
	const span = startSpan(name, attributes, parent);
	return runInSpan(span, trace.setSpan(parent, span), fn);
}

export type RunSpanOptions = {
	readonly runId: string;
	/**
	 * The W3C traceparent an earlier part of the run was given. The span continues that trace; a
	 * value that cannot be read starts a new one.
	 */
	readonly traceParent?: string | undefined;
};

/**
 * Runs `fn` inside the root span of an agent run. The run gets a trace of its own even when the
 * caller is traced, so that a collector shows one run as one trace. `fn` receives the span's W3C
 * traceparent, to be kept by a run that stops and is resumed later; it is `undefined` while no
 * provider is registered. Naming and exceptions are as for `withSpan`.
 */
export function withRunSpan<T>(
	name: string,
	options: RunSpanOptions,
	fn: (traceParent: string | undefined) => Promise<T>,
): Promise<T> {
	const parent =
		options.traceParent === undefined
			? ROOT_CONTEXT
			: propagation.extract(ROOT_CONTEXT, { [TRACE_PARENT]: options.traceParent });
	const span = startSpan(name, { [SESSION_ID]: options.runId }, parent);
	const active = trace.setSpan(context.active(), span).setValue(RUN_SPAN, span);
	const own = traceParentOf(span, parent);
	return runInSpan(span, active, () => fn(own));
}

/**
 * Writes a run's outcome (stop reason, steps, tokens, elapsed time) on its `withRunSpan` span: the
 * one the observer was made in, or else the one active when the run ends. Prefer to make it inside
 * the run, because an abort ends the run in the context of whoever aborted. A run that stopped with
 * `error` also marks the span as failed. Without a run span it does nothing.
 */
export function createTracingObserver(): RunObserver {
	const madeIn = runSpanOf(context.active());
	return {
		onRunEnd({ stopReason, steps, totalTokens, elapsedMs }) {
			// Not `gen_ai.usage.*`: a collector would add these totals to those of the model calls.
			const span = madeIn ?? runSpanOf(context.active());
			span?.setAttributes({
				"agent.run.stop_reason": stopReason,
				"agent.run.steps": steps,
				"agent.run.tokens.input": totalTokens.input,
				"agent.run.tokens.output": totalTokens.output,
				"agent.run.tokens.cache_read": totalTokens.cacheRead,
				"agent.run.tokens.reasoning": totalTokens.reasoning,
				"agent.run.elapsed_ms": elapsedMs,
			});
			// A failed run settles without throwing, so `withRunSpan` does not see the failure.
			if (stopReason === "error") span?.setStatus({ code: SpanStatusCode.ERROR });
		},
	};
}

/**
 * Leaves on the running span that injection phrasing was found in content a run took in: the kinds
 * found, the kind and origin of the content, and whether it was replayed rather than fetched by this
 * run, so that a later turn does not read as a new detection. The excerpts are the outside text's
 * own words, so they are not written. The record exists only where a span is recording at the time of the call;
 * otherwise, and with no findings, nothing happens. It never throws.
 */
export function recordInjectionDetection(detection: {
	readonly kind: ExternalContentKind;
	readonly source: string;
	readonly findings: readonly InjectionFinding[];
	readonly replayed?: boolean | undefined;
}): void {
	const { kind, source, findings, replayed } = detection;
	if (findings.length === 0) return;
	try {
		const span = trace.getActiveSpan();
		if (span?.isRecording() !== true) return;
		span.addEvent(INJECTION_EVENT, {
			"safety.injection.kinds": findings.map((finding) => finding.kind),
			"safety.content.kind": kind,
			"safety.content.source": source.length > MAX_SPAN_SOURCE_LENGTH ? SOURCE_OMITTED : source,
			"safety.content.replayed": replayed === true,
		});
	} catch {
		// A side record: losing it must not stop the content being taken in or the learner's warning.
	}
}

function runSpanOf(from: Context): Span | undefined {
	return from.getValue(RUN_SPAN) as Span | undefined;
}

// The tracer is looked up for every span: a kept one stays bound to the first provider it used.
function startSpan(name: string, attributes: Attributes, parent: Context): Span {
	return trace.getTracer(TRACER_NAME).startSpan(name, { attributes }, parent);
}

async function runInSpan<T>(span: Span, active: Context, fn: () => Promise<T>): Promise<T> {
	try {
		return await context.with(active, fn);
	} catch (error) {
		recordFailure(span, error);
		throw error;
	} finally {
		span.end();
	}
}

function recordFailure(span: Span, error: unknown): void {
	if (error instanceof Error) {
		span.recordException(error);
		span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
		return;
	}
	const exception: Exception =
		typeof error === "string" ? { name: typeof error, message: error } : { name: typeof error };
	span.recordException(exception);
	span.setStatus({ code: SpanStatusCode.ERROR });
}

/**
 * Without a provider the API returns a span that repeats its parent's identity, so a span that has
 * the parent's id is not one of its own.
 */
function traceParentOf(span: Span, parent: Context): string | undefined {
	if (span.spanContext().spanId === trace.getSpanContext(parent)?.spanId) return undefined;
	const carrier: Record<string, string> = {};
	propagation.inject(trace.setSpan(ROOT_CONTEXT, span), carrier);
	return carrier[TRACE_PARENT];
}
