import type { Attributes, AttributeValue } from "@opentelemetry/api";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace-node";
import { REDACTION_MARKER, redactCredentialShapes } from "../helpdesk/credentials";

/** What the processor removes. The tracing config satisfies this shape. */
export type RedactionOptions = {
	/** Exact values (API keys, tokens) that must never reach the exporter. */
	readonly secretValues: readonly string[];
	/** When false, prompt, response and tool-call bodies are dropped from every span. */
	readonly recordContent: boolean;
};

// Body attributes of the current `gen_ai.*` conventions.
const BODY_KEYS: ReadonlySet<string> = new Set([
	"gen_ai.input.messages",
	"gen_ai.output.messages",
	"gen_ai.system_instructions",
	"gen_ai.tool.call.arguments",
	"gen_ai.tool.call.result",
	"ai.toolCall.args",
	"ai.toolCall.result",
]);

// Body attributes of the legacy `ai.*` format, matched by prefix because the SDK adds suffixes
// (`ai.prompt.messages`, `ai.response.text`, `ai.response.toolCalls`, ...).
const BODY_PREFIXES: readonly string[] = ["ai.prompt", "ai.response."];

function isBodyAttribute(key: string): boolean {
	return BODY_KEYS.has(key) || BODY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Builds the text scrubber. A secret is matched both as written and as it appears inside a JSON
 * string literal (escaped quotes and backslashes), because tool arguments are recorded as JSON.
 * Longer secrets go first so that one that contains another is removed whole.
 */
function createScrubber(secretValues: readonly string[]): (text: string) => string {
	const needles = new Set<string>();
	for (const secret of secretValues) {
		if (secret.length === 0) continue;
		needles.add(secret);
		needles.add(JSON.stringify(secret).slice(1, -1));
	}
	const ordered = [...needles].sort((a, b) => b.length - a.length);

	return (text) => {
		let result = text;
		for (const needle of ordered) result = result.split(needle).join(REDACTION_MARKER);
		return redactCredentialShapes(result);
	};
}

function scrubValue(value: AttributeValue, scrub: (text: string) => string): AttributeValue {
	if (typeof value === "string") return scrub(value);
	if (Array.isArray(value)) {
		return value.map((item) => (typeof item === "string" ? scrub(item) : item)) as AttributeValue;
	}
	return value;
}

function scrubAttributes(
	attributes: Attributes,
	scrub: (text: string) => string,
	dropBodies: boolean,
): Attributes {
	const result: Attributes = {};
	for (const [key, value] of Object.entries(attributes)) {
		if (value === undefined) continue;
		if (dropBodies && isBodyAttribute(key)) continue;
		result[key] = scrubValue(value, scrub);
	}
	return result;
}

/**
 * Wraps a span processor so that every finished span reaches it without secrets: configured
 * secret values and credential shapes are removed from attributes, event attributes and the status
 * message, and with `recordContent: false` the body attributes are dropped as well. The rule is on
 * the processor, not on each call site, so spans from any AI SDK call are covered.
 */
export function createRedactingProcessor(
	next: SpanProcessor,
	options: RedactionOptions,
): SpanProcessor {
	const scrub = createScrubber(options.secretValues);
	const dropBodies = !options.recordContent;

	return {
		onStart: (span, parentContext) => next.onStart(span, parentContext),
		onEnd: (span) => next.onEnd(redactSpan(span, scrub, dropBodies)),
		forceFlush: () => next.forceFlush(),
		shutdown: () => next.shutdown(),
	};
}

function redactSpan(
	span: ReadableSpan,
	scrub: (text: string) => string,
	dropBodies: boolean,
): ReadableSpan {
	// An explicit object, not a spread: a span is a class instance whose fields sit behind getters.
	return {
		name: span.name,
		kind: span.kind,
		spanContext: () => span.spanContext(),
		...(span.parentSpanContext === undefined ? {} : { parentSpanContext: span.parentSpanContext }),
		startTime: span.startTime,
		endTime: span.endTime,
		status:
			span.status.message === undefined
				? span.status
				: { ...span.status, message: scrub(span.status.message) },
		attributes: scrubAttributes(span.attributes, scrub, dropBodies),
		links: span.links,
		events: span.events.map((event) =>
			event.attributes === undefined
				? event
				: { ...event, attributes: scrubAttributes(event.attributes, scrub, dropBodies) },
		),
		duration: span.duration,
		ended: span.ended,
		resource: span.resource,
		instrumentationScope: span.instrumentationScope,
		droppedAttributesCount: span.droppedAttributesCount,
		droppedEventsCount: span.droppedEventsCount,
		droppedLinksCount: span.droppedLinksCount,
	};
}
