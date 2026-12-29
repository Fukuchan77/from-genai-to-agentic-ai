import type { Attributes, AttributeValue, SpanStatus } from "@opentelemetry/api";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace-node";
import { REDACTION_MARKER, redactCredentialShapes } from "../helpdesk/credentials";

/** What the processor removes. The tracing config satisfies this shape. */
export type RedactionOptions = {
	/** Exact values (API keys, tokens) that must never reach the exporter. */
	readonly secretValues: readonly string[];
	/** When false, prompt, response, tool-call and error text are dropped from every span. */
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

// Error text can quote a prompt or a tool argument, so it is a body too; a stack trace starts with
// the message. `exception.type` and `error.type` stay, to tell what failed.
const ERROR_TEXT_KEYS: ReadonlySet<string> = new Set([
	"exception.message",
	"exception.stacktrace",
	"error.message",
]);

// Body attributes of the legacy `ai.*` format, matched by prefix because the SDK adds suffixes
// (`ai.prompt.messages`, `ai.response.text`, `ai.response.toolCalls`, ...).
const BODY_PREFIXES: readonly string[] = ["ai.prompt", "ai.response."];

function isBodyAttribute(key: string): boolean {
	return (
		BODY_KEYS.has(key) ||
		ERROR_TEXT_KEYS.has(key) ||
		BODY_PREFIXES.some((prefix) => key.startsWith(prefix))
	);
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

/** The status message is error text; the code is kept either way. */
function redactStatus(
	status: SpanStatus,
	scrub: (text: string) => string,
	dropBodies: boolean,
): SpanStatus {
	if (status.message === undefined) return status;
	if (dropBodies) return { code: status.code };
	return { code: status.code, message: scrub(status.message) };
}

/**
 * Wraps a span processor so that every finished span reaches it without secrets: configured
 * secret values and credential shapes are removed from the span name, event names, the attributes
 * of the span, its events and its links, and the status message. With `recordContent: false` the
 * body attributes and the error text are dropped as well. The rule is on the processor, not on each
 * call site, so spans from any AI SDK call are covered.
 *
 * Free text in a name cannot be told apart from a safe name, so it passes through: callers must not
 * put free text (a prompt, a tool argument, an error message) in span or event names.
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

/** A copy of an event or a link with its attributes redacted; the span's own stays as it was. */
function redactCarrier<T extends { attributes?: Attributes }>(
	carrier: T,
	scrub: (text: string) => string,
	dropBodies: boolean,
): T {
	if (carrier.attributes === undefined) return carrier;
	return { ...carrier, attributes: scrubAttributes(carrier.attributes, scrub, dropBodies) };
}

function redactSpan(
	span: ReadableSpan,
	scrub: (text: string) => string,
	dropBodies: boolean,
): ReadableSpan {
	// An explicit object, not a spread: a span is a class instance whose fields sit behind getters.
	return {
		name: scrub(span.name),
		kind: span.kind,
		spanContext: () => span.spanContext(),
		...(span.parentSpanContext === undefined ? {} : { parentSpanContext: span.parentSpanContext }),
		startTime: span.startTime,
		endTime: span.endTime,
		status: redactStatus(span.status, scrub, dropBodies),
		attributes: scrubAttributes(span.attributes, scrub, dropBodies),
		links: span.links.map((link) => redactCarrier(link, scrub, dropBodies)),
		events: span.events.map((event) => ({
			...redactCarrier(event, scrub, dropBodies),
			name: scrub(event.name),
		})),
		duration: span.duration,
		ended: span.ended,
		resource: span.resource,
		instrumentationScope: span.instrumentationScope,
		droppedAttributesCount: span.droppedAttributesCount,
		droppedEventsCount: span.droppedEventsCount,
		droppedLinksCount: span.droppedLinksCount,
	};
}
