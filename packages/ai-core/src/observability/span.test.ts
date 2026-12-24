import {
	context,
	propagation,
	ROOT_CONTEXT,
	type SpanContext,
	SpanStatusCode,
	trace,
} from "@opentelemetry/api";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-node";
import { generateText } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildToolSet } from "../aci/tool-set";
import { type AgentRunSummary, createGuardedAgent } from "../agents/guarded-agent";
import { defineSystemPrompt } from "../context/system-prompt";
import { createFakeClock } from "../ports/clock";
import { createTextStreamModel } from "../testing/mock-models";
import { createTracingObserver, withRunSpan, withSpan } from "./span";
import { startTracing, type TracingHandle } from "./tracing";

let handle: TracingHandle | undefined;

/** Starts tracing into memory; `finish` stops it and returns every span that was sent. */
function trackSpans(): { finish(): Promise<readonly ReadableSpan[]> } {
	const spans: ReadableSpan[] = [];
	const exporter: SpanExporter = {
		export(batch, done) {
			spans.push(...batch);
			done({ code: 0 });
		},
		shutdown: () => Promise.resolve(),
	};
	const started = startTracing(
		{
			enabled: true,
			url: "http://trace.example.test/v1/traces",
			headers: {},
			recordContent: true,
			serviceName: "unit-test-service",
			secretValues: [],
		},
		{ exporter },
	);
	handle = started;
	return {
		finish: async () => {
			await started.shutdown();
			return spans;
		},
	};
}

function spanNamed(spans: readonly ReadableSpan[], name: string): ReadableSpan {
	const found = spans.filter((span) => span.name === name);
	expect(found).toHaveLength(1);
	return found[0] as ReadableSpan;
}

function expectChildOf(child: ReadableSpan, parent: ReadableSpan): void {
	expect(child.spanContext().traceId).toBe(parent.spanContext().traceId);
	expect(child.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
}

function traceParentOf({ traceId, spanId }: SpanContext): string {
	return `00-${traceId}-${spanId}-01`;
}

const REMOTE_TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const REMOTE_SPAN_ID = "b7ad6b7169203331";
const REMOTE_PARENT = `00-${REMOTE_TRACE_ID}-${REMOTE_SPAN_ID}-01`;

const SUMMARY: AgentRunSummary = {
	stopReason: "token-budget",
	steps: 3,
	totalTokens: { input: 120, output: 30, cacheRead: 40, reasoning: 5 },
	elapsedMs: 1_500,
	toolsCalled: ["lookup"],
	error: undefined,
};

const SUMMARY_ATTRIBUTES = {
	"agent.run.stop_reason": "token-budget",
	"agent.run.steps": 3,
	"agent.run.tokens.input": 120,
	"agent.run.tokens.output": 30,
	"agent.run.tokens.cache_read": 40,
	"agent.run.tokens.reasoning": 5,
	"agent.run.elapsed_ms": 1_500,
};

afterEach(async () => {
	await handle?.shutdown();
	handle = undefined;
	propagation.disable();
});

describe("withSpan", () => {
	it("makes the AI SDK's spans and nested spans its children and returns the result", async () => {
		const tracked = trackSpans();

		const result = await withSpan("outer", { stage: "plan", items: 2, dry: false }, () =>
			withSpan("inner", {}, async () => {
				const { text } = await generateText({ model: createTextStreamModel("hi"), prompt: "q" });
				return text;
			}),
		);
		const spans = await tracked.finish();

		const outer = spanNamed(spans, "outer");
		const inner = spanNamed(spans, "inner");
		expect(result).toBe("hi");
		expect(outer.parentSpanContext).toBeUndefined();
		expect(outer.attributes).toEqual({ stage: "plan", items: 2, dry: false });
		expect(outer.status.code).toBe(SpanStatusCode.UNSET);
		expectChildOf(inner, outer);
		expectChildOf(spanNamed(spans, "invoke_agent mock-model-id"), inner);
		expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(1);
	});

	it("keeps concurrent siblings under the same parent", async () => {
		const tracked = trackSpans();

		await withSpan("parent", {}, () =>
			Promise.all(["a", "b"].map((name) => withSpan(name, {}, async () => name))),
		);
		const spans = await tracked.finish();

		expectChildOf(spanNamed(spans, "a"), spanNamed(spans, "parent"));
		expectChildOf(spanNamed(spans, "b"), spanNamed(spans, "parent"));
	});

	it("records an exception, ends the span and rethrows the same error", async () => {
		const tracked = trackSpans();
		const failure = new TypeError("step broke");

		await expect(withSpan("failing", {}, () => Promise.reject(failure))).rejects.toBe(failure);
		const span = spanNamed(await tracked.finish(), "failing");

		expect(span.status).toEqual({ code: SpanStatusCode.ERROR, message: "step broke" });
		expect(span.events).toHaveLength(1);
		expect(span.events[0]?.attributes).toMatchObject({
			"exception.type": "TypeError",
			"exception.message": "step broke",
		});
	});

	it("handles a function that throws before it returns a promise", async () => {
		const tracked = trackSpans();
		const failure = new Error("early");

		await expect(
			withSpan("failing", {}, () => {
				throw failure;
			}),
		).rejects.toBe(failure);

		expect(spanNamed(await tracked.finish(), "failing").status.code).toBe(SpanStatusCode.ERROR);
	});

	it.each([
		{ thrown: "plain text", type: "string", message: "plain text" },
		{ thrown: undefined, type: "undefined", message: undefined },
		{ thrown: { detail: "x" }, type: "object", message: undefined },
	])("records a thrown $type that is not an Error", async ({ thrown, type, message }) => {
		const tracked = trackSpans();

		await expect(withSpan("failing", {}, () => Promise.reject(thrown))).rejects.toBe(thrown);
		const span = spanNamed(await tracked.finish(), "failing");

		expect(span.status.code).toBe(SpanStatusCode.ERROR);
		expect(span.events[0]?.attributes?.["exception.type"]).toBe(type);
		expect(span.events[0]?.attributes?.["exception.message"]).toBe(message);
	});

	it("only runs the function while no provider is registered", async () => {
		const failure = new Error("own failure");
		const fn = vi.fn(async () => "result");

		await expect(withSpan("untraced", { stage: "plan" }, fn)).resolves.toBe("result");
		await expect(withSpan("untraced", {}, () => Promise.reject(failure))).rejects.toBe(failure);

		expect(fn).toHaveBeenCalledTimes(1);
	});
});

describe("withRunSpan", () => {
	it("starts a trace of its own that carries the run id as the session", async () => {
		const tracked = trackSpans();

		const result = await withSpan("request", {}, () =>
			withRunSpan("run", { runId: "run-1" }, () => withSpan("step", {}, async () => "result")),
		);
		const spans = await tracked.finish();

		const run = spanNamed(spans, "run");
		expect(result).toBe("result");
		expect(run.attributes["langfuse.session.id"]).toBe("run-1");
		// One run is one trace, even when the caller is itself traced.
		expect(run.parentSpanContext).toBeUndefined();
		expect(run.spanContext().traceId).not.toBe(spanNamed(spans, "request").spanContext().traceId);
		expectChildOf(spanNamed(spans, "step"), run);
	});

	it("hands the function its own traceparent, from which a later span continues the trace", async () => {
		const tracked = trackSpans();

		const first = await withRunSpan("start", { runId: "run-1" }, async (own) => own);
		const second = await withRunSpan(
			"resume",
			{ runId: "run-1", traceParent: first },
			async (own) => own,
		);
		const spans = await tracked.finish();

		const start = spanNamed(spans, "start");
		const resume = spanNamed(spans, "resume");
		expect(first).toBe(traceParentOf(start.spanContext()));
		expect(second).toBe(traceParentOf(resume.spanContext()));
		expectChildOf(resume, start);
		expect(resume.attributes["langfuse.session.id"]).toBe("run-1");
	});

	it("continues a trace that another process started, not the caller's", async () => {
		const tracked = trackSpans();

		await withSpan("request", {}, () =>
			withRunSpan("resume", { runId: "run-1", traceParent: REMOTE_PARENT }, async () => {}),
		);
		const resume = spanNamed(await tracked.finish(), "resume");

		expect(resume.spanContext().traceId).toBe(REMOTE_TRACE_ID);
		expect(resume.parentSpanContext?.spanId).toBe(REMOTE_SPAN_ID);
	});

	it.each(["", "garbage", `00-${"0".repeat(32)}-${REMOTE_SPAN_ID}-01`])(
		"starts a new trace when the stored parent is unusable: %j",
		async (traceParent) => {
			const tracked = trackSpans();

			const own = await withRunSpan("run", { runId: "run-1", traceParent }, async (value) => value);
			const run = spanNamed(await tracked.finish(), "run");

			expect(run.parentSpanContext).toBeUndefined();
			expect(own).toBe(traceParentOf(run.spanContext()));
		},
	);

	it("records an exception and rethrows the same error", async () => {
		const tracked = trackSpans();
		const failure = new Error("run broke");

		await expect(
			withRunSpan("run", { runId: "run-1" }, () => Promise.reject(failure)),
		).rejects.toBe(failure);
		const run = spanNamed(await tracked.finish(), "run");

		expect(run.status.code).toBe(SpanStatusCode.ERROR);
		expect(run.events[0]?.attributes?.["exception.message"]).toBe("run broke");
	});

	it("passes no traceparent while no provider is registered", async () => {
		const fn = vi.fn(async (own: string | undefined) => ({ own }));

		await expect(withRunSpan("run", { runId: "run-1" }, fn)).resolves.toEqual({ own: undefined });
		await expect(
			withRunSpan("run", { runId: "run-1", traceParent: REMOTE_PARENT }, fn),
		).resolves.toEqual({ own: undefined });
	});

	it("passes no traceparent after tracing has stopped", async () => {
		await trackSpans().finish();

		const own = await withRunSpan(
			"run",
			{ runId: "run-1", traceParent: REMOTE_PARENT },
			async (value) => value,
		);

		expect(own).toBeUndefined();
	});
});

describe("createTracingObserver", () => {
	it("puts the run's outcome on the run span, not on the span that is active", async () => {
		const tracked = trackSpans();
		// Made before the run, as an observer shared by several runs is.
		const observer = createTracingObserver();

		await withRunSpan("run", { runId: "run-1" }, () =>
			withSpan("step", {}, async () => observer.onRunEnd(SUMMARY)),
		);
		const spans = await tracked.finish();

		expect(spanNamed(spans, "run").attributes).toEqual({
			"langfuse.session.id": "run-1",
			...SUMMARY_ATTRIBUTES,
		});
		expect(spanNamed(spans, "step").attributes).toEqual({});
	});

	it("finds the run it was made in when the run is ended from elsewhere", async () => {
		const tracked = trackSpans();

		await withRunSpan("run", { runId: "run-1" }, async () => {
			const observer = createTracingObserver();
			// An abort reaches the agent in the context of whoever aborted.
			context.with(ROOT_CONTEXT, () => observer.onRunEnd(SUMMARY));
		});

		expect(spanNamed(await tracked.finish(), "run").attributes).toMatchObject(SUMMARY_ATTRIBUTES);
	});

	it("marks the run span as failed, without error text, when the run ended in an error", async () => {
		const tracked = trackSpans();

		// A failed guarded run reports through its summary and throws nothing.
		await withRunSpan("run", { runId: "run-1" }, async () =>
			createTracingObserver().onRunEnd({
				...SUMMARY,
				stopReason: "error",
				error: { code: "provider-unavailable", message: "fixed learner text" },
			}),
		);
		const run = spanNamed(await tracked.finish(), "run");

		expect(run.status).toEqual({ code: SpanStatusCode.ERROR });
		expect(run.events).toEqual([]);
		expect(run.attributes).toEqual({
			"langfuse.session.id": "run-1",
			...SUMMARY_ATTRIBUTES,
			"agent.run.stop_reason": "error",
		});
	});

	it.each(["completed", "step-limit", "token-budget", "aborted", "timeout"] as const)(
		"does not mark the run span as failed when the run stopped with %s",
		async (stopReason) => {
			const tracked = trackSpans();

			await withRunSpan("run", { runId: "run-1" }, async () =>
				createTracingObserver().onRunEnd({ ...SUMMARY, stopReason }),
			);

			expect(spanNamed(await tracked.finish(), "run").status.code).toBe(SpanStatusCode.UNSET);
		},
	);

	it("leaves a span that belongs to no run alone", async () => {
		const tracked = trackSpans();

		await withSpan("step", {}, async () => createTracingObserver().onRunEnd(SUMMARY));

		expect(spanNamed(await tracked.finish(), "step").attributes).toEqual({});
	});

	it("does nothing while no provider is registered", async () => {
		await expect(
			withRunSpan("run", { runId: "run-1" }, async () => createTracingObserver().onRunEnd(SUMMARY)),
		).resolves.toBeUndefined();
		expect(trace.getActiveSpan()).toBeUndefined();
	});

	it("reports a guarded run whose spans are under the run span", async () => {
		const tracked = trackSpans();
		const clock = createFakeClock();

		const summary = await withRunSpan("run", { runId: "run-1" }, async () => {
			const guarded = createGuardedAgent({
				model: createTextStreamModel("done"),
				instructions: defineSystemPrompt({
					id: "span-test-agent",
					version: "1.0.0",
					goal: "Answer the learner's question.",
					boundaries: ["Do not guess."],
					priorities: ["Correctness comes before brevity."],
				}).render(),
				tools: buildToolSet([], {}, { clock, toolTimeoutMs: 1_000 }).tools,
				limits: {
					maxSteps: 2,
					maxTotalTokens: 10_000,
					maxDurationMs: 60_000,
					toolTimeoutMs: 1_000,
				},
				clock,
				signal: new AbortController().signal,
				observers: [createTracingObserver()],
			});
			const result = await guarded.agent.stream({ prompt: "Hello." });
			await result.consumeStream();
			return guarded.done;
		});
		const spans = await tracked.finish();

		const run = spanNamed(spans, "run");
		expect(run.attributes).toMatchObject({
			"agent.run.stop_reason": "completed",
			"agent.run.steps": 1,
			"agent.run.tokens.input": summary.totalTokens.input,
			"agent.run.tokens.output": summary.totalTokens.output,
		});
		expectChildOf(spanNamed(spans, "invoke_agent mock-model-id"), run);
	});
});
