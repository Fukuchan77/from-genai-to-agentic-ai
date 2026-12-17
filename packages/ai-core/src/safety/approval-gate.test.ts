import { describe, expect, it } from "vitest";
import type { ToolRisk } from "../aci/types";
import { PlatformError } from "../errors";
import { createFakeClock } from "../ports/clock";
import { type ApprovalGate, type ApprovalToolSet, createApprovalGate } from "./approval-gate";
import { type ApprovalAuditEntry, type AuditLog, createMemoryAuditLog } from "./audit-log";
import type { RunSafety } from "./external-content";
import type { RemovedKind } from "./sanitize";

const RISKS: Readonly<Record<string, ToolRisk>> = {
	readFile: "read-only",
	writeFile: "write",
	deleteFile: "destructive",
};

/** A stand-in for a built tool set: it answers `riskOf` and `inspectInput` from tables. */
function standInTools(violations: Readonly<Record<string, readonly RemovedKind[]>> = {}) {
	const calls: { name: string; input: unknown }[] = [];
	const tools = {
		riskOf(name: string): ToolRisk {
			const risk = RISKS[name];
			if (risk === undefined) throw new Error(`unknown tool ${name}`);
			return risk;
		},
		inspectInput(name: string, input: unknown): readonly RemovedKind[] {
			calls.push({ name, input });
			return violations[name] ?? [];
		},
	} as unknown as ApprovalToolSet;
	return { tools, calls };
}

function safetyOf(tainted: boolean): RunSafety & { taint(): void } {
	let state = tainted;
	return {
		tainted: () => state,
		ingest: (params) => params.text,
		taint() {
			state = true;
		},
	};
}

/** An audit log whose writes fail while `failing` is set. */
function flakyAudit() {
	const inner = createMemoryAuditLog();
	const state = { failing: false, attempts: 0 };
	const audit: AuditLog = {
		append(entry: ApprovalAuditEntry) {
			state.attempts += 1;
			if (state.failing) throw new Error("disk full: /secret/path");
			inner.append(entry);
		},
	};
	return { audit, inner, state };
}

function setup(options: { interactive?: boolean; tainted?: boolean; secret?: Uint8Array } = {}) {
	const clock = createFakeClock(Date.UTC(2026, 11, 17, 9, 30, 0, 123));
	const audit = createMemoryAuditLog();
	const gate = createApprovalGate({ clock, audit, secret: options.secret });
	const safety = safetyOf(options.tainted ?? false);
	const { tools, calls } = standInTools();
	const binding = gate.bind({
		runId: "run-1",
		tools,
		safety,
		interactive: options.interactive ?? true,
	});
	return { clock, audit, gate, safety, tools, calls, binding };
}

describe("createApprovalGate signing key", () => {
	it("gives each gate its own 32 random bytes by default", () => {
		const first = setup().binding.secret;
		const second = setup().binding.secret;
		expect(first).toHaveLength(32);
		expect(second).toHaveLength(32);
		expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
	});

	it("keeps one key for all runs of one gate", () => {
		const { gate, safety, tools } = setup();
		const other = gate.bind({ runId: "run-2", tools, safety, interactive: true });
		const again = gate.bind({ runId: "run-3", tools, safety, interactive: true });
		expect(Buffer.from(other.secret).equals(Buffer.from(again.secret))).toBe(true);
	});

	it("uses the key it was given", () => {
		const given = new Uint8Array(32).fill(7);
		const { binding } = setup({ secret: given });
		expect([...binding.secret]).toEqual([...given]);
	});

	it("copies the given key, so changing the caller's array does not change the gate", () => {
		const given = new Uint8Array(32).fill(7);
		const { binding } = setup({ secret: given });
		given.fill(9);
		expect(binding.secret[0]).toBe(7);
		binding.secret.fill(1);
		const { gate, tools, safety } = setup({ secret: new Uint8Array(32).fill(7) });
		const first = gate.bind({ runId: "a", tools, safety, interactive: true });
		first.secret.fill(1);
		const second = gate.bind({ runId: "b", tools, safety, interactive: true });
		expect(second.secret[0]).toBe(7);
	});

	it("rejects an empty key", () => {
		expect(() =>
			createApprovalGate({
				clock: createFakeClock(),
				audit: createMemoryAuditLog(),
				secret: new Uint8Array(0),
			}),
		).toThrow(PlatformError);
	});
});

describe("ApprovalBinding.policy", () => {
	it("passes the tool's risk class to the policy", () => {
		const { binding } = setup({ interactive: true });
		expect(binding.policy("readFile", {})).toBe("not-applicable");
		expect(binding.policy("deleteFile", {})).toBe("user-approval");
	});

	it("asks for approval of a write only after the run took in external content", () => {
		const { binding, safety } = setup({ interactive: true });
		expect(binding.policy("writeFile", {})).toBe("not-applicable");
		safety.taint();
		expect(binding.policy("writeFile", {})).toBe("user-approval");
	});

	it("starts tainted when the run's safety already is", () => {
		const { binding } = setup({ interactive: true, tainted: true });
		expect(binding.policy("writeFile", {})).toBe("user-approval");
	});

	it("denies a call that needs approval when no learner is present", () => {
		const { binding } = setup({ interactive: false });
		const decision = binding.policy("deleteFile", {});
		expect(decision).toMatchObject({ type: "denied" });
		expect(binding.policy("readFile", {})).toBe("not-applicable");
	});

	it("hands the tool set's input violations to the policy, so a violating call is denied", () => {
		const clock = createFakeClock(0);
		const gate = createApprovalGate({ clock, audit: createMemoryAuditLog() });
		const { tools, calls } = standInTools({ writeFile: ["script"] });
		const binding = gate.bind({ runId: "r", tools, safety: safetyOf(false), interactive: true });
		const input = { body: "<script>x</script>" };
		const decision = binding.policy("writeFile", input);
		expect(decision).toMatchObject({ type: "denied" });
		expect(calls).toEqual([{ name: "writeFile", input }]);
		// A clean input of the same tool is not denied.
		const clean = standInTools();
		const cleanBinding = gate.bind({
			runId: "r2",
			tools: clean.tools,
			safety: safetyOf(false),
			interactive: true,
		});
		expect(cleanBinding.policy("writeFile", input)).toBe("not-applicable");
	});

	it("denies a tool the tool set does not know, without throwing", () => {
		const { binding } = setup();
		const decision = binding.policy("nope", {});
		expect(decision).toMatchObject({ type: "denied" });
	});

	it("refuses a tool set that cannot say its risk classes", () => {
		const { gate } = setup();
		expect(() =>
			gate.bind({
				runId: "r",
				tools: {} as unknown as ApprovalToolSet,
				safety: safetyOf(false),
				interactive: true,
			}),
		).toThrow(PlatformError);
	});

	it("rejects an empty run ID", () => {
		const { gate, tools, safety } = setup();
		expect(() => gate.bind({ runId: "", tools, safety, interactive: true })).toThrow(PlatformError);
		expect(() => gate.handle("")).toThrow(PlatformError);
	});
});

describe("automatic denial in the audit log", () => {
	it("records a non-interactive denial as auto-denied with the time, run, tool and input", () => {
		const { binding, audit } = setup({ interactive: false });
		binding.policy("deleteFile", { path: "a.txt" });
		const entries = audit.entries();
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			at: "2026-12-17T09:30:00.123Z",
			runId: "run-1",
			toolName: "deleteFile",
			input: { path: "a.txt" },
			decision: "auto-denied",
		});
		expect(typeof entries[0]?.reason).toBe("string");
	});

	it("records nothing for calls that are allowed or that wait for the learner", () => {
		const { binding, audit } = setup({ interactive: true });
		binding.policy("readFile", {});
		binding.policy("writeFile", {});
		binding.policy("deleteFile", {});
		expect(audit.entries()).toEqual([]);
	});

	it("records an input violation as a denial but not as an automatic denial", () => {
		const audit = createMemoryAuditLog();
		const g = createApprovalGate({ clock: createFakeClock(0), audit });
		const { tools } = standInTools({ writeFile: ["script"] });
		const binding = g.bind({ runId: "r", tools, safety: safetyOf(false), interactive: false });
		expect(binding.policy("writeFile", { body: "x" })).toMatchObject({ type: "denied" });
		expect(audit.entries()).toEqual([]);
	});

	it("still denies when the audit log cannot be written, and does not throw", () => {
		const { audit, state } = flakyAudit();
		state.failing = true;
		const gate = createApprovalGate({ clock: createFakeClock(0), audit });
		const { tools } = standInTools();
		const binding = gate.bind({ runId: "r", tools, safety: safetyOf(false), interactive: false });
		expect(binding.policy("deleteFile", {})).toMatchObject({ type: "denied" });
	});
});

describe("a failing audit log stops new approvals", () => {
	it("denies a call that needs approval once a write has failed, and never echoes the error", () => {
		const { audit, state } = flakyAudit();
		const gate = createApprovalGate({ clock: createFakeClock(0), audit });
		const { tools } = standInTools();
		const safety = safetyOf(false);
		const interactive = gate.bind({ runId: "r", tools, safety, interactive: true });
		const offline = gate.bind({ runId: "q", tools, safety, interactive: false });
		expect(interactive.policy("deleteFile", {})).toBe("user-approval");

		state.failing = true;
		// A write that fails (the automatic denial of another run) makes the gate stop approving.
		offline.policy("deleteFile", {});
		const decision = interactive.policy("deleteFile", { path: "a.txt" });
		expect(decision).toMatchObject({ type: "denied" });
		expect(JSON.stringify(decision)).not.toMatch(/disk full|secret|a\.txt/);
		// Calls that never need approval are unaffected.
		expect(interactive.policy("readFile", {})).toBe("not-applicable");
	});

	it("approves again after the log accepts a write", () => {
		const { audit, state, inner } = flakyAudit();
		const gate = createApprovalGate({ clock: createFakeClock(0), audit });
		const { tools } = standInTools();
		const safety = safetyOf(false);
		const interactive = gate.bind({ runId: "r", tools, safety, interactive: true });
		const offline = gate.bind({ runId: "q", tools, safety, interactive: false });

		state.failing = true;
		offline.policy("deleteFile", {});
		expect(interactive.policy("deleteFile", {})).toMatchObject({ type: "denied" });

		state.failing = false;
		// The denial that was refused above tries the log again; it is the write that succeeds.
		expect(interactive.policy("deleteFile", {})).toMatchObject({ type: "denied" });
		expect(inner.entries().some((e) => e.decision === "denied" && e.runId === "r")).toBe(true);
		expect(interactive.policy("deleteFile", {})).toBe("user-approval");
	});

	it("stops approvals after a failed write of a learner's decision", () => {
		const { audit, state } = flakyAudit();
		const gate = createApprovalGate({ clock: createFakeClock(0), audit });
		const { tools } = standInTools();
		const binding = gate.bind({
			runId: "r",
			tools,
			safety: safetyOf(false),
			interactive: true,
		});
		state.failing = true;
		expect(() =>
			gate.record({
				runId: "r",
				approvalId: "a1",
				toolName: "deleteFile",
				input: {},
				decision: "approved",
			}),
		).toThrow("disk full");
		expect(binding.policy("deleteFile", {})).toMatchObject({ type: "denied" });
	});
});

describe("onRequested", () => {
	const part = {
		approvalId: "ap-1",
		toolCallId: "call-1",
		toolName: "deleteFile",
		input: { path: "a.txt" },
	};

	it("issues each request to the ledger, bound to its run, call and input", () => {
		const { binding, gate } = setup();
		expect(
			binding.onRequested([part, { ...part, approvalId: "ap-2", toolCallId: "call-2" }]),
		).toEqual([]);
		expect(
			gate.ledger.consume({
				runId: "run-1",
				approvalId: "ap-1",
				toolCallId: "call-1",
				input: { path: "a.txt" },
			}),
		).toEqual({ ok: true });
		expect(
			gate.ledger.consume({
				runId: "run-1",
				approvalId: "ap-2",
				toolCallId: "call-2",
				input: { path: "other.txt" },
			}),
		).toEqual({ ok: false, reason: "input-mismatch" });
	});

	it("refuses a request whose approval ID was issued before, and keeps the first one", () => {
		const { binding, gate } = setup();
		binding.onRequested([part]);
		const refusals = binding.onRequested([{ ...part, input: { path: "evil.txt" } }]);
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toMatchObject({ approvalId: "ap-1", toolCallId: "call-1" });
		expect(JSON.stringify(refusals)).not.toMatch(/evil|a\.txt/);
		expect(
			gate.ledger.consume({
				runId: "run-1",
				approvalId: "ap-1",
				toolCallId: "call-1",
				input: { path: "a.txt" },
			}),
		).toEqual({ ok: true });
	});

	it("refuses requests for a run that has expired, and issues the others", () => {
		const { binding, gate } = setup();
		gate.ledger.expireRun("run-1", "idle");
		const refusals = binding.onRequested([part]);
		expect(refusals.map((r) => r.approvalId)).toEqual(["ap-1"]);
		const second = gate.bind({
			runId: "run-9",
			tools: standInTools().tools,
			safety: safetyOf(false),
			interactive: true,
		});
		expect(second.onRequested([{ ...part, approvalId: "ap-9" }])).toEqual([]);
	});

	it("refuses a request whose input the ledger cannot bind", () => {
		const { binding } = setup();
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		const refusals = binding.onRequested([{ ...part, input: circular }]);
		expect(refusals).toHaveLength(1);
	});
});

describe("ApprovalGateHandle.approvalIdOf", () => {
	function consume(gate: ApprovalGate, runId: string, approvalId: string, toolCallId: string) {
		return gate.ledger.consume({ runId, approvalId, toolCallId, input: {} });
	}

	it("finds the consumed approval of a call of the bound run", () => {
		const { binding, gate } = setup();
		binding.onRequested([
			{ approvalId: "ap-1", toolCallId: "call-1", toolName: "deleteFile", input: {} },
		]);
		expect(binding.handle.approvalIdOf("call-1")).toBeUndefined();
		consume(gate, "run-1", "ap-1", "call-1");
		expect(binding.handle.approvalIdOf("call-1")).toBe("ap-1");
		expect(binding.handle.approvalIdOf("call-2")).toBeUndefined();
	});

	it("never returns another run's approval, even for the same call ID", () => {
		const { binding, gate, tools, safety } = setup();
		const other = gate.bind({ runId: "run-2", tools, safety, interactive: true });
		other.onRequested([
			{ approvalId: "ap-x", toolCallId: "call-1", toolName: "deleteFile", input: {} },
		]);
		consume(gate, "run-2", "ap-x", "call-1");
		expect(other.handle.approvalIdOf("call-1")).toBe("ap-x");
		expect(binding.handle.approvalIdOf("call-1")).toBeUndefined();
	});

	it("serves a handle made before the binding, for the tool set that is built first", () => {
		const { binding, gate } = setup();
		const early = gate.handle("run-1");
		binding.onRequested([
			{ approvalId: "ap-1", toolCallId: "call-1", toolName: "deleteFile", input: {} },
		]);
		consume(gate, "run-1", "ap-1", "call-1");
		expect(early.approvalIdOf("call-1")).toBe("ap-1");
		expect(early.gate).toBe(gate);
		expect(binding.handle.gate).toBe(gate);
		expect(early.runId).toBe("run-1");
	});
});

describe("ApprovalGate.record", () => {
	it("stamps entries with the gate's clock", () => {
		const { gate, audit, clock } = setup();
		clock.advanceBy(1000);
		gate.record({
			runId: "run-1",
			approvalId: "ap-1",
			toolName: "deleteFile",
			input: { path: "a.txt" },
			decision: "approved",
		});
		gate.record({
			runId: "run-1",
			approvalId: "ap-2",
			toolName: "deleteFile",
			input: {},
			decision: "rejected",
			reason: "input-mismatch",
		});
		const entries = audit.entries();
		expect(entries.map((e) => e.decision)).toEqual(["approved", "rejected"]);
		expect(entries[0]?.at).toBe("2026-12-17T09:30:01.123Z");
		expect(entries[1]?.reason).toBe("input-mismatch");
	});
});
