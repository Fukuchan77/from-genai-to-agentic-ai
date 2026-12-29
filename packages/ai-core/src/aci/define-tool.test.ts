import { asSchema, generateText, isStepCount, type Tool } from "ai";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import type { ExternalContentKind } from "../agents/observer";
import { ConfigError } from "../config/load";
import { createFakeClock, type FakeClock } from "../ports/clock";
import { createApprovalGate } from "../safety/approval-gate";
import { createMemoryAuditLog } from "../safety/audit-log";
import { createToolCallingModel } from "../testing/mock-models";
import { describeTool } from "../testing/tool-description";
import {
	defineAciTool,
	effectiveToolTimeoutMs,
	runIrreversible,
	ToolExecutionError,
} from "./define-tool";
import { checkDescription } from "./description-check";
import { buildToolSet } from "./tool-set";
import { createCalculatorTool } from "./tools/calculator";
import { createCurrencyConvertTool } from "./tools/currency";
import { createCurrentTimeTool } from "./tools/current-time";
import { createSearchKnowledgeBaseTool } from "./tools/search-knowledge-base";
import { createWeatherTool } from "./tools/weather";
import { createWebSearchTool } from "./tools/web-search";
import type {
	AciToolContext,
	AciToolDefinition,
	ToolOutcome,
	ToolRisk,
	ToolRuntime,
} from "./types";

const echoSchema = z.object({ text: z.string().describe("入力のテキスト") });

function never<T>(): Promise<T> {
	return new Promise<T>(() => {});
}

async function run<INPUT, OUTPUT>(
	converted: Tool<INPUT, ToolOutcome<OUTPUT>>,
	input: INPUT,
	abortSignal?: AbortSignal,
): Promise<ToolOutcome<OUTPUT>> {
	const execute = converted.execute;
	if (!execute) throw new Error("converted tool must be executable");
	return (await execute(input, {
		toolCallId: "call-1",
		messages: [],
		context: undefined,
		...(abortSignal ? { abortSignal } : {}),
	})) as ToolOutcome<OUTPUT>;
}

/** Settles pending microtasks so that a resolved race is observable. */
async function flush(): Promise<void> {
	for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

function track<T>(promise: Promise<T>): { settled: () => boolean; promise: Promise<T> } {
	let settled = false;
	const tracked = promise.finally(() => {
		settled = true;
	});
	return { settled: () => settled, promise: tracked };
}

function hangingTool(timeoutMs?: number) {
	return defineAciTool({
		name: "hang",
		description: describeTool("Never finishes."),
		inputSchema: echoSchema,
		risk: "read-only",
		...(timeoutMs === undefined ? {} : { timeoutMs }),
		execute: () => never<string>(),
	});
}

async function expectTimeoutAt(clock: FakeClock, outcome: Promise<unknown>, ms: number) {
	const tracked = track(outcome);
	clock.advanceBy(ms - 1);
	await flush();
	expect(tracked.settled()).toBe(false);
	clock.advanceBy(1);
	await expect(tracked.promise).resolves.toMatchObject({
		ok: false,
		failure: { kind: "timeout" },
	});
}

describe("effectiveToolTimeoutMs", () => {
	it("uses the runtime limit when the definition has none", () => {
		expect(effectiveToolTimeoutMs(undefined, 1_000)).toBe(1_000);
	});

	it("lets a definition shorten the runtime limit", () => {
		expect(effectiveToolTimeoutMs(500, 1_000)).toBe(500);
	});

	it("never lets a definition extend the runtime limit", () => {
		expect(effectiveToolTimeoutMs(5_000, 1_000)).toBe(1_000);
	});
});

describe("defineAciTool", () => {
	it("returns the data of a successful execution as an ok outcome", async () => {
		const clock = createFakeClock(10);
		let seen: AciToolContext | undefined;
		const echo = defineAciTool({
			name: "echo",
			description: describeTool("Echoes the text."),
			inputSchema: echoSchema,
			risk: "read-only",
			execute: (input, context) => {
				seen = context;
				return { echoed: input.text };
			},
		});

		const converted = echo.toTool({ clock, toolTimeoutMs: 1_000 });
		await expect(run(converted, { text: "hi" })).resolves.toEqual({
			ok: true,
			data: { echoed: "hi" },
		});
		expect(converted.description).toBe(echo.description);
		expect(echo.description).toContain("Echoes the text.");
		// The schema is wrapped to give the model a fix guide but sends the same JSON Schema,
		// so recorded cassette keys do not change.
		expect(asSchema(converted.inputSchema).jsonSchema).toEqual(asSchema(echoSchema).jsonSchema);
		expect(echo.inputSchema).toBe(echoSchema);
		expect(seen?.clock).toBe(clock);
		expect(seen?.toolCallId).toBe("call-1");
		expect(seen?.abortSignal.aborted).toBe(false);
		expect(echo).toMatchObject({ name: "echo", risk: "read-only", timeoutMs: undefined });
	});

	it("times out at the runtime limit when the definition has no timeout", async () => {
		const clock = createFakeClock();
		const converted = hangingTool().toTool({ clock, toolTimeoutMs: 1_000 });
		await expectTimeoutAt(clock, run(converted, { text: "x" }), 1_000);
	});

	it("times out at a definition timeout shorter than the runtime limit", async () => {
		const clock = createFakeClock();
		const converted = hangingTool(500).toTool({ clock, toolTimeoutMs: 1_000 });
		await expectTimeoutAt(clock, run(converted, { text: "x" }), 500);
	});

	it("caps a definition timeout longer than the runtime limit", async () => {
		const clock = createFakeClock();
		const converted = hangingTool(5_000).toTool({ clock, toolTimeoutMs: 1_000 });
		await expectTimeoutAt(clock, run(converted, { text: "x" }), 1_000);
	});

	it("turns a timeout into a timeout outcome and aborts the tool's signal", async () => {
		const clock = createFakeClock();
		let signal: AbortSignal | undefined;
		const slow = defineAciTool({
			name: "slow",
			description: describeTool("Waits for its signal."),
			inputSchema: echoSchema,
			risk: "read-only",
			execute: (_input, context) => {
				signal = context.abortSignal;
				return never<string>();
			},
		});
		const pending = run(slow.toTool({ clock, toolTimeoutMs: 200 }), { text: "x" });
		clock.advanceBy(200);

		const outcome = await pending;
		expect(outcome).toEqual({
			ok: false,
			failure: {
				kind: "timeout",
				summary: "ツール「slow」が時間上限（200 ミリ秒）内に完了しませんでした。",
				nextAction: "入力を小さくして再試行するか、ツールを使わずに回答してください。",
			},
		});
		expect(signal?.aborted).toBe(true);
	});

	it("turns a ToolExecutionError into a recoverable outcome with its summary and next action", async () => {
		const failing = defineAciTool({
			name: "failing",
			description: describeTool("Always fails."),
			inputSchema: echoSchema,
			risk: "read-only",
			execute: () => {
				throw new ToolExecutionError("入力が不正です。", { nextAction: "括弧を閉じてください。" });
			},
		});
		const outcome = await run(failing.toTool({ clock: createFakeClock(), toolTimeoutMs: 100 }), {
			text: "x",
		});
		expect(outcome).toEqual({
			ok: false,
			failure: {
				kind: "recoverable",
				summary: "入力が不正です。",
				nextAction: "括弧を閉じてください。",
			},
		});
	});

	it("does not leak the message of an unexpected error into the outcome", async () => {
		const failing = defineAciTool({
			name: "leaky",
			description: describeTool("Fails with a secret in the message."),
			inputSchema: echoSchema,
			risk: "read-only",
			execute: async () => {
				throw new TypeError("https://api.example.test/?api_key=sk-secret");
			},
		});
		const outcome = await run(failing.toTool({ clock: createFakeClock(), toolTimeoutMs: 100 }), {
			text: "x",
		});
		expect(outcome).toEqual({
			ok: false,
			failure: {
				kind: "recoverable",
				summary: "ツール「leaky」の実行に失敗しました（TypeError）。",
				nextAction: "入力を見直して再試行するか、ツールを使わずに回答してください。",
			},
		});
		expect(JSON.stringify(outcome)).not.toContain("sk-secret");
	});

	it("propagates the caller's abort to the tool and rejects with the caller's reason", async () => {
		const clock = createFakeClock();
		const caller = new AbortController();
		let signal: AbortSignal | undefined;
		const waiting = defineAciTool({
			name: "waiting",
			description: describeTool("Waits for its signal."),
			inputSchema: echoSchema,
			risk: "read-only",
			execute: (_input, context) => {
				signal = context.abortSignal;
				return never<string>();
			},
		});
		const pending = run(
			waiting.toTool({ clock, toolTimeoutMs: 1_000 }),
			{ text: "x" },
			caller.signal,
		);
		await flush();
		expect(signal?.aborted).toBe(false);
		const reason = new DOMException("stopped by learner", "AbortError");
		caller.abort(reason);

		expect(signal?.aborted).toBe(true);
		expect(signal?.reason).toBe(reason);
		await expect(pending).rejects.toBe(reason);
	});

	it("rejects immediately when the caller has already aborted", async () => {
		const caller = new AbortController();
		const reason = new Error("already stopped");
		caller.abort(reason);
		let executed = false;
		const tool = defineAciTool({
			name: "noop",
			description: describeTool("Does nothing."),
			inputSchema: echoSchema,
			risk: "read-only",
			execute: () => {
				executed = true;
				return "done";
			},
		});
		const converted = tool.toTool({ clock: createFakeClock(), toolTimeoutMs: 100 });
		await expect(run(converted, { text: "x" }, caller.signal)).rejects.toBe(reason);
		expect(executed).toBe(false);
	});

	it("returns a failing tool's outcome as a tool result so the agent loop can continue", async () => {
		const failing = defineAciTool({
			name: "failing",
			description: describeTool("Always fails."),
			inputSchema: echoSchema,
			risk: "read-only",
			execute: () => {
				throw new ToolExecutionError("失敗しました。");
			},
		});
		const result = await generateText({
			model: createToolCallingModel({
				toolCallId: "call-1",
				toolName: "failing",
				input: { text: "x" },
			}),
			prompt: "call the tool",
			tools: { failing: failing.toTool({ clock: createFakeClock(), toolTimeoutMs: 100 }) },
		});

		expect(result.toolResults).toHaveLength(1);
		expect(result.toolResults[0]?.output).toEqual({
			ok: false,
			failure: { kind: "recoverable", summary: "失敗しました。" },
		});
		expect(result.content.some((part) => part.type === "tool-error")).toBe(false);
	});

	it.each([
		["an empty name", { name: "" }],
		["a name with spaces", { name: "two words" }],
		["a non-integer timeout", { timeoutMs: 1.5 }],
		["a zero timeout", { timeoutMs: 0 }],
	])("rejects %s with a ConfigError", (_label, override) => {
		expect(() =>
			defineAciTool({
				name: "valid",
				description: describeTool("Valid."),
				inputSchema: echoSchema,
				risk: "read-only",
				execute: () => "ok",
				...override,
			}),
		).toThrow(ConfigError);
	});

	it("rejects an undeclared risk class at runtime", () => {
		expect(() =>
			defineAciTool({
				name: "untyped",
				description: describeTool("Called from untyped code."),
				inputSchema: echoSchema,
				risk: "unknown" as ToolRisk,
				execute: () => "ok",
			}),
		).toThrow(ConfigError);
	});

	it.each([0, -1, 1.5, Number.POSITIVE_INFINITY])(
		"rejects a runtime tool timeout of %s with a ConfigError",
		(toolTimeoutMs) => {
			const tool = defineAciTool({
				name: "valid",
				description: describeTool("Valid."),
				inputSchema: echoSchema,
				risk: "read-only",
				execute: () => "ok",
			});
			expect(() => tool.toTool({ clock: createFakeClock(), toolTimeoutMs })).toThrow(ConfigError);
		},
	);
});

describe("runIrreversible", () => {
	/** A tool that prepares, then does work that cannot be taken back. */
	function sender() {
		const prepared = Promise.withResolvers<void>();
		const sent = Promise.withResolvers<string>();
		const started = vi.fn(() => sent.promise);
		const send = defineAciTool({
			name: "send",
			description: describeTool("Sends the text."),
			inputSchema: echoSchema,
			risk: "read-only",
			execute: async (_input, context) => {
				await prepared.promise;
				return runIrreversible(context, started);
			},
		});
		return { send, prepared, sent, started };
	}

	it("reports the real result of work that outlasts the time limit", async () => {
		const clock = createFakeClock();
		const { send, prepared, sent, started } = sender();
		const pending = track(run(send.toTool({ clock, toolTimeoutMs: 1_000 }), { text: "x" }));
		prepared.resolve();
		await flush();
		expect(started).toHaveBeenCalledTimes(1);

		clock.advanceBy(1_000);
		await flush();
		expect(pending.settled()).toBe(false);

		sent.resolve("sent");
		await expect(pending.promise).resolves.toEqual({ ok: true, data: "sent" });
	});

	it("reports the real failure of work that outlasts the time limit", async () => {
		const clock = createFakeClock();
		const { send, prepared, sent } = sender();
		const pending = run(send.toTool({ clock, toolTimeoutMs: 1_000 }), { text: "x" });
		prepared.resolve();
		await flush();
		clock.advanceBy(1_000);
		await flush();

		sent.reject(new ToolExecutionError("送信できませんでした。"));

		await expect(pending).resolves.toEqual({
			ok: false,
			failure: { kind: "recoverable", summary: "送信できませんでした。" },
		});
	});

	it("reports the real result when the caller stops the run after the work began", async () => {
		const caller = new AbortController();
		const { send, prepared, sent } = sender();
		const pending = run(
			send.toTool({ clock: createFakeClock(), toolTimeoutMs: 1_000 }),
			{ text: "x" },
			caller.signal,
		);
		prepared.resolve();
		await flush();
		caller.abort(new Error("stopped by the learner"));
		sent.resolve("sent");

		await expect(pending).resolves.toEqual({ ok: true, data: "sent" });
	});

	it("does not start the work once the time limit has passed", async () => {
		const clock = createFakeClock();
		const { send, prepared, started } = sender();
		const pending = run(send.toTool({ clock, toolTimeoutMs: 1_000 }), { text: "x" });
		await flush();
		clock.advanceBy(1_000);
		await expect(pending).resolves.toMatchObject({ ok: false, failure: { kind: "timeout" } });

		prepared.resolve();
		await flush();

		expect(started).not.toHaveBeenCalled();
	});

	it("does not start the work once the caller has stopped the run", async () => {
		const caller = new AbortController();
		const reason = new Error("stopped by the learner");
		const { send, prepared, started } = sender();
		const pending = run(
			send.toTool({ clock: createFakeClock(), toolTimeoutMs: 1_000 }),
			{ text: "x" },
			caller.signal,
		);
		await flush();
		caller.abort(reason);
		await expect(pending).rejects.toBe(reason);

		prepared.resolve();
		await flush();

		expect(started).not.toHaveBeenCalled();
	});
});

describe("defineAciTool: description check", () => {
	function define(overrides: { description: string; inputSchema?: z.ZodType<{ text: string }> }) {
		return defineAciTool({
			name: "checked",
			inputSchema: echoSchema,
			risk: "read-only",
			execute: () => "ok",
			...overrides,
		});
	}

	it("rejects a description without the three heading lines and names what is missing", () => {
		const build = () => define({ description: "Just a sentence." });

		expect(build).toThrow(ConfigError);
		expect(build).toThrow("checked");
		expect(build).toThrow("使うとき:");
		expect(build).toThrow("例:");
	});

	it("rejects an input field without .describe() and names the field", () => {
		const build = () =>
			define({
				description: describeTool("Has an undescribed field."),
				inputSchema: z.object({ text: z.string() }),
			});

		expect(build).toThrow(ConfigError);
		expect(build).toThrow("text");
	});

	it("rejects an input schema the AI SDK cannot send (a Date)", () => {
		const build = () =>
			define({
				description: describeTool("Takes a date."),
				inputSchema: z.object({
					text: z.string().describe("t"),
					when: z.date().describe("w"),
				}) as never,
			});

		expect(build).toThrow(ConfigError);
		expect(build).toThrow("JSON Schema");
	});

	it("accepts a description that follows the format", () => {
		const tool = define({ description: describeTool("Fine.") });

		expect(tool.name).toBe("checked");
		expect(tool.description).toContain("使うとき:");
	});

	it("still requires a declared risk class, at the type level and at run time", () => {
		expectTypeOf<AciToolDefinition<unknown, unknown>>().toHaveProperty("risk");
		expectTypeOf<AciToolDefinition<unknown, unknown>["risk"]>().toEqualTypeOf<ToolRisk>();
		expect(() =>
			defineAciTool({
				name: "norisk",
				description: describeTool("No risk."),
				inputSchema: echoSchema,
				risk: undefined as unknown as ToolRisk,
				execute: () => "ok",
			}),
		).toThrow(ConfigError);
	});

	it("passes for all six M1 tools", () => {
		const fetcher = { fetch: async () => ({ status: 200, headers: {}, body: "" }) };
		const tools = [
			createCalculatorTool(),
			createCurrencyConvertTool(),
			createCurrentTimeTool(createFakeClock()),
			createWeatherTool(fetcher),
			createWebSearchTool({ search: async () => [] }),
			createSearchKnowledgeBaseTool({
				search: async () => [],
				registry: { register: () => 1 },
			}),
		];

		expect(tools).toHaveLength(6);
		for (const aciTool of tools) {
			expect(checkDescription(aciTool.description, aciTool.inputSchema), aciTool.name).toEqual([]);
		}
	});
});

describe("defineAciTool: input fix guide", () => {
	it("does not run the tool body for an invalid input and shows the model a fix guide", async () => {
		let bodyRuns = 0;
		const guarded = defineAciTool({
			name: "guarded",
			description: describeTool("Needs text."),
			inputSchema: echoSchema,
			risk: "read-only",
			execute: () => {
				bodyRuns += 1;
				return "ok";
			},
		});

		const result = await generateText({
			model: createToolCallingModel({
				toolCallId: "call-1",
				toolName: "guarded",
				input: { text: 42 },
			}),
			prompt: "call the tool",
			tools: { guarded: guarded.toTool({ clock: createFakeClock(), toolTimeoutMs: 100 }) },
			stopWhen: isStepCount(1),
		});

		expect(bodyRuns).toBe(0);
		const toolError = result.content.find((part) => part.type === "tool-error");
		expect(toolError).toBeDefined();
		const failure = (toolError as { error: unknown }).error;
		const text = failure instanceof Error ? failure.message : String(failure);
		expect(text).toContain("text（入力のテキスト）");
		expect(text).toContain("string 型");
		expect(text).toContain("正しい入力の例:");
		expect(text).not.toContain("invalid_type");
	});

	it("runs the body and passes the parsed value when the input is valid", async () => {
		const seen: unknown[] = [];
		const echo = defineAciTool({
			name: "echoer",
			description: describeTool("Echoes."),
			inputSchema: z.object({ count: z.coerce.number().describe("回数") }),
			risk: "read-only",
			execute: (input) => {
				seen.push(input);
				return input.count;
			},
		});

		const result = await generateText({
			model: createToolCallingModel({
				toolCallId: "call-1",
				toolName: "echoer",
				input: { count: "3" },
			}),
			prompt: "call the tool",
			tools: { echoer: echo.toTool({ clock: createFakeClock(), toolTimeoutMs: 100 }) },
			stopWhen: isStepCount(1),
		});

		expect(seen).toEqual([{ count: 3 }]);
		expect(result.toolResults[0]?.output).toEqual({ ok: true, data: 3 });
	});
});

describe("defineAciTool with an external JSON Schema", () => {
	const external = {
		type: "object",
		properties: { owner: { type: "string", description: "リポジトリの所有者" } },
		required: ["owner"],
		additionalProperties: false,
	};
	const description = [
		"所有者のリポジトリを調べる。",
		"使うとき: owner のリポジトリの情報が欲しいとき。",
		"使わないとき: 書き込みのとき。",
		'例: {"owner":"octocat"}',
	].join("\n");

	function externalTool(
		overrides: Partial<AciToolDefinition<{ owner?: string | undefined }, string>> = {},
	) {
		return defineAciTool<{ owner?: string | undefined }, string>({
			name: "lookup",
			description,
			inputSchema: z.looseObject({ owner: z.string().optional() }),
			externalInputSchema: external,
			risk: "read-only",
			execute: (input) => `owner=${input.owner}`,
			...overrides,
		});
	}

	it("sends the external schema to the model unchanged", async () => {
		const converted = externalTool().toTool({ clock: createFakeClock(), toolTimeoutMs: 100 });
		const schema = asSchema(converted.inputSchema);
		expect(await schema.jsonSchema).toEqual(external);
	});

	it("checks the description against the external schema, not the Zod placeholder", () => {
		// The Zod placeholder has an undescribed field; only the JSON Schema check applies.
		expect(() => externalTool()).not.toThrow();
		expect(() => externalTool({ description: "short description without headings" })).toThrow(
			ConfigError,
		);
		expect(() =>
			externalTool({
				externalInputSchema: { type: "object", properties: { zzz: {} } },
			}),
		).toThrow(/zzz/u);
	});

	it("still checks a Zod-only tool the old way", () => {
		expect(() =>
			defineAciTool({
				name: "plain",
				description,
				inputSchema: z.object({ owner: z.string() }),
				risk: "read-only",
				execute: () => "x",
			}),
		).toThrow(ConfigError);
	});

	it("validates the input with the placeholder schema and returns the fix guide on failure", async () => {
		const converted = externalTool({
			inputSchema: z.object({ owner: z.string().describe("所有者") }),
		}).toTool({ clock: createFakeClock(), toolTimeoutMs: 100 });
		const schema = asSchema(converted.inputSchema);
		const bad = await schema.validate?.({ owner: 3 });
		expect(bad?.success).toBe(false);
		if (bad && !bad.success) expect(bad.error.message).toContain("owner");
		const good = await schema.validate?.({ owner: "octocat" });
		expect(good).toEqual({ success: true, value: { owner: "octocat" } });
	});
});

describe("isDefinedAciTool across module copies", () => {
	// Next.js bundles a page and a Route Handler separately, so the same process can hold two
	// copies of this module. A tool built by one copy must still be accepted by the other.
	async function loadCopy() {
		vi.resetModules();
		return import("./define-tool");
	}

	function echoTool(copy: Awaited<ReturnType<typeof loadCopy>>) {
		return copy.defineAciTool({
			name: "echo",
			description: describeTool("Echoes the text."),
			inputSchema: echoSchema,
			risk: "read-only",
			execute: ({ text }) => text,
		});
	}

	it("accepts a tool that another copy of the module defined", async () => {
		const first = await loadCopy();
		const second = await loadCopy();
		expect(second.isDefinedAciTool(echoTool(first))).toBe(true);
	});

	it("still refuses a hand-built look-alike and a shallow copy", async () => {
		const first = await loadCopy();
		const second = await loadCopy();
		const defined = echoTool(first);
		expect(second.isDefinedAciTool({ ...defined })).toBe(false);
		expect(second.isDefinedAciTool({ name: "echo" })).toBe(false);
	});
});

describe("externalContent and outboundTextFields declarations", () => {
	const reply = z.object({
		body: z.string().describe("本文"),
		note: z.string().optional().describe("補足"),
		maybe: z.string().nullable().describe("null を許す文字列"),
		count: z.number().describe("件数"),
		tags: z.array(z.string()).describe("タグ"),
		either: z.union([z.string(), z.number()]).describe("文字列か数値"),
	});

	function define(overrides: Partial<AciToolDefinition<z.infer<typeof reply>, string>> = {}) {
		return defineAciTool<z.infer<typeof reply>, string>({
			name: "declared",
			description: describeTool("Declares its content."),
			inputSchema: reply,
			risk: "read-only",
			execute: () => "ok",
			...overrides,
		});
	}

	it("keeps both declarations on the defined tool", () => {
		const tool = define({ externalContent: "web-page", outboundTextFields: ["body", "note"] });
		expect(tool.externalContent).toBe("web-page");
		expect(tool.outboundTextFields).toEqual(["body", "note"]);
	});

	it("leaves both undefined when the tool declares nothing", () => {
		const tool = define();
		expect(tool.externalContent).toBeUndefined();
		expect(tool.outboundTextFields).toBeUndefined();
	});

	it("accepts every kind of external content the run can take in", () => {
		for (const kind of [
			"arxiv-abstract",
			"file-content",
			"mcp-response",
			"web-page",
			"rag-result",
			"tool-result",
			"compaction-summary",
		] satisfies ExternalContentKind[]) {
			expect(define({ externalContent: kind }).externalContent).toBe(kind);
		}
	});

	it("rejects an externalContent outside the vocabulary", () => {
		expect(() => define({ externalContent: "email" as ExternalContentKind })).toThrow(ConfigError);
		expect(() => define({ externalContent: "email" as ExternalContentKind })).toThrow(/email/u);
	});

	it("accepts string fields, including optional and nullable ones", () => {
		expect(() => define({ outboundTextFields: ["body", "note", "maybe"] })).not.toThrow();
		expect(() => define({ outboundTextFields: [] })).not.toThrow();
	});

	it("rejects a field the input schema does not have", () => {
		const build = () => define({ outboundTextFields: ["body", "subject"] });
		expect(build).toThrow(ConfigError);
		expect(build).toThrow(/subject.*入力スキーマにありません/u);
	});

	it.each([
		["a number", "count"],
		["an array", "tags"],
		["a union with a non-string member", "either"],
	])("rejects a field that is %s, not text", (_label, field) => {
		const build = () => define({ outboundTextFields: [field] });
		expect(build).toThrow(ConfigError);
		expect(build).toThrow(new RegExp(`${field}.*文字列の欄`, "u"));
	});

	it("rejects an outboundTextFields that is not a list of names", () => {
		expect(() => define({ outboundTextFields: "body" as unknown as readonly string[] })).toThrow(
			ConfigError,
		);
	});

	it("reads the fields from the external schema for a tool whose schema comes from outside", () => {
		const external = {
			type: "object",
			properties: {
				title: { type: "string", description: "題名" },
				size: { type: "number", description: "大きさ" },
			},
		};
		const description = [
			"題名を付ける。",
			"使うとき: 題名が欲しいとき。",
			"使わないとき: 読むとき。",
			'例: {"title":"x"}',
		].join("\n");
		const remote = (outboundTextFields: readonly string[]) =>
			defineAciTool({
				name: "remote",
				description,
				inputSchema: z.looseObject({ title: z.string().optional(), size: z.number().optional() }),
				externalInputSchema: external,
				risk: "read-only",
				outboundTextFields,
				execute: () => "ok",
			});
		expect(remote(["title"]).outboundTextFields).toEqual(["title"]);
		expect(() => remote(["size"])).toThrow(/size.*文字列の欄/u);
		expect(() => remote(["missing"])).toThrow(/入力スキーマにありません/u);
	});

	it("follows own $ref definitions and ignores inherited prototype keys in external schemas", () => {
		const description = [
			"題名を付ける。",
			"使うとき: 題名が欲しいとき。",
			"使わないとき: 読むとき。",
			'例: {"title":"x"}',
		].join("\n");
		const proto = { leaked: { type: "string", description: "inherited" } };
		const external = Object.assign(Object.create(proto) as Record<string, unknown>, {
			type: "object",
			definitions: {
				text: { type: "string", description: "題名" },
				"a/b": { type: "string", description: "スラッシュ付き" },
			},
			properties: {
				title: { description: "題名", $ref: "#/definitions/text" },
				slashed: { description: "スラッシュ付き", $ref: "#/definitions/a~1b" },
				inherited: { description: "継承", $ref: "#/leaked" },
				protoRef: { description: "プロトタイプ", $ref: "#/__proto__/leaked" },
				ctorRef: { description: "コンストラクタ", $ref: "#/constructor" },
				toStringRef: { description: "文字列化", $ref: "#/toString" },
			},
		});
		const remote = (outboundTextFields: readonly string[]) =>
			defineAciTool({
				name: "remote",
				description,
				inputSchema: z.looseObject({}),
				externalInputSchema: external,
				risk: "read-only",
				outboundTextFields,
				execute: () => "ok",
			});

		expect(remote(["title", "slashed"]).outboundTextFields).toEqual(["title", "slashed"]);
		for (const field of ["inherited", "protoRef", "ctorRef", "toStringRef"]) {
			expect(() => remote([field])).toThrow(/文字列の欄/u);
		}
	});

	it("keeps risk required and adds the runtime and context fields as optional", () => {
		expectTypeOf<AciToolDefinition<unknown, unknown>["risk"]>().toEqualTypeOf<ToolRisk>();
		expectTypeOf<ToolRuntime["mode"]>().toEqualTypeOf<"normal" | "read-only" | undefined>();
		expectTypeOf<ToolRuntime>().toHaveProperty("gate");
		expectTypeOf<ToolRuntime>().toHaveProperty("safety");
		expectTypeOf<ToolRuntime>().toHaveProperty("disclosure");
		expectTypeOf<AciToolContext["approvalId"]>().toEqualTypeOf<string | undefined>();
		expectTypeOf<{
			clock: ToolRuntime["clock"];
			toolTimeoutMs: number;
		}>().toExtend<ToolRuntime>();
	});

	it("gives no approval id to a tool that ran without an approval", async () => {
		let seen: AciToolContext | undefined;
		const tool = define({
			execute: (_input, context) => {
				seen = context;
				return "ok";
			},
		});
		const converted = tool.toTool({ clock: createFakeClock(), toolTimeoutMs: 100 });
		await run(converted, {
			body: "b",
			maybe: null,
			count: 1,
			tags: [],
			either: "x",
		});
		expect(seen).toBeDefined();
		expect(seen?.approvalId).toBeUndefined();
		expect("approvalId" in (seen ?? {})).toBe(false);
	});
});

describe("toTool and the risk class", () => {
	const writer = (risk: ToolRisk, seen: AciToolContext[] = []) =>
		defineAciTool({
			name: `changer-${risk}`,
			description: describeTool("Changes something."),
			inputSchema: echoSchema,
			risk,
			execute: (_input, context) => {
				seen.push(context);
				return "changed";
			},
		});

	const clock = createFakeClock();
	const gate = createApprovalGate({ clock, audit: createMemoryAuditLog() }).handle("run-1");

	it.each(["write", "destructive"] as const)(
		"refuses to convert a %s tool outside buildToolSet, with or without a gate",
		(risk) => {
			const changer = writer(risk);
			for (const runtime of [
				{ clock, toolTimeoutMs: 100 },
				{ clock, toolTimeoutMs: 100, gate },
				{ clock, toolTimeoutMs: 100, gate, mode: "normal" as const },
			]) {
				expect(() => changer.toTool(runtime)).toThrow(ConfigError);
				expect(() => changer.toTool(runtime)).toThrow(`ツール「changer-${risk}」`);
			}
		},
	);

	it("does not accept a copy of a runtime that buildToolSet used", () => {
		const changer = writer("write");
		const runtime: ToolRuntime = { clock, toolTimeoutMs: 100, gate };
		buildToolSet([changer], {}, runtime);
		expect(() => changer.toTool({ ...runtime })).toThrow(ConfigError);
		expect(() => changer.toTool(runtime)).toThrow(ConfigError);
	});

	it("still converts a read-only tool directly, with and without a gate", async () => {
		const seen: AciToolContext[] = [];
		const reader = writer("read-only", seen);
		for (const runtime of [
			{ clock, toolTimeoutMs: 100 },
			{ clock, toolTimeoutMs: 100, gate, mode: "read-only" as const },
		]) {
			const outcome = await run(reader.toTool(runtime), { text: "x" });
			expect(outcome).toEqual({ ok: true, data: "changed" });
		}
		expect(seen).toHaveLength(2);
	});

	it("rejects a runtime whose mode or gate is malformed", () => {
		const reader = writer("read-only");
		expect(() =>
			reader.toTool({ clock, toolTimeoutMs: 100, mode: "readonly" as unknown as "read-only" }),
		).toThrow(ConfigError);
		expect(() =>
			reader.toTool({ clock, toolTimeoutMs: 100, gate: {} as unknown as ToolRuntime["gate"] }),
		).toThrow(ConfigError);
	});

	it("passes the approval id of the call to the tool and nothing for an unapproved call", async () => {
		const seen: AciToolContext[] = [];
		const stub = {
			approvalIdOf: (toolCallId: string) => (toolCallId === "call-1" ? "approval-1" : undefined),
		};
		const reader = writer("read-only", seen);
		const converted = reader.toTool({ clock, toolTimeoutMs: 100, gate: stub });
		await run(converted, { text: "x" });
		await converted.execute?.(
			{ text: "x" },
			{ toolCallId: "call-2", messages: [], context: undefined },
		);
		expect(seen.map((context) => context.approvalId)).toEqual(["approval-1", undefined]);
		expect("approvalId" in (seen[1] ?? {})).toBe(false);
	});

	it("asks the gate for the id of the call being run, not an earlier one", async () => {
		const asked: string[] = [];
		const stub = {
			approvalIdOf: (toolCallId: string) => {
				asked.push(toolCallId);
				return undefined;
			},
		};
		const converted = writer("read-only").toTool({ clock, toolTimeoutMs: 100, gate: stub });
		await run(converted, { text: "x" });
		expect(asked).toEqual(["call-1"]);
	});
});
