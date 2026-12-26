import { loadPlatformConfig } from "@platform/ai-core/config";
import { systemClock } from "@platform/ai-core/ports";
import {
	type ApprovalGate,
	createApprovalGate,
	createJsonlAuditLog,
	type PendingRun,
} from "@platform/ai-core/safety";
import { resolveRepositoryPath } from "./platform";
import { getSessionRegistry, type SessionRegistry } from "./sessions";

// The server-side state of human approval: the one gate that signs, matches and audits approval
// requests, and the runs that stopped to wait for an answer. Both live in this process only, so a
// restart drops the waiting runs together with the key that signed their requests.
//
// `./platform` brings `server-only` with it, so neither can reach a client bundle.

const APPROVAL_GATE_KEY = Symbol.for("from-genai-to-agentic-ai.approval-gate");

type ApprovalGateHolder = { [APPROVAL_GATE_KEY]?: ApprovalGate };

/**
 * The shared gate, kept on `globalThis` like the platform: a run is started by one route and resumed
 * by another, and a second gate would have neither its ledger nor its signing key. No key is passed,
 * so each gate signs with random bytes of its own. The audit log is `APPROVAL_AUDIT_PATH`, relative
 * to the repository root.
 */
export function getApprovalGate(): ApprovalGate {
	const holder = globalThis as ApprovalGateHolder;
	const existing = holder[APPROVAL_GATE_KEY];
	if (existing) return existing;
	const { approval } = loadPlatformConfig(process.env);
	const created = createApprovalGate({
		clock: systemClock,
		audit: createJsonlAuditLog(resolveRepositoryPath(approval.auditPath)),
	});
	holder[APPROVAL_GATE_KEY] = created;
	return created;
}

/** Test seam: installs `gate` as the shared one, or clears it with `undefined`. */
export function setApprovalGateForTesting(gate: ApprovalGate | undefined): void {
	const holder = globalThis as ApprovalGateHolder;
	if (gate) holder[APPROVAL_GATE_KEY] = gate;
	else delete holder[APPROVAL_GATE_KEY];
}

/**
 * Ends the wait of a run that will not be resumed: none of its requests can be used any more, and
 * each is written to the audit log as `expired`. Never throws for a log that cannot be written.
 * `idle` is a run nobody answered in time; `aborted` is one the learner or the request cut off.
 */
export function expirePendingRun(pending: PendingRun, reason: "aborted" | "idle"): void {
	const gate = getApprovalGate();
	const { runId, approvals } = pending;
	gate.ledger.expireRun(runId, reason);
	for (const { approvalId, toolName, input } of approvals) {
		try {
			gate.record({ runId, approvalId, toolName, input, decision: "expired", reason });
		} catch {
			// Nothing runs either way, and the gate remembers that its log is failing.
		}
	}
}

/**
 * The runs waiting for approval. One that waits longer than `APPROVAL_IDLE_TIMEOUT_MS` is expired;
 * no timer watches for that, so every call sweeps, and an abandoned run does not stay in memory
 * unrecorded until someone asks for that very run. Take a run out with `take` before resuming it,
 * and put it back with `restore`, which keeps its deadline.
 */
export function getPendingRuns(): SessionRegistry<PendingRun> {
	const { approval } = loadPlatformConfig(process.env);
	const registry = getSessionRegistry<PendingRun>("safety-pending", {
		clock: systemClock,
		idleTimeoutMs: approval.idleTimeoutMs,
		onDispose: (_runId, pending) => expirePendingRun(pending, "idle"),
	});
	registry.sweep();
	return registry;
}
