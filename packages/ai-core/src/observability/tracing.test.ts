import { OpenTelemetry } from "@ai-sdk/otel";
import {
	context,
	DiagLogLevel,
	diag,
	propagation,
	SpanStatusCode,
	trace,
} from "@opentelemetry/api";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-node";
import { APICallError, generateText, simulateReadableStream, type ToolSet } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineAciTool, ToolExecutionError } from "../aci/define-tool";
import { buildToolSet } from "../aci/tool-set";
import type { GuardedToolSet } from "../aci/types";
import { createGuardedAgent } from "../agents/guarded-agent";
import type { TracingConfig } from "../config/load";
import { defineSystemPrompt } from "../context/system-prompt";
import { REDACTION_MARKER } from "../helpdesk/credentials";
import { defineScenario } from "../mock/scenario";
import { createScenarioModel } from "../mock/scenario-model";
import { createFakeClock } from "../ports/clock";
import { generateValidated } from "../structured/generate-validated";
import { createObjectModel, createTextStreamModel } from "../testing/mock-models";
import { describeTool } from "../testing/tool-description";

// The OTLP exporter and the AI SDK registration are observed, so that a test sees exactly what
// `startTracing` hands them. Nothing here reaches a network: the one test that lets the real
// exporter try is stopped by the hermetic guard.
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

vi.mock("ai", async (importOriginal) => {
	const actual = await importOriginal<typeof import("ai")>();
	// The real registration, only observed: the span tests need the AI SDK to call the integration.
	mocks.registerTelemetry.mockImplementation(actual.registerTelemetry);
	return { ...actual, registerTelemetry: mocks.registerTelemetry };
});

// The guard's record of blocked connections, taken before any test resets the module registry so
// that it is the instance the setup file installed. Not a static import, because the file lies
// outside this package's TypeScript root.
const { consumeBlockedConnections } = await vi.importActual<{
	consumeBlockedConnections(): string[];
}>("../../../../tooling/vitest/network-guard");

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

/** Removes everything a start or a test leaves on the process-wide OpenTelemetry and AI SDK state. */
function resetGlobals(): void {
	trace.disable();
	context.disable();
	propagation.disable();
	diag.disable();
	delete (globalThis as { AI_SDK_TELEMETRY_INTEGRATIONS?: unknown }).AI_SDK_TELEMETRY_INTEGRATIONS;
}

const AGENT_PROMPT = defineSystemPrompt({
	id: "tracing-test-agent",
	version: "1.0.0",
	goal: "Answer the learner's question with the tools provided.",
	boundaries: ["Do not call a tool that is not needed."],
	priorities: ["Correctness comes before brevity."],
}).render();

const LOOKUP_SCENARIO = defineScenario({
	id: "tracing/lookup",
	turns: [
		{
			match: { purpose: "chat", stepIndex: 0 },
			respond: {
				toolCalls: [{ toolName: "lookup", input: { topic: "spans" } }],
				usage: { inputTokens: 100, outputTokens: 10 },
			},
		},
		{
			match: { purpose: "chat", stepIndex: 1, toolResultFor: "lookup" },
			respond: { text: "done", usage: { inputTokens: 150, outputTokens: 20 } },
		},
	],
});

// The tool makes its own LLM call, as a sub-agent would: that call is the one whose place in the
// trace depends on the context following the tool's execution.
const lookupTool = defineAciTool({
	name: "lookup",
	description: describeTool("Looks a topic up."),
	inputSchema: z.object({ topic: z.string().describe("Topic to look up") }),
	risk: "read-only",
	execute: async ({ topic }) => {
		const { value } = await generateValidated({
			model: createObjectModel({ answer: "42" }),
			schema: z.object({ answer: z.string() }),
			prompt: `Look up ${topic}.`,
		});
		return value;
	},
});

/** One guarded run in mock mode over the streaming path the product uses. */
async function runAgent() {
	const clock = createFakeClock();
	const limits = {
		maxSteps: 5,
		maxTotalTokens: 10_000,
		maxDurationMs: 60_000,
		toolTimeoutMs: 5_000,
	};
	const guarded = createGuardedAgent({
		model: createScenarioModel({ purpose: "chat", scenarios: [LOOKUP_SCENARIO] }),
		instructions: AGENT_PROMPT,
		tools: buildToolSet([lookupTool], {}, { clock, toolTimeoutMs: limits.toolTimeoutMs }).tools,
		limits,
		clock,
		signal: new AbortController().signal,
		telemetry: { functionId: "lookup-agent", recordContent: true },
	});
	const result = await guarded.agent.stream({ prompt: "Look up spans." });
	await result.consumeStream();
	return guarded.done;
}

/** The names from the root down to `span`, so that a test can compare the whole tree. */
function pathOf(span: ReadableSpan, spans: readonly ReadableSpan[]): string {
	const parentId = span.parentSpanContext?.spanId;
	if (parentId === undefined) return span.name;
	const parent = spans.find((candidate) => candidate.spanContext().spanId === parentId);
	return `${parent === undefined ? "(missing)" : pathOf(parent, spans)} > ${span.name}`;
}

/** Everything of a span that could hold text. */
function spanText(spans: readonly ReadableSpan[]): string {
	return JSON.stringify(
		spans.map(({ name, attributes, events, status, links }) => ({
			name,
			attributes,
			events: events.map((event) => ({ name: event.name, attributes: event.attributes })),
			status,
			links: links.map((link) => link.attributes),
		})),
	);
}

const TOOL_ERROR_TEXT = "marker-tool-exception quoting the argument";
const HANDLED_ERROR_TEXT = "marker-handled-tool-exception quoting the argument";
const PROVIDER_ERROR_TEXT = "marker-provider-error quoting the prompt";

function providerError(): APICallError {
	return new APICallError({
		message: PROVIDER_ERROR_TEXT,
		url: "http://provider.example.test/v1/chat",
		requestBodyValues: {},
		statusCode: 400,
	});
}

const inputSchema = z.object({ topic: z.string().describe("Topic to look up") });

/**
 * One guarded run in mock mode that fails twice over: its tools throw on the first step, and the
 * provider fails on the second. The tool set turns a tool's exception into a result; `raw` gets its
 * `execute` replaced afterwards, so that its exception reaches the AI SDK and its tool span as one.
 */
async function runFailingAgent(failure: "throws" | "breaks its stream") {
	const clock = createFakeClock();
	const limits = {
		maxSteps: 5,
		maxTotalTokens: 10_000,
		maxDurationMs: 60_000,
		toolTimeoutMs: 5_000,
	};
	const tool = (name: string) =>
		defineAciTool({
			name,
			description: describeTool("Looks a topic up."),
			inputSchema,
			risk: "read-only",
			execute: async (): Promise<string> => {
				throw new ToolExecutionError(HANDLED_ERROR_TEXT);
			},
		});
	const built = buildToolSet([tool("raw"), tool("handled")], {}, { clock, toolTimeoutMs: 5_000 });
	const registered = built.tools as ToolSet;
	// The set is frozen. Copying its property descriptors keeps the hidden accessors the agent
	// requires, which a spread would lose.
	const tools = Object.defineProperties({} as GuardedToolSet, {
		...Object.getOwnPropertyDescriptors(registered),
		raw: {
			enumerable: true,
			value: {
				...registered.raw,
				execute: async (): Promise<never> => {
					throw new TypeError(TOOL_ERROR_TEXT);
				},
			},
		},
	});

	const usage = {
		inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
		outputTokens: { total: 1, text: 1, reasoning: 0 },
	};
	let calls = 0;
	const model = new MockLanguageModelV4({
		doStream: async () => {
			calls += 1;
			if (calls > 1 && failure === "throws") throw providerError();
			if (calls > 1) {
				return {
					stream: new ReadableStream({
						start: (controller) => controller.error(providerError()),
					}),
				};
			}
			return {
				stream: simulateReadableStream({
					chunks: [
						...["raw", "handled"].map((toolName) => ({
							type: "tool-call" as const,
							toolCallId: `call-${toolName}`,
							toolName,
							input: JSON.stringify({ topic: "spans" }),
						})),
						{
							type: "finish" as const,
							finishReason: { unified: "tool-calls" as const, raw: undefined },
							usage,
						},
					],
				}),
			};
		},
	});
	const guarded = createGuardedAgent({
		model,
		instructions: AGENT_PROMPT,
		tools,
		limits,
		clock,
		signal: new AbortController().signal,
		// The SDK records everything it can, so that only the processor stands before the exporter.
		telemetry: { functionId: "failing-agent", recordContent: true },
	});
	const result = await guarded.agent.stream({ prompt: "Look up spans." });
	// `done` is not awaited: the SDK reports a stream that rejects to no callback the agent has.
	await result.consumeStream();
}

describe("startTracing", () => {
	beforeEach(() => {
		mocks.exporterConfigs.length = 0;
		mocks.registerTelemetry.mockClear();
	});

	afterEach(() => {
		resetGlobals();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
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

	describe("agent spans", () => {
		it("nests a guarded run as agent, step, then model call and tool execution", async () => {
			const { startTracing } = await loadTracing();
			const { exporter, spans } = recordingExporter();
			const handle = startTracing(enabledConfig(), { exporter });

			const summary = await runAgent();
			await handle.shutdown();

			const agent = "invoke_agent mock:chat";
			const tool = `${agent} > step 1 > execute_tool lookup`;
			const nested = `${tool} > invoke_agent mock-model-id`;
			expect(summary.stopReason).toBe("completed");
			expect(spans.map((span) => pathOf(span, spans)).sort()).toEqual(
				[
					agent,
					`${agent} > step 1`,
					`${agent} > step 1 > chat mock:chat`,
					tool,
					nested,
					`${nested} > step 1`,
					`${nested} > step 1 > chat mock-model-id`,
					`${agent} > step 2`,
					`${agent} > step 2 > chat mock:chat`,
				].sort(),
			);
			expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(1);
		});

		it("records provider, model, token counts and duration on each model call", async () => {
			const { startTracing } = await loadTracing();
			const { exporter, spans } = recordingExporter();
			const handle = startTracing(enabledConfig(), { exporter });

			await runAgent();
			await handle.shutdown();

			const calls = spans.filter((span) => span.name === "chat mock:chat");
			expect(calls.map((span) => span.attributes)).toEqual([
				expect.objectContaining({
					"gen_ai.provider.name": "mock",
					"gen_ai.request.model": "mock:chat",
					"gen_ai.usage.input_tokens": 100,
					"gen_ai.usage.output_tokens": 10,
					"gen_ai.client.operation.duration": expect.any(Number),
				}),
				expect.objectContaining({
					"gen_ai.provider.name": "mock",
					"gen_ai.request.model": "mock:chat",
					"gen_ai.usage.input_tokens": 150,
					"gen_ai.usage.output_tokens": 20,
					"gen_ai.client.operation.duration": expect.any(Number),
				}),
			]);
			for (const call of calls) {
				const [seconds, nanos] = call.duration;
				expect(call.ended).toBe(true);
				// The mock answers at once, so zero is a real duration; negative or NaN is not.
				expect(seconds * 1e9 + nanos).toBeGreaterThanOrEqual(0);
			}
		});

		it("sends the AI SDK's spans to the later exporter after a restart", async () => {
			const { startTracing } = await loadTracing();
			const first = recordingExporter();
			const second = recordingExporter();

			const firstHandle = startTracing(enabledConfig(), { exporter: first.exporter });
			await generateText({ model: createTextStreamModel("one"), prompt: "first" });
			await firstHandle.shutdown();
			const firstCount = first.spans.length;
			const secondHandle = startTracing(enabledConfig(), { exporter: second.exporter });
			await generateText({ model: createTextStreamModel("two"), prompt: "second" });
			await secondHandle.shutdown();

			expect(firstCount).toBeGreaterThan(0);
			expect(first.spans).toHaveLength(firstCount);
			expect(second.spans.map((span) => span.name)).toContain("chat mock-model-id");
		});

		it.each([
			{ recordContent: false, recorded: false },
			{ recordContent: true, recorded: true },
		])(
			"keeps the bodies of a call outside any agent only when recording: $recordContent",
			async ({ recordContent, recorded }) => {
				const { startTracing } = await loadTracing();
				const { exporter, spans } = recordingExporter();
				const handle = startTracing(enabledConfig({ recordContent }), { exporter });

				// No per-call telemetry setting: the SDK's default records everything.
				await generateValidated({
					model: createObjectModel({ answer: "marker-output" }),
					schema: z.object({ answer: z.string() }),
					system: "marker-system",
					prompt: "marker-prompt",
				});
				await handle.shutdown();

				const text = spanText(spans);
				expect(spans.map((span) => span.name)).toContain("chat mock-model-id");
				for (const marker of ["marker-output", "marker-system", "marker-prompt"]) {
					expect(text.includes(marker)).toBe(recorded);
				}
			},
		);
	});

	describe("error text", () => {
		const failureForms = ["throws", "breaks its stream"] as const;

		/** The exception types recorded on the spans whose name starts with `prefix`. */
		function failureTypes(spans: readonly ReadableSpan[], prefix: string) {
			return spans
				.filter((span) => span.name.startsWith(prefix))
				.flatMap((span) => span.events.map((event) => event.attributes?.["exception.type"]));
		}

		it.each(failureForms)(
			"leaves no tool or provider error text in any span when content is not recorded and the provider %s",
			async (failure) => {
				const { startTracing } = await loadTracing();
				const { exporter, spans } = recordingExporter();
				const handle = startTracing(enabledConfig({ recordContent: false }), { exporter });

				await runFailingAgent(failure);
				await handle.shutdown();

				const text = spanText(spans);
				for (const marker of [TOOL_ERROR_TEXT, HANDLED_ERROR_TEXT, PROVIDER_ERROR_TEXT]) {
					expect(text).not.toContain(marker);
				}
				// The failures are still visible: their types and the error status stay.
				expect(failureTypes(spans, "execute_tool raw")).toEqual(["TypeError"]);
				expect(failureTypes(spans, "chat ")).toContain("AI_APICallError");
				const rawTool = spans.find((span) => span.name === "execute_tool raw");
				expect(rawTool?.status).toEqual({ code: SpanStatusCode.ERROR });
			},
		);

		it.each(failureForms)(
			"keeps the tool and provider error text when content is recorded and the provider %s",
			async (failure) => {
				const { startTracing } = await loadTracing();
				const { exporter, spans } = recordingExporter();
				const handle = startTracing(enabledConfig({ recordContent: true }), { exporter });

				await runFailingAgent(failure);
				await handle.shutdown();

				const text = spanText(spans);
				for (const marker of [TOOL_ERROR_TEXT, HANDLED_ERROR_TEXT, PROVIDER_ERROR_TEXT]) {
					expect(text).toContain(marker);
				}
				const rawTool = spans.find((span) => span.name === "execute_tool raw");
				expect(rawTool?.status.message).toBe(TOOL_ERROR_TEXT);
				expect(rawTool?.events[0]?.attributes?.["exception.message"]).toBe(TOOL_ERROR_TEXT);
			},
		);
	});

	describe("export failure", () => {
		const FAILURE_TEXT = "connect refused http://trace.example.test/v1/traces Basic placeholder";

		/** An exporter whose every batch fails, and which counts the batches it was given. */
		function failingExporter(fail: SpanExporter["export"]) {
			const batches = vi.fn<SpanExporter["export"]>(fail);
			const exporter: SpanExporter = { export: batches, shutdown: () => Promise.resolve() };
			return { exporter, batches };
		}

		const failures: { name: string; fail: SpanExporter["export"] }[] = [
			{
				name: "reports a failed result",
				fail: (_spans, done) => done({ code: 1, error: new Error(FAILURE_TEXT) }),
			},
			{
				name: "throws",
				fail: () => {
					throw new Error(FAILURE_TEXT);
				},
			},
		];

		it.each(failures)(
			"lets the run finish and warns once when the exporter $name",
			async ({ fail }) => {
				// One span per batch, so that the exporter fails many times during the run.
				vi.stubEnv("OTEL_BSP_MAX_EXPORT_BATCH_SIZE", "1");
				const logged: string[] = [];
				const log = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
				diag.setLogger(
					{ error: log, warn: log, info: log, debug: log, verbose: log },
					DiagLogLevel.ALL,
				);
				const { startTracing } = await loadTracing();
				const { exporter, batches } = failingExporter(fail);
				const onWarning = vi.fn();
				const handle = startTracing(enabledConfig(), { exporter, onWarning });

				const summary = await runAgent();
				await vi.waitFor(() => expect(batches.mock.calls.length).toBeGreaterThan(1));
				await handle.shutdown();

				expect(summary.stopReason).toBe("completed");
				expect(onWarning.mock.calls).toEqual([["trace-export-failed"]]);
				// The error text can name the collector and quote its reply.
				expect(logged.join("\n")).not.toContain("connect refused");
			},
		);

		it("does not warn while every batch is accepted", async () => {
			const { startTracing } = await loadTracing();
			const onWarning = vi.fn();
			const handle = startTracing(enabledConfig(), {
				exporter: recordingExporter().exporter,
				onWarning,
			});

			await runAgent();
			await handle.shutdown();

			expect(onWarning).not.toHaveBeenCalled();
		});

		it("warns on the console with the code alone when no receiver is given", async () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			const { startTracing } = await loadTracing();
			const handle = startTracing(enabledConfig(), {
				exporter: failingExporter((_spans, done) =>
					done({ code: 1, error: new Error(FAILURE_TEXT) }),
				).exporter,
			});

			trace.getTracer("probe").startSpan("lost").end();
			await handle.shutdown();

			expect(warn.mock.calls).toEqual([["trace-export-failed"]]);
		});

		it.each<{ name: string; exporter: SpanExporter }>([
			{
				// Answered later, as a real transport does: nothing above the answer can catch.
				name: "a batch fails",
				exporter: {
					export: (_spans, done) => void setImmediate(() => done({ code: 1 })),
					shutdown: () => Promise.resolve(),
				},
			},
			{
				name: "the exporter fails to stop",
				exporter: {
					export: (_spans, done) => done({ code: 0 }),
					shutdown: () => Promise.reject(new Error(FAILURE_TEXT)),
				},
			},
		])("still stops when $name and the warning receiver throws", async ({ exporter }) => {
			const { startTracing } = await loadTracing();
			const onWarning = vi.fn(() => {
				throw new Error("receiver broke");
			});
			const handle = startTracing(enabledConfig(), { exporter, onWarning });

			trace.getTracer("probe").startSpan("lost").end();
			await expect(handle.shutdown()).resolves.toBeUndefined();

			expect(onWarning).toHaveBeenCalledTimes(1);
		});

		it("warns instead of rejecting when the exporter fails to stop", async () => {
			const { startTracing } = await loadTracing();
			const onWarning = vi.fn();
			const handle = startTracing(enabledConfig(), {
				exporter: {
					export: (_spans, done) => done({ code: 0 }),
					shutdown: () => Promise.reject(new Error(FAILURE_TEXT)),
				},
				onWarning,
			});

			await expect(handle.shutdown()).resolves.toBeUndefined();

			expect(onWarning.mock.calls).toEqual([["trace-export-failed"]]);
		});

		it("warns instead of rejecting when a batch is never answered", async () => {
			vi.stubEnv("OTEL_BSP_EXPORT_TIMEOUT", "20");
			const { startTracing } = await loadTracing();
			const onWarning = vi.fn();
			const handle = startTracing(enabledConfig(), {
				exporter: { export: () => {}, shutdown: () => Promise.resolve() },
				onWarning,
			});

			trace.getTracer("probe").startSpan("never-answered").end();
			await expect(handle.shutdown()).resolves.toBeUndefined();

			expect(onWarning.mock.calls).toEqual([["trace-export-failed"]]);
		});

		it("lets the run finish and warns once when the collector cannot be reached", async () => {
			const { startTracing } = await loadTracing();
			const onWarning = vi.fn();
			const handle = startTracing(enabledConfig(), { onWarning });

			const summary = await runAgent();
			await handle.shutdown();

			expect(summary.stopReason).toBe("completed");
			expect(onWarning.mock.calls).toEqual([["trace-export-failed"]]);
			// The real exporter did try, and the hermetic guard stopped it.
			expect(consumeBlockedConnections().length).toBeGreaterThan(0);
		});
	});

	describe("shutdown", () => {
		it("sends the buffered spans, waits for the answer, then stops the exporter", async () => {
			const { startTracing } = await loadTracing();
			const events: string[] = [];
			const handle = startTracing(enabledConfig(), {
				exporter: {
					export: (batch, done) => {
						events.push(`sent ${batch.map((span) => span.name).join(",")}`);
						setTimeout(() => {
							events.push("answered");
							done({ code: 0 });
						}, 10);
					},
					shutdown: () => {
						events.push("exporter stopped");
						return Promise.resolve();
					},
				},
			});

			trace.getTracer("probe").startSpan("buffered").end();
			expect(events).toEqual([]);
			await handle.shutdown();
			events.push("resolved");
			trace.getTracer("probe").startSpan("too-late").end();

			expect(events).toEqual(["sent buffered", "answered", "exporter stopped", "resolved"]);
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
