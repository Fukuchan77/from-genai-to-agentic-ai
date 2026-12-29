import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	type ApprovalGate,
	createApprovalGate,
	createJsonlAuditLog,
	createMemoryAuditLog,
	type PendingRun,
	recordDecision,
} from "@platform/ai-core/safety";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	endAnsweredRun,
	expirePendingRun,
	getApprovalGate,
	getPendingRuns,
	holdAnsweredRun,
	setApprovalGateForTesting,
	type WaitingRun,
} from "./safety";
import { getSessionRegistry, resetSessionRegistriesForTesting } from "./sessions";

// Only observes the file the gate's log is opened on; the real log is still built.
vi.mock("@platform/ai-core/safety", async (importOriginal) => {
	const original = await importOriginal<typeof import("@platform/ai-core/safety")>();
	return { ...original, createJsonlAuditLog: vi.fn(original.createJsonlAuditLog) };
});

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "..");
const START = Date.parse("2026-10-18T00:00:00.000Z");
const IDLE_MS = 5_000;
const MODEL_ID = "mock:general-v1";

type Gate = ApprovalGate;
type BindRun = Parameters<Gate["bind"]>[0];

let directory: string;
let auditPath: string;

beforeEach(async () => {
	// Every test writes its audit log here, never into the repository.
	directory = await mkdtemp(path.join(tmpdir(), "safety-audit-"));
	auditPath = path.join(directory, "nested", "approvals.jsonl");
	vi.stubEnv("APPROVAL_AUDIT_PATH", auditPath);
	vi.stubEnv("APPROVAL_IDLE_TIMEOUT_MS", String(IDLE_MS));
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(START);
});

afterEach(async () => {
	setApprovalGateForTesting(undefined);
	resetSessionRegistriesForTesting();
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.mocked(createJsonlAuditLog).mockClear();
	await rm(directory, { recursive: true, force: true });
});

function pendingRun(runId: string, inputs: readonly unknown[] = [{ path: "a.txt" }]): PendingRun {
	return {
		runId,
		messages: [],
		approvals: inputs.map((input, index) => ({
			approvalId: `${runId}-approval-${index + 1}`,
			toolCallId: `call-${index + 1}`,
			toolName: "deleteFile",
			input,
		})),
		taint: false,
		usedSteps: 1,
		usedTokens: { input: 1, output: 1, cacheRead: 0, reasoning: 0 },
		usedMs: 1,
		toolsCalled: ["deleteFile"],
		readOnly: false,
		traceParent: undefined,
	};
}

/** What a start route does when a run stops: the requests are in the ledger, the run is kept. */
function park(pending: PendingRun, gate: Gate = getApprovalGate()): void {
	for (const { approvalId, toolCallId, toolName, input } of pending.approvals) {
		gate.ledger.issue({ runId: pending.runId, approvalId, toolCallId, toolName, input });
	}
	getPendingRuns().create(pending.runId, () => ({ pending, modelId: MODEL_ID }));
}

function consume(gate: Gate, pending: PendingRun, index = 0) {
	const approval = pending.approvals[index];
	if (!approval) throw new Error("no such approval");
	const { approvalId, toolCallId, input } = approval;
	return gate.ledger.consume({ runId: pending.runId, approvalId, toolCallId, input });
}

async function audited(): Promise<Record<string, unknown>[]> {
	const text = await readFile(auditPath, "utf8").catch(() => "");
	return text
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function secretOf(gate: Gate): Uint8Array {
	return gate.bind({
		runId: "run-secret",
		tools: { riskOf: () => "read-only", inspectInput: () => [] } as unknown as BindRun["tools"],
		safety: { tainted: () => false } as unknown as BindRun["safety"],
		interactive: true,
	}).secret;
}

describe("getApprovalGate", () => {
	it("returns one gate for the process, so the key and the ledger outlive a request", () => {
		expect(getApprovalGate()).toBe(getApprovalGate());
	});

	it("keeps the gate across a reload of the module", async () => {
		const first = getApprovalGate();

		vi.resetModules();
		const reloaded = await import("./safety");

		expect(reloaded.getApprovalGate()).toBe(first);
	});

	it("signs with a fresh random key of 32 bytes, never a configured one", () => {
		const first = secretOf(getApprovalGate());
		setApprovalGateForTesting(undefined);
		const second = secretOf(getApprovalGate());

		expect(first).toHaveLength(32);
		expect(second).toHaveLength(32);
		expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
	});

	it("appends decisions to the file named by APPROVAL_AUDIT_PATH, stamped with the time", async () => {
		getApprovalGate().record({
			runId: "run-1",
			approvalId: "approval-1",
			toolName: "deleteFile",
			input: { path: "a.txt" },
			decision: "approved",
		});

		expect(await audited()).toEqual([
			{
				at: "2026-10-18T00:00:00.000Z",
				runId: "run-1",
				approvalId: "approval-1",
				toolName: "deleteFile",
				input: { path: "a.txt" },
				decision: "approved",
			},
		]);
	});

	it("resolves a relative audit path against the repository root, not the working directory", () => {
		vi.stubEnv("APPROVAL_AUDIT_PATH", undefined);

		getApprovalGate();

		expect(createJsonlAuditLog).toHaveBeenCalledExactlyOnceWith(
			path.join(REPO_ROOT, "var", "audit", "approvals.jsonl"),
		);
	});

	it("hands out the gate a test installed, and builds its own again once it is removed", () => {
		const installed = createApprovalGate({
			clock: { now: () => START, timeoutSignal: () => new AbortController().signal },
			audit: createMemoryAuditLog(),
			secret: new Uint8Array(32).fill(7),
		});

		setApprovalGateForTesting(installed);
		expect(getApprovalGate()).toBe(installed);

		setApprovalGateForTesting(undefined);
		expect(getApprovalGate()).not.toBe(installed);
	});
});

describe("getPendingRuns", () => {
	it("is the process-wide registry of runs awaiting approval", () => {
		const registry = getPendingRuns();

		expect(getPendingRuns()).toBe(registry);
		expect(
			getSessionRegistry<WaitingRun>("safety-pending", {
				clock: { now: () => START },
				idleTimeoutMs: 1,
			}),
		).toBe(registry);
	});

	it("keeps a run until it has waited longer than APPROVAL_IDLE_TIMEOUT_MS", async () => {
		const pending = pendingRun("run-1");
		park(pending);

		vi.setSystemTime(START + IDLE_MS);

		// The approval request may not name a model, so the run has to remember the one it started on.
		expect(getPendingRuns().get("run-1")).toEqual({ pending, modelId: MODEL_ID });
		expect(await audited()).toEqual([]);
	});

	it("expires every approval of an idle run and writes each to the audit log", async () => {
		const pending = pendingRun("run-1", [{ path: "a.txt" }, { path: "b.txt" }]);
		park(pending);

		vi.setSystemTime(START + IDLE_MS + 1);

		expect(getPendingRuns().take("run-1")).toBeUndefined();
		expect(consume(getApprovalGate(), pending, 0)).toEqual({ ok: false, reason: "expired" });
		expect(consume(getApprovalGate(), pending, 1)).toEqual({ ok: false, reason: "expired" });
		expect(await audited()).toEqual(
			pending.approvals.map(({ approvalId, toolName, input }) => ({
				at: "2026-10-18T00:00:05.001Z",
				runId: "run-1",
				approvalId,
				toolName,
				input,
				decision: "expired",
				reason: "idle",
			})),
		);
	});

	it("expires an idle run nobody asks about again, on the next use of the registry", async () => {
		const pending = pendingRun("run-1");
		park(pending);

		vi.setSystemTime(START + IDLE_MS + 1);
		expect(getPendingRuns().size()).toBe(0);

		expect(consume(getApprovalGate(), pending)).toEqual({ ok: false, reason: "expired" });
		expect(await audited()).toMatchObject([{ runId: "run-1", decision: "expired" }]);
	});

	it("expires into the gate that is current when the run goes, not the one of its first use", async () => {
		getPendingRuns();
		const audit = createMemoryAuditLog();
		const gate = createApprovalGate({
			clock: { now: () => Date.now(), timeoutSignal: () => new AbortController().signal },
			audit,
		});
		setApprovalGateForTesting(gate);
		const pending = pendingRun("run-1");
		park(pending, gate);

		vi.setSystemTime(START + IDLE_MS + 1);
		getPendingRuns();

		expect(consume(gate, pending)).toEqual({ ok: false, reason: "expired" });
		expect(audit.entries()).toMatchObject([{ runId: "run-1", decision: "expired" }]);
		expect(await audited()).toEqual([]);
	});
});

describe("expirePendingRun", () => {
	it("keeps the decisions the learner had already given when the run expires", async () => {
		const pending = pendingRun("run-1", [{ path: "a.txt" }, { path: "b.txt" }, { path: "c.txt" }]);
		park(pending);
		const taken = getPendingRuns().take("run-1");
		if (!taken) throw new Error("the run is not waiting");
		const denied = recordDecision(taken.value.pending, "run-1-approval-1", false);
		const decided = recordDecision(denied, "run-1-approval-2", true);
		getPendingRuns().restore("run-1", {
			value: { ...taken.value, pending: decided },
			lastActive: taken.lastActive,
		});

		vi.setSystemTime(START + IDLE_MS + 1);
		getPendingRuns();

		const entries = await audited();
		expect(entries.map(({ approvalId, decision }) => [approvalId, decision])).toEqual([
			["run-1-approval-1", "denied"],
			["run-1-approval-2", "expired"],
			["run-1-approval-3", "expired"],
		]);
		expect(entries[0]).not.toHaveProperty("reason");
		// An approved action that never ran must not read like one nobody answered.
		expect(entries[1]?.reason).toBe(
			"The learner approved this action, but the run ended first (idle), so it was not run.",
		);
		expect(entries[2]?.reason).toBe("idle");
	});

	it("records a run once, also when it is expired again after the registry did", async () => {
		const pending = pendingRun("run-1");
		park(pending);
		const taken = getPendingRuns().take("run-1");
		if (!taken) throw new Error("the run is not waiting");

		vi.setSystemTime(START + IDLE_MS + 1);
		expect(getPendingRuns().restore("run-1", taken)).toBe(false);
		expirePendingRun(taken.value.pending, "aborted");

		expect(await audited()).toMatchObject([{ decision: "expired", reason: "idle" }]);
	});

	it("expires a run that was cut off and records why", async () => {
		const gate = getApprovalGate();
		const pending = pendingRun("run-1");
		gate.ledger.issue({
			runId: "run-1",
			approvalId: "run-1-approval-1",
			toolCallId: "call-1",
			toolName: "deleteFile",
			input: { path: "a.txt" },
		});

		expirePendingRun(pending, "aborted");

		expect(consume(gate, pending)).toEqual({ ok: false, reason: "expired" });
		expect(await audited()).toMatchObject([
			{ approvalId: "run-1-approval-1", decision: "expired", reason: "aborted" },
		]);
	});

	it("still expires the ledger and records the others when one request cannot be recorded", async () => {
		const gate = getApprovalGate();
		// The audit log refuses a bigint rather than record something else in its place.
		const pending = pendingRun("run-1", [{ size: 1n }, { path: "b.txt" }]);
		for (const { approvalId, toolCallId, toolName, input } of pending.approvals) {
			gate.ledger.issue({ runId: "run-1", approvalId, toolCallId, toolName, input });
		}

		expect(() => expirePendingRun(pending, "idle")).not.toThrow();

		expect(consume(gate, pending, 0)).toEqual({ ok: false, reason: "expired" });
		expect(await audited()).toMatchObject([{ approvalId: "run-1-approval-2" }]);
	});
});

describe("holdAnsweredRun and endAnsweredRun", () => {
	/** A run whose only request was approved, taken out of the registry as an answer does. */
	function answered(runId: string): PendingRun {
		const pending = pendingRun(runId);
		park(pending);
		getPendingRuns().take(runId);
		return recordDecision(pending, `${runId}-approval-1`, true);
	}

	it("gives the run back to its holder when nobody ended it", async () => {
		const release = holdAnsweredRun(answered("run-1"));

		expect(release()).toBe(true);
		expect(endAnsweredRun("run-1")).toBe(false);
		expect(await audited()).toEqual([]);
	});

	it("ends a held run with its decisions, once, and tells the holder", async () => {
		const pending = answered("run-1");
		const release = holdAnsweredRun(pending);

		expect(endAnsweredRun("run-1")).toBe(true);
		expect(endAnsweredRun("run-1")).toBe(false);

		expect(release()).toBe(false);
		expect(consume(getApprovalGate(), pending)).toEqual({ ok: false, reason: "expired" });
		expect(await audited()).toEqual([
			expect.objectContaining({
				approvalId: "run-1-approval-1",
				toolName: "deleteFile",
				decision: "expired",
				reason: expect.stringContaining("the run ended first (aborted)"),
			}),
		]);
	});

	it("leaves the other held runs alone", () => {
		const release = holdAnsweredRun(answered("run-1"));
		holdAnsweredRun(answered("run-2"));

		endAnsweredRun("run-2");

		expect(release()).toBe(true);
	});

	it("finds a held run after a reload of the module, as another route's bundle would", async () => {
		const release = holdAnsweredRun(answered("run-1"));
		vi.resetModules();
		const reloaded = await import("./safety");

		expect(reloaded.endAnsweredRun("run-1")).toBe(true);
		expect(release()).toBe(false);
	});
});
