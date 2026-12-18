import { type ToolSet, tool } from "ai";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { ConfigError } from "../config/load";
import type { Clock } from "../ports/clock";
import { createFakeClock } from "../ports/clock";
import { createApprovalGate } from "../safety/approval-gate";
import { createMemoryAuditLog } from "../safety/audit-log";
import { describeTool } from "../testing/tool-description";
import { defineAciTool } from "./define-tool";
import { FatalLatch, FatalToolError } from "./fatal";
import { asRiskAware, buildToolSet, toolAvailabilityFromConfig } from "./tool-set";
import type {
	AciTool,
	AciToolContext,
	AnyAciTool,
	GuardedToolSet,
	ToolOutcome,
	ToolRisk,
	ToolRuntime,
} from "./types";

const inputSchema = z.object({});

function hangingTool(name: string, seen: Clock[]): AciTool<Record<string, never>, string> {
	return defineAciTool({
		name,
		description: describeTool(`${name} never finishes.`),
		inputSchema,
		risk: "read-only",
		execute: (_input, context) => {
			seen.push(context.clock);
			return new Promise<string>(() => {});
		},
	});
}

function riskyTool(risk: ToolRisk): AciTool<Record<string, never>, string> {
	return defineAciTool({
		name: `risky-${risk}`,
		description: describeTool("Changes something."),
		inputSchema,
		risk,
		execute: () => "changed",
	});
}

const searchTool = defineAciTool({
	name: "webSearch",
	description: describeTool("Searches the web."),
	inputSchema,
	risk: "read-only",
	requiredFeature: "web-search",
	execute: () => "results",
});

async function execute(
	tools: ToolSet,
	name: string,
	toolCallId = `call-${name}`,
): Promise<ToolOutcome<unknown>> {
	const run = tools[name]?.execute;
	if (!run) throw new Error(`tool ${name} is not registered`);
	return (await run({}, { toolCallId, messages: [], context: undefined })) as
		| ToolOutcome<unknown>
		| never;
}

/** A runtime with a real approval gate (in-memory audit log) bound to the run `run-1`. */
function gatedRuntime(overrides: Partial<ToolRuntime> = {}) {
	const clock = createFakeClock();
	const gate = createApprovalGate({ clock, audit: createMemoryAuditLog() });
	const runtime: ToolRuntime = {
		clock,
		toolTimeoutMs: 1_000,
		gate: gate.handle("run-1"),
		...overrides,
	};
	return { gate, runtime };
}

function recordingTool(
	risk: ToolRisk,
	seen: AciToolContext[],
): AciTool<Record<string, never>, string> {
	return defineAciTool({
		name: `recording-${risk}`,
		description: describeTool("Records the context it ran with."),
		inputSchema,
		risk,
		execute: (_input, context) => {
			seen.push(context);
			return "done";
		},
	});
}

async function flush(): Promise<void> {
	for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

describe("buildToolSet", () => {
	it("delivers the runtime clock and tool timeout to every tool", async () => {
		const clock = createFakeClock();
		const runtime: ToolRuntime = { clock, toolTimeoutMs: 300 };
		const seen: Clock[] = [];
		const { tools, disabled } = buildToolSet(
			[hangingTool("first", seen), hangingTool("second", seen)],
			{},
			runtime,
		);

		expect(Object.keys(tools)).toEqual(["first", "second"]);
		expect(disabled).toEqual([]);
		let settled = false;
		const outcomes = Promise.all([execute(tools, "first"), execute(tools, "second")]).finally(
			() => {
				settled = true;
			},
		);
		clock.advanceBy(299);
		await flush();
		expect(settled).toBe(false);
		clock.advanceBy(1);
		await flush();
		expect(settled).toBe(true);

		await expect(outcomes).resolves.toEqual([
			expect.objectContaining({ ok: false, failure: expect.objectContaining({ kind: "timeout" }) }),
			expect.objectContaining({ ok: false, failure: expect.objectContaining({ kind: "timeout" }) }),
		]);
		expect(seen).toHaveLength(2);
		expect(seen.every((seenClock) => seenClock === clock)).toBe(true);
	});

	it("returns a frozen GuardedToolSet that a raw ToolSet cannot stand in for", () => {
		const { tools } = buildToolSet(
			[searchTool],
			{ "web-search": true },
			{
				clock: createFakeClock(),
				toolTimeoutMs: 100,
			},
		);

		expectTypeOf(tools).toEqualTypeOf<GuardedToolSet>();
		expect(Object.isFrozen(tools)).toBe(true);
		expect(Object.keys(tools)).toEqual(["webSearch"]);

		const raw: ToolSet = { raw: tool({ inputSchema, execute: () => "raw" }) };
		// @ts-expect-error A raw ToolSet does not carry the GuardedToolSet brand.
		const forged: GuardedToolSet = raw;
		expect(forged).toBe(raw);
	});

	it("does not register a tool whose feature is unavailable and reports why", () => {
		const { tools, disabled } = buildToolSet(
			[searchTool],
			{},
			{
				clock: createFakeClock(),
				toolTimeoutMs: 100,
			},
		);

		expect(Object.keys(tools)).toEqual([]);
		expect(disabled).toEqual([
			{
				name: "webSearch",
				reason: "必要な設定が未設定のため、このツールは無効です。",
				requiredEnv: ["TAVILY_API_KEY"],
			},
		]);
	});

	it("treats an explicitly disabled feature as unavailable", () => {
		const { tools, disabled } = buildToolSet(
			[searchTool],
			{ "web-search": false },
			{
				clock: createFakeClock(),
				toolTimeoutMs: 100,
			},
		);
		expect(Object.keys(tools)).toEqual([]);
		expect(disabled.map((entry) => entry.name)).toEqual(["webSearch"]);
	});

	it.each(["write", "destructive"] as const)("rejects a %s tool with a ConfigError", (risk) => {
		const build = () =>
			buildToolSet([riskyTool(risk)], {}, { clock: createFakeClock(), toolTimeoutMs: 100 });
		expect(build).toThrow(ConfigError);
		expect(build).toThrow(`ツール「risky-${risk}」のリスク区分は ${risk} です。`);
	});

	it("rejects a non-read-only tool even when its feature would disable it", () => {
		const risky = defineAciTool({
			name: "riskySearch",
			description: describeTool("Writes somewhere."),
			inputSchema,
			risk: "write",
			requiredFeature: "web-search",
			execute: () => "changed",
		});
		expect(() =>
			buildToolSet([risky], {}, { clock: createFakeClock(), toolTimeoutMs: 100 }),
		).toThrow(ConfigError);
	});

	it("rejects duplicate tool names with a ConfigError", () => {
		const seen: Clock[] = [];
		expect(() =>
			buildToolSet(
				[hangingTool("same", seen), hangingTool("same", seen)],
				{},
				{
					clock: createFakeClock(),
					toolTimeoutMs: 100,
				},
			),
		).toThrow(ConfigError);
	});

	it("rejects an invalid runtime tool timeout with a ConfigError", () => {
		expect(() => buildToolSet([], {}, { clock: createFakeClock(), toolTimeoutMs: 0 })).toThrow(
			ConfigError,
		);
	});
});

describe("buildToolSet: risk gate", () => {
	const readOnly = defineAciTool({
		name: "reader",
		description: describeTool("Reads something."),
		inputSchema,
		risk: "read-only",
		execute: () => "read",
	});

	it.each(["write", "destructive"] as const)(
		"registers a %s tool when the runtime has a gate",
		(risk) => {
			const { runtime } = gatedRuntime();
			const { tools, disabled } = buildToolSet([riskyTool(risk), readOnly], {}, runtime);
			expect(Object.keys(tools)).toEqual([`risky-${risk}`, "reader"]);
			expect(disabled).toEqual([]);
		},
	);

	it.each(["write", "destructive"] as const)(
		"still refuses a %s tool without a gate, naming the missing gate",
		(risk) => {
			const build = () =>
				buildToolSet([riskyTool(risk)], {}, { clock: createFakeClock(), toolTimeoutMs: 100 });
			expect(build).toThrow(ConfigError);
			expect(build).toThrow(/runtime\.gate/u);
		},
	);

	it("runs a registered write tool through the set", async () => {
		const { runtime } = gatedRuntime();
		const { tools } = buildToolSet([riskyTool("write")], {}, runtime);
		expect(await execute(tools, "risky-write")).toEqual({ ok: true, data: "changed" });
	});

	it("rejects a gate that cannot look up approval ids", () => {
		const bad = { ...gatedRuntime().runtime, gate: {} } as unknown as ToolRuntime;
		expect(() => buildToolSet([riskyTool("write")], {}, bad)).toThrow(ConfigError);
	});

	it("rejects a mode outside normal and read-only instead of treating it as normal", () => {
		const { runtime } = gatedRuntime({ mode: "readonly" as unknown as "read-only" });
		expect(() => buildToolSet([riskyTool("write")], {}, runtime)).toThrow(ConfigError);
		expect(() => buildToolSet([riskyTool("write")], {}, runtime)).toThrow(/mode/u);
	});
});

describe("buildToolSet: read-only mode", () => {
	const reader = defineAciTool({
		name: "reader",
		description: describeTool("Reads something."),
		inputSchema,
		risk: "read-only",
		execute: () => "read",
	});

	it("leaves write and destructive tools out of the set and lists them as disabled", () => {
		const { runtime } = gatedRuntime({ mode: "read-only" });
		const { tools, disabled } = buildToolSet(
			[reader, riskyTool("write"), riskyTool("destructive")],
			{},
			runtime,
		);
		expect(Object.keys(tools)).toEqual(["reader"]);
		expect(disabled).toEqual([
			{ name: "risky-write", reason: "read-only-mode", requiredEnv: [] },
			{ name: "risky-destructive", reason: "read-only-mode", requiredEnv: [] },
		]);
	});

	it.each([undefined, "normal"] as const)("keeps them when the mode is %s", (mode) => {
		const { runtime } = gatedRuntime({ mode });
		const { tools, disabled } = buildToolSet([reader, riskyTool("write")], {}, runtime);
		expect(Object.keys(tools)).toEqual(["reader", "risky-write"]);
		expect(disabled).toEqual([]);
	});

	it("does not need a gate, because nothing that changes anything reaches the model", () => {
		const { tools, disabled } = buildToolSet(
			[reader, riskyTool("write")],
			{},
			{ clock: createFakeClock(), toolTimeoutMs: 100, mode: "read-only" },
		);
		expect(Object.keys(tools)).toEqual(["reader"]);
		expect(disabled.map((entry) => entry.reason)).toEqual(["read-only-mode"]);
	});

	it("gives the read-only reason, not the missing-feature one, to a write tool with an unavailable feature", () => {
		const risky = defineAciTool({
			name: "riskySearch",
			description: describeTool("Writes somewhere."),
			inputSchema,
			risk: "write",
			requiredFeature: "web-search",
			execute: () => "changed",
		});
		const { runtime } = gatedRuntime({ mode: "read-only" });
		const { disabled } = buildToolSet([risky], {}, runtime);
		expect(disabled).toEqual([{ name: "riskySearch", reason: "read-only-mode", requiredEnv: [] }]);
	});

	it("still rejects duplicate names among tools it leaves out", () => {
		const { runtime } = gatedRuntime({ mode: "read-only" });
		expect(() => buildToolSet([riskyTool("write"), riskyTool("write")], {}, runtime)).toThrow(
			ConfigError,
		);
	});

	it("does not run a write tool even by name", () => {
		const { runtime } = gatedRuntime({ mode: "read-only" });
		const { tools } = buildToolSet([riskyTool("write")], {}, runtime);
		expect(tools["risky-write"]).toBeUndefined();
	});
});

describe("buildToolSet: riskOf", () => {
	function built() {
		const { runtime } = gatedRuntime();
		const searchOnly = defineAciTool({
			name: "searcher",
			description: describeTool("Searches."),
			inputSchema,
			risk: "write",
			requiredFeature: "web-search",
			execute: () => "x",
		});
		const { tools } = buildToolSet(
			[riskyTool("read-only"), riskyTool("write"), riskyTool("destructive"), searchOnly],
			{},
			runtime,
		);
		return { tools: asRiskAware(tools) };
	}

	it("is refused for a tool set that buildToolSet did not make", () => {
		const raw = Object.freeze({}) as unknown as GuardedToolSet;
		expect(() => asRiskAware(raw)).toThrow(ConfigError);
	});

	it("gives the risk class of each registered tool", () => {
		const { tools } = built();
		expect(tools.riskOf("risky-read-only")).toBe("read-only");
		expect(tools.riskOf("risky-write")).toBe("write");
		expect(tools.riskOf("risky-destructive")).toBe("destructive");
	});

	it("throws for a tool that is not registered, disabled ones and inherited names included", () => {
		const { tools } = built();
		expect(() => tools.riskOf("searcher")).toThrow();
		expect(() => tools.riskOf("missing")).toThrow();
		for (const inherited of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
			expect(() => tools.riskOf(inherited)).toThrow();
		}
	});

	it("is not a tool: it stays out of the keys, and the set is frozen", () => {
		const { tools } = built();
		expect(Object.keys(tools)).not.toContain("riskOf");
		expect(Object.isFrozen(tools)).toBe(true);
		expect(typeof tools.riskOf).toBe("function");
		expect(Object.keys(tools)).toEqual(["risky-read-only", "risky-write", "risky-destructive"]);
	});

	it("refuses a tool named riskOf, which would replace the accessor", () => {
		const named = defineAciTool({
			name: "riskOf",
			description: describeTool("Takes the reserved name."),
			inputSchema,
			risk: "read-only",
			execute: () => "x",
		});
		const build = () => buildToolSet([named], {}, { clock: createFakeClock(), toolTimeoutMs: 100 });
		expect(build).toThrow(ConfigError);
		expect(build).toThrow(/riskOf/u);
	});

	it("reports the class the tool was defined with, not one a caller can change", () => {
		const { tools } = built();
		expect(() => {
			(tools as unknown as Record<string, unknown>).riskOf = () => "read-only";
		}).toThrow(TypeError);
		expect(tools.riskOf("risky-destructive")).toBe("destructive");
	});
});

describe("buildToolSet: approval id", () => {
	function issueAndConsume(
		gate: ReturnType<typeof createApprovalGate>,
		toolCallId: string,
		approvalId: string,
		runId = "run-1",
	) {
		gate.ledger.issue({ runId, approvalId, toolCallId, toolName: "recording-write", input: {} });
		expect(gate.ledger.consume({ runId, approvalId, toolCallId, input: {} })).toEqual({
			ok: true,
		});
	}

	it("puts the approval id the gate holds for the call into the tool's context", async () => {
		const seen: AciToolContext[] = [];
		const { gate, runtime } = gatedRuntime();
		const { tools } = buildToolSet([recordingTool("write", seen)], {}, runtime);
		issueAndConsume(gate, "call-a", "approval-a");

		await execute(tools, "recording-write", "call-a");

		expect(seen).toHaveLength(1);
		expect(seen[0]?.approvalId).toBe("approval-a");
		expect(seen[0]?.toolCallId).toBe("call-a");
	});

	it("leaves the id out for a call that has no consumed approval", async () => {
		const seen: AciToolContext[] = [];
		const { gate, runtime } = gatedRuntime();
		const { tools } = buildToolSet([recordingTool("write", seen)], {}, runtime);
		issueAndConsume(gate, "call-a", "approval-a");

		await execute(tools, "recording-write", "call-b");

		expect(seen[0] && "approvalId" in seen[0]).toBe(false);
	});

	it("does not hand a tool the approval of another run for the same call id", async () => {
		const seen: AciToolContext[] = [];
		const { gate, runtime } = gatedRuntime();
		const { tools } = buildToolSet([recordingTool("write", seen)], {}, runtime);
		issueAndConsume(gate, "call-a", "approval-other", "run-2");

		await execute(tools, "recording-write", "call-a");

		expect(seen[0]?.approvalId).toBeUndefined();
	});

	it("does not give an issued but unconsumed approval to the tool", async () => {
		const seen: AciToolContext[] = [];
		const { gate, runtime } = gatedRuntime();
		const { tools } = buildToolSet([recordingTool("write", seen)], {}, runtime);
		gate.ledger.issue({
			runId: "run-1",
			approvalId: "approval-a",
			toolCallId: "call-a",
			toolName: "recording-write",
			input: {},
		});

		await execute(tools, "recording-write", "call-a");

		expect(seen[0]?.approvalId).toBeUndefined();
	});

	it("reports a failing approval lookup as a tool failure without running the tool", async () => {
		const seen: AciToolContext[] = [];
		const gate = {
			approvalIdOf: () => {
				throw new Error("ledger unavailable");
			},
		};
		const { tools } = buildToolSet(
			[recordingTool("write", seen)],
			{},
			{ clock: createFakeClock(), toolTimeoutMs: 1_000, gate },
		);

		const outcome = await execute(tools, "recording-write");

		expect(outcome).toMatchObject({ ok: false });
		expect(seen).toEqual([]);
	});
});

describe("buildToolSet: the mark that lets toTool convert a risky tool", () => {
	it("does not let a runtime that went through buildToolSet convert a write tool directly", () => {
		const { runtime } = gatedRuntime();
		const risky = riskyTool("write");
		buildToolSet([risky], {}, runtime);
		expect(() => risky.toTool(runtime)).toThrow(ConfigError);
	});

	it("accepts a tool that another copy of the module defined", async () => {
		const first = await import("./define-tool");
		vi.resetModules();
		const second = await import("./tool-set");
		const defined = first.defineAciTool({
			name: "crossCopy",
			description: describeTool("Defined by another copy."),
			inputSchema,
			risk: "write",
			execute: () => "changed",
		});
		const { runtime } = gatedRuntime();
		const { tools } = second.buildToolSet([defined], {}, runtime);
		expect(await execute(tools, "crossCopy")).toEqual({ ok: true, data: "changed" });
	});
});

describe("buildToolSet: only defineAciTool output", () => {
	const runtime: ToolRuntime = { clock: createFakeClock(), toolTimeoutMs: 1_000 };

	function forgedTool() {
		return {
			name: "forged",
			description: "Skips defineAciTool.",
			risk: "read-only" as const,
			timeoutMs: undefined,
			requiredFeature: undefined,
			toTool: () => tool({ description: "raw", inputSchema, execute: async () => "raw" }),
		};
	}

	it("rejects a hand-built tool object with ConfigError", () => {
		const forged = forgedTool() as unknown as AnyAciTool;

		expect(() => buildToolSet([forged], {}, runtime)).toThrow(ConfigError);
		expect(() => buildToolSet([forged], {}, runtime)).toThrow(/defineAciTool/u);
	});

	it("rejects a copy of a defined tool, which loses the defineAciTool registration", () => {
		const copy: AnyAciTool = { ...searchTool, requiredFeature: undefined };

		expect(() => buildToolSet([copy], {}, runtime)).toThrow(ConfigError);
	});

	it("rejects a hand-built object even when its feature is unavailable", () => {
		const forged = { ...forgedTool(), requiredFeature: "web-search" } as unknown as AnyAciTool;

		expect(() => buildToolSet([forged], {}, runtime)).toThrow(ConfigError);
	});

	it("makes a hand-built object a type error where an AnyAciTool is required", () => {
		// @ts-expect-error a hand-built object lacks the brand that only defineAciTool adds
		const typed: AnyAciTool = forgedTool();
		expectTypeOf(searchTool).toExtend<AnyAciTool>();
		expect(typed.name).toBe("forged");
	});
});

describe("buildToolSet: fatal latch", () => {
	function counting(name: string, behaviour: () => unknown) {
		const calls = { count: 0 };
		const aciTool = defineAciTool({
			name,
			description: describeTool(`${name} for the latch tests.`),
			inputSchema,
			risk: "read-only",
			execute: () => {
				calls.count += 1;
				return behaviour();
			},
		});
		return { aciTool, calls };
	}

	function setup(withLatch: boolean) {
		const latch = new FatalLatch();
		const fatal = counting("fatalTool", () => {
			throw new FatalToolError("not-allowed", "許可されていない操作です。");
		});
		const other = counting("otherTool", () => "other-result");
		const flaky = counting("flakyTool", () => {
			throw new Error("temporary glitch");
		});
		const unauthorized = counting("unauthorizedTool", () => {
			throw Object.assign(new Error("Unauthorized"), { status: 401 });
		});
		const { tools } = buildToolSet(
			[fatal.aciTool, other.aciTool, flaky.aciTool, unauthorized.aciTool],
			{},
			{
				clock: createFakeClock(),
				toolTimeoutMs: 1_000,
				...(withLatch ? { fatal: latch } : {}),
			},
		);
		return { latch, tools, fatal, other, flaky, unauthorized };
	}

	it("trips the latch when a tool throws a FatalToolError and still returns an outcome", async () => {
		const { latch, tools } = setup(true);

		const outcome = await execute(tools, "fatalTool");

		expect(latch.error).toMatchObject({
			code: "not-allowed",
			learnerMessage: "許可されていない操作です。",
		});
		expect(outcome.ok).toBe(false);
	});

	it("does not run any tool after the latch is tripped, and says why", async () => {
		const { tools, other, fatal } = setup(true);

		await execute(tools, "fatalTool");
		const refused = await execute(tools, "otherTool");
		await execute(tools, "fatalTool");

		expect(other.calls.count).toBe(0);
		expect(fatal.calls.count).toBe(1);
		expect(refused).toMatchObject({ ok: false });
		if (refused.ok) throw new Error("expected a refusal");
		expect(refused.failure.summary).toContain("実行されませんでした");
	});

	it("refuses a sibling call that starts together with the failing call (one step)", async () => {
		const { latch, tools, other, fatal } = setup(true);

		const [first, second] = await Promise.all([
			execute(tools, "fatalTool"),
			execute(tools, "otherTool"),
		]);

		expect(latch.error?.code).toBe("not-allowed");
		expect(fatal.calls.count).toBe(1);
		expect(other.calls.count).toBe(0);
		expect(first.ok).toBe(false);
		expect(second).toMatchObject({ ok: false });
	});

	it("keeps the first fatal error when later calls would also fail", async () => {
		const { latch, tools } = setup(true);

		await execute(tools, "unauthorizedTool");
		await execute(tools, "fatalTool");

		expect(latch.error?.code).toBe("auth-failed");
	});

	it("treats an HTTP 401 thrown by a tool as fatal auth-failed", async () => {
		const { latch, tools } = setup(true);

		await execute(tools, "unauthorizedTool");

		expect(latch.error?.code).toBe("auth-failed");
	});

	it("returns a summary and a next action for a recoverable error and keeps running tools", async () => {
		const { latch, tools, other } = setup(true);

		const outcome = await execute(tools, "flakyTool");
		const next = await execute(tools, "otherTool");

		expect(latch.error).toBeUndefined();
		expect(outcome).toMatchObject({
			ok: false,
			failure: { kind: "recoverable", summary: expect.stringContaining("flakyTool") },
		});
		expect(next).toEqual({ ok: true, data: "other-result" });
		expect(other.calls.count).toBe(1);
	});

	it("behaves like M1 without a latch: a FatalToolError is an ordinary failure and nothing is refused", async () => {
		const { tools, other } = setup(false);

		const outcome = await execute(tools, "fatalTool");
		const next = await execute(tools, "otherTool");

		expect(outcome.ok).toBe(false);
		expect(next).toEqual({ ok: true, data: "other-result" });
		expect(other.calls.count).toBe(1);
	});
});

describe("toolAvailabilityFromConfig", () => {
	it("enables web search only when the Tavily key is configured", () => {
		expect(toolAvailabilityFromConfig({ credentials: { tavily: "tvly-test" } })).toEqual({
			"web-search": true,
		});
		expect(toolAvailabilityFromConfig({ credentials: {} })).toEqual({ "web-search": false });
	});
});
