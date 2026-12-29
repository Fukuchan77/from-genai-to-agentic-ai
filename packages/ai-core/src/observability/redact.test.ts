import {
	context,
	type Link,
	SpanKind,
	SpanStatusCode,
	TraceFlags,
	trace,
} from "@opentelemetry/api";
import { emptyResource } from "@opentelemetry/resources";
import {
	BasicTracerProvider,
	InMemorySpanExporter,
	type ReadableSpan,
	SimpleSpanProcessor,
	type SpanProcessor,
} from "@opentelemetry/sdk-trace-node";
import { describe, expect, it } from "vitest";
import { REDACTION_MARKER } from "../helpdesk/credentials";
import { createRedactingProcessor } from "./redact";

// Obviously fake placeholders, assembled so that no secret scanner matches this file.
const SECRET = ["fake", "secret", "value", "0001"].join("-");
const OTHER_SECRET = ["fake", "other", "value", "0002"].join("-");
const API_KEY = ["sk", "fake", "0000000000000000"].join("-");
const PASSWORD_LINE = "パスワードは Fake-Pw-0001 です";

const BODY_KEYS = [
	"gen_ai.input.messages",
	"gen_ai.output.messages",
	"gen_ai.system_instructions",
	"gen_ai.tool.call.arguments",
	"gen_ai.tool.call.result",
	"ai.prompt",
	"ai.prompt.messages",
	"ai.prompt.tools",
	"ai.response.text",
	"ai.response.toolCalls",
	"ai.toolCall.args",
	"ai.toolCall.result",
] as const;

type Options = { secretValues: readonly string[]; recordContent: boolean };

function setup(options: Options) {
	const exporter = new InMemorySpanExporter();
	const processor = createRedactingProcessor(new SimpleSpanProcessor(exporter), options);
	const provider = new BasicTracerProvider({ spanProcessors: [processor] });
	const tracer = provider.getTracer("test");
	return {
		exporter,
		processor,
		emit(
			attributes: Record<string, string | number | boolean | string[]>,
			name = "span",
		): ReadableSpan {
			const span = tracer.startSpan(name, { attributes });
			span.end();
			const finished = exporter.getFinishedSpans().at(-1);
			if (finished === undefined) throw new Error("no span exported");
			return finished;
		},
		tracer,
	};
}

describe("createRedactingProcessor secrets", () => {
	it("removes every configured secret value from every attribute", () => {
		const { emit } = setup({ secretValues: [SECRET, OTHER_SECRET], recordContent: true });
		const span = emit({
			"http.url": `https://example.test/?key=${SECRET}`,
			"custom.note": `a ${SECRET} b ${OTHER_SECRET} c ${SECRET}`,
		});
		expect(span.attributes["http.url"]).toBe(`https://example.test/?key=${REDACTION_MARKER}`);
		expect(span.attributes["custom.note"]).toBe(
			`a ${REDACTION_MARKER} b ${REDACTION_MARKER} c ${REDACTION_MARKER}`,
		);
	});

	it("removes a secret that sits inside a JSON-escaped string", () => {
		const tricky = ['pa"ss', "wo\\rd", "0003"].join("");
		const { emit } = setup({ secretValues: [tricky], recordContent: true });
		const span = emit({ "gen_ai.tool.call.arguments": JSON.stringify({ value: tricky }) });
		expect(String(span.attributes["gen_ai.tool.call.arguments"])).not.toContain("wo\\\\rd");
		expect(String(span.attributes["gen_ai.tool.call.arguments"])).not.toContain(tricky);
		expect(String(span.attributes["gen_ai.tool.call.arguments"])).toContain(REDACTION_MARKER);
	});

	it("ignores an empty secret instead of blanking every value", () => {
		const { emit } = setup({ secretValues: [""], recordContent: true });
		expect(emit({ "custom.note": "keep me" }).attributes["custom.note"]).toBe("keep me");
	});

	it("removes credential shapes even when no secret value is configured", () => {
		const { emit } = setup({ secretValues: [], recordContent: true });
		const span = emit({ "custom.note": `key ${API_KEY} and ${PASSWORD_LINE}` });
		const note = String(span.attributes["custom.note"]);
		expect(note).not.toContain(API_KEY);
		expect(note).not.toContain("Fake-Pw-0001");
		expect(note).toContain(REDACTION_MARKER);
	});

	it("redacts every string inside an array attribute and leaves other types alone", () => {
		const { emit } = setup({ secretValues: [SECRET], recordContent: true });
		const span = emit({
			"custom.list": [`one ${SECRET}`, "two"],
			"custom.count": 3,
			"custom.flag": true,
		});
		expect(span.attributes["custom.list"]).toEqual([`one ${REDACTION_MARKER}`, "two"]);
		expect(span.attributes["custom.count"]).toBe(3);
		expect(span.attributes["custom.flag"]).toBe(true);
	});

	it("redacts event attributes and the status message, where error text lands", () => {
		const { exporter, tracer } = setup({ secretValues: [SECRET], recordContent: true });
		const span = tracer.startSpan("failing");
		span.addEvent("exception", { "exception.message": `bad key ${SECRET}` });
		span.setStatus({ code: SpanStatusCode.ERROR, message: `failed with ${API_KEY}` });
		span.end();
		const finished = exporter.getFinishedSpans()[0];
		expect(finished?.events[0]?.attributes?.["exception.message"]).toBe(
			`bad key ${REDACTION_MARKER}`,
		);
		expect(finished?.status.message).not.toContain(API_KEY);
		expect(finished?.status.code).toBe(SpanStatusCode.ERROR);
	});

	it("keeps the rest of the span intact", () => {
		const { emit } = setup({ secretValues: [SECRET], recordContent: true });
		const span = emit({ "gen_ai.request.model": "model-a" }, "chat");
		expect(span.name).toBe("chat");
		expect(span.attributes["gen_ai.request.model"]).toBe("model-a");
		expect(span.spanContext().traceId).toMatch(/^[0-9a-f]{32}$/);
		expect(span.ended).toBe(true);
	});
});

describe("createRedactingProcessor span structure", () => {
	it("keeps the parent link and a status without a message", async () => {
		const { exporter, tracer } = setup({ secretValues: [], recordContent: false });
		const parent = tracer.startSpan("parent");
		const child = tracer.startSpan("child", {}, trace.setSpan(context.active(), parent));
		child.end();
		parent.end();
		const [first, second] = exporter.getFinishedSpans();
		expect(first?.parentSpanContext?.spanId).toBe(second?.spanContext().spanId);
		expect(second?.parentSpanContext).toBeUndefined();
		expect(first?.status.code).toBe(SpanStatusCode.UNSET);
	});
});

describe("createRedactingProcessor body attributes", () => {
	it.each(BODY_KEYS)("drops %s when content is not recorded", (key) => {
		const { emit } = setup({ secretValues: [], recordContent: false });
		const span = emit({ [key]: "hello", "gen_ai.request.model": "model-a" });
		expect(Object.keys(span.attributes)).not.toContain(key);
		expect(span.attributes["gen_ai.request.model"]).toBe("model-a");
	});

	it.each(BODY_KEYS)("keeps %s but removes the secret when content is recorded", (key) => {
		const { emit } = setup({ secretValues: [SECRET], recordContent: true });
		const span = emit({ [key]: `hello ${SECRET}` });
		expect(span.attributes[key]).toBe(`hello ${REDACTION_MARKER}`);
	});

	it("keeps metadata attributes such as token counts when content is not recorded", () => {
		const { emit } = setup({ secretValues: [], recordContent: false });
		const span = emit({
			"gen_ai.usage.input_tokens": 12,
			"gen_ai.usage.output_tokens": 7,
			"gen_ai.tool.name": "lookup",
			"ai.operationId": "ai.generateText",
		});
		expect(span.attributes["gen_ai.usage.input_tokens"]).toBe(12);
		expect(span.attributes["gen_ai.usage.output_tokens"]).toBe(7);
		expect(span.attributes["gen_ai.tool.name"]).toBe("lookup");
		expect(span.attributes["ai.operationId"]).toBe("ai.generateText");
	});

	it("drops body attributes on every span, not only the first", () => {
		const { emit } = setup({ secretValues: [], recordContent: false });
		emit({ "gen_ai.input.messages": "one" });
		const second = emit({ "gen_ai.output.messages": "two" });
		expect(second.attributes).toEqual({});
	});
});

describe("createRedactingProcessor error text", () => {
	// An error message can quote the prompt or a tool argument, and a stack trace starts with it.
	const QUOTING = "marker-quoted-argument";

	/** A span that failed the way the AI SDK records it: an exception event and an error status. */
	function failedSpan(recordContent: boolean, message: string): ReadableSpan {
		const { exporter, tracer } = setup({ secretValues: [SECRET], recordContent });
		const span = tracer.startSpan("failing");
		span.recordException(new TypeError(message));
		span.setStatus({ code: SpanStatusCode.ERROR, message });
		span.end();
		const finished = exporter.getFinishedSpans()[0];
		if (finished === undefined) throw new Error("no span exported");
		return finished;
	}

	it("drops the status message and keeps the status code when content is not recorded", () => {
		const span = failedSpan(false, QUOTING);
		expect(span.status).toEqual({ code: SpanStatusCode.ERROR });
	});

	it("drops the exception message when content is not recorded", () => {
		const span = failedSpan(false, QUOTING);
		expect(Object.keys(span.events[0]?.attributes ?? {})).not.toContain("exception.message");
	});

	it("drops the stack trace when content is not recorded", () => {
		const span = failedSpan(false, QUOTING);
		expect(Object.keys(span.events[0]?.attributes ?? {})).not.toContain("exception.stacktrace");
	});

	it("keeps the exception event and its type when content is not recorded", () => {
		const span = failedSpan(false, QUOTING);
		expect(span.events.map((event) => [event.name, event.attributes])).toEqual([
			["exception", { "exception.type": "TypeError" }],
		]);
	});

	it("keeps an event for an exception thrown as a bare string, without its text", () => {
		const { exporter, tracer } = setup({ secretValues: [], recordContent: false });
		const span = tracer.startSpan("failing");
		span.recordException(QUOTING);
		span.end();
		const finished = exporter.getFinishedSpans()[0];
		expect(finished?.events.map((event) => [event.name, event.attributes])).toEqual([
			["exception", {}],
		]);
	});

	it.each(["exception.message", "exception.stacktrace", "error.message"])(
		"drops %s from span and event attributes when content is not recorded",
		(key) => {
			const { exporter, tracer } = setup({ secretValues: [], recordContent: false });
			const span = tracer.startSpan("failing", {
				attributes: { [key]: QUOTING, "error.type": "TypeError" },
			});
			span.addEvent("failure", { [key]: QUOTING, "error.type": "TypeError" });
			span.end();
			const finished = exporter.getFinishedSpans()[0];
			expect(finished?.attributes).toEqual({ "error.type": "TypeError" });
			expect(finished?.events[0]?.attributes).toEqual({ "error.type": "TypeError" });
		},
	);

	it("keeps the error text, secrets removed, when content is recorded", () => {
		const span = failedSpan(true, `${QUOTING} ${SECRET}`);
		const redacted = `${QUOTING} ${REDACTION_MARKER}`;
		expect(span.status).toEqual({ code: SpanStatusCode.ERROR, message: redacted });
		expect(span.events[0]?.attributes?.["exception.type"]).toBe("TypeError");
		expect(span.events[0]?.attributes?.["exception.message"]).toBe(redacted);
		const stack = String(span.events[0]?.attributes?.["exception.stacktrace"]);
		expect(stack).toContain(redacted);
		expect(stack).not.toContain(SECRET);
	});
});

describe("createRedactingProcessor names and links", () => {
	const LINKED = {
		traceId: "0af7651916cd43dd8448eb211c80319c",
		spanId: "b7ad6b7169203331",
		traceFlags: TraceFlags.SAMPLED,
	};
	const LEAKY = `call ${SECRET} with ${API_KEY}`;
	const CLEANED = `call ${REDACTION_MARKER} with ${REDACTION_MARKER}`;

	/** A finished span as any producer may hand it over: events and links may lack attributes. */
	function handBuiltSpan(parts: Partial<ReadableSpan>): ReadableSpan {
		return {
			name: "span",
			kind: SpanKind.INTERNAL,
			spanContext: () => ({ ...LINKED, spanId: "00f067aa0ba902b7" }),
			startTime: [1, 0],
			endTime: [2, 0],
			duration: [1, 0],
			ended: true,
			status: { code: SpanStatusCode.UNSET },
			attributes: {},
			links: [],
			events: [],
			resource: emptyResource(),
			instrumentationScope: { name: "test" },
			droppedAttributesCount: 0,
			droppedEventsCount: 0,
			droppedLinksCount: 0,
			...parts,
		};
	}

	/** Hands a span to the processor and returns what reaches the next one. */
	function redacted(span: ReadableSpan, recordContent: boolean): ReadableSpan {
		const exporter = new InMemorySpanExporter();
		const processor = createRedactingProcessor(new SimpleSpanProcessor(exporter), {
			secretValues: [SECRET],
			recordContent,
		});
		processor.onEnd(span);
		const finished = exporter.getFinishedSpans()[0];
		if (finished === undefined) throw new Error("no span exported");
		return finished;
	}

	describe.each([true, false])("with recordContent %s", (recordContent) => {
		it("removes secrets from the span name", () => {
			const { emit } = setup({ secretValues: [SECRET], recordContent });
			expect(emit({}, LEAKY).name).toBe(CLEANED);
		});

		it("removes secrets from event names", () => {
			const { exporter, tracer } = setup({ secretValues: [SECRET], recordContent });
			const span = tracer.startSpan("span");
			span.addEvent(LEAKY, { "custom.attempt": 1 });
			span.end();
			const event = exporter.getFinishedSpans()[0]?.events[0];
			expect(event?.name).toBe(CLEANED);
			expect(event?.attributes).toEqual({ "custom.attempt": 1 });
		});

		it("removes secrets from the name of an event that has no attributes", () => {
			const span = handBuiltSpan({ events: [{ name: LEAKY, time: [1, 5] }] });
			expect(redacted(span, recordContent).events).toStrictEqual([{ name: CLEANED, time: [1, 5] }]);
		});

		it("removes secrets from link attributes", () => {
			const { exporter, tracer } = setup({ secretValues: [SECRET], recordContent });
			const span = tracer.startSpan("span", {
				links: [
					{
						context: LINKED,
						attributes: {
							"custom.note": `a ${SECRET} b`,
							"custom.list": [`key ${API_KEY}`, "two"],
							"custom.count": 2,
						},
					},
				],
			});
			span.end();
			expect(exporter.getFinishedSpans()[0]?.links[0]?.attributes).toEqual({
				"custom.note": `a ${REDACTION_MARKER} b`,
				"custom.list": [`key ${REDACTION_MARKER}`, "two"],
				"custom.count": 2,
			});
		});
	});

	const BODY_AND_ERROR_KEYS = [
		...BODY_KEYS,
		"exception.message",
		"exception.stacktrace",
		"error.message",
	];

	it.each(BODY_AND_ERROR_KEYS)("drops %s from a link when content is not recorded", (key) => {
		const link: Link = { context: LINKED, attributes: { [key]: "hello", "error.type": "E" } };
		const span = handBuiltSpan({ links: [link] });
		expect(redacted(span, false).links[0]?.attributes).toEqual({ "error.type": "E" });
	});

	it.each(BODY_AND_ERROR_KEYS)("keeps %s on a link when content is recorded", (key) => {
		const link: Link = { context: LINKED, attributes: { [key]: `hello ${SECRET}` } };
		const span = handBuiltSpan({ links: [link] });
		expect(redacted(span, true).links[0]?.attributes).toEqual({
			[key]: `hello ${REDACTION_MARKER}`,
		});
	});

	it("keeps link targets, event times, every count and names that hold no secret", () => {
		const span = handBuiltSpan({
			name: "execute_tool searchKnowledgeBase",
			links: [
				{ context: LINKED, attributes: { "custom.step": 1 }, droppedAttributesCount: 4 },
				{ context: { ...LINKED, spanId: "1111111111111111" } },
			],
			events: [
				{
					name: "exception",
					time: [1, 7],
					attributes: { "exception.type": "E" },
					droppedAttributesCount: 5,
				},
				{ name: "", time: [1, 9] },
			],
			droppedAttributesCount: 1,
			droppedEventsCount: 2,
			droppedLinksCount: 3,
		});
		const result = redacted(span, false);
		expect(result.name).toBe(span.name);
		expect(result.spanContext()).toEqual(span.spanContext());
		expect(result.links).toStrictEqual(span.links);
		expect(result.events).toStrictEqual(span.events);
		expect(result.droppedAttributesCount).toBe(1);
		expect(result.droppedEventsCount).toBe(2);
		expect(result.droppedLinksCount).toBe(3);
	});

	it("leaves the name, events and links of the original span as they were", () => {
		const exporter = new InMemorySpanExporter();
		const originals = new InMemorySpanExporter();
		const provider = new BasicTracerProvider({
			spanProcessors: [
				createRedactingProcessor(new SimpleSpanProcessor(exporter), {
					secretValues: [SECRET],
					recordContent: false,
				}),
				// Gets the same span object after the redacting processor has seen it.
				new SimpleSpanProcessor(originals),
			],
		});
		const attributes = { "custom.note": SECRET, "gen_ai.input.messages": "hello" };
		const span = provider.getTracer("test").startSpan(SECRET, {
			links: [{ context: LINKED, attributes }],
		});
		span.addEvent(SECRET, attributes);
		span.end();

		const original = originals.getFinishedSpans()[0];
		expect(original?.name).toBe(SECRET);
		expect(original?.links[0]?.attributes).toEqual(attributes);
		expect(original?.events[0]?.name).toBe(SECRET);
		expect(original?.events[0]?.attributes).toEqual(attributes);
		expect(exporter.getFinishedSpans()[0]?.links[0]?.attributes).toEqual({
			"custom.note": REDACTION_MARKER,
		});
	});
});

describe("createRedactingProcessor delegation", () => {
	it("forwards start, flush and shutdown to the next processor", async () => {
		const calls: string[] = [];
		const next: SpanProcessor = {
			onStart: () => calls.push("start"),
			onEnd: () => calls.push("end"),
			forceFlush: async () => {
				calls.push("flush");
			},
			shutdown: async () => {
				calls.push("shutdown");
			},
		};
		const processor = createRedactingProcessor(next, { secretValues: [], recordContent: true });
		const provider = new BasicTracerProvider({ spanProcessors: [processor] });
		provider.getTracer("t").startSpan("s").end();
		await processor.forceFlush();
		await processor.shutdown();
		expect(calls).toEqual(["start", "end", "flush", "shutdown"]);
	});
});
