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

/** A run waiting for approval, with what resuming it needs beside the run itself. */
export interface WaitingRun {
	readonly pending: PendingRun;
	/** The catalog ID the run was started with: an approval request may not name a model. */
	readonly modelId: string;
}

const approvedButEnded = (reason: "aborted" | "idle") =>
	`The learner approved this action, but the run ended first (${reason}), so it was not run.`;

/**
 * Ends the wait of a run that will not be resumed: none of its requests can be used any more, and
 * each is written to the audit log. A refusal the learner had already given is recorded as `denied`;
 * everything else is `expired`, with a reason that tells an approved action from an unanswered one.
 * A run that has already expired is not recorded again. Never throws for a log that cannot be
 * written. `idle` is a run nobody answered in time; `aborted` is one the learner or the request cut
 * off.
 */
export function expirePendingRun(pending: PendingRun, reason: "aborted" | "idle"): void {
	const gate = getApprovalGate();
	const { runId, approvals } = pending;
	if (gate.ledger.expireRun(runId, reason) === 0) return;
	for (const { approvalId, toolName, input, decision } of approvals) {
		const outcome =
			decision === false
				? ({ decision: "denied" } as const)
				: ({ decision: "expired", reason: decision ? approvedButEnded(reason) : reason } as const);
		try {
			gate.record({ runId, approvalId, toolName, input, ...outcome });
		} catch {
			// Nothing runs either way. The entry is lost, and the gate offers no approval until its log
			// takes an entry again.
		}
	}
}

const ANSWERED_RUNS_KEY = Symbol.for("from-genai-to-agentic-ai.answered-safety-runs");

type AnsweredRunsHolder = { [ANSWERED_RUNS_KEY]?: Map<string, PendingRun> };

/** Kept on `globalThis` like the gate: one route holds a run here and another one ends it. */
function answeredRuns(): Map<string, PendingRun> {
	const holder = globalThis as AnsweredRunsHolder;
	holder[ANSWERED_RUNS_KEY] ??= new Map();
	return holder[ANSWERED_RUNS_KEY];
}

/**
 * Holds a run whose last answer is in while its resume is prepared. The run is out of the registry
 * then, so without this nobody who ends it could see its requests or what the learner decided. The
 * returned function gives the run back: `false` means it was ended meanwhile, its decisions are in
 * the audit log already, and it must be neither resumed nor put back.
 */
export function holdAnsweredRun(answered: PendingRun): () => boolean {
	const runs = answeredRuns();
	const { runId } = answered;
	runs.set(runId, answered);
	return () => runs.get(runId) === answered && runs.delete(runId);
}

/** Ends a run held by `holdAnsweredRun` as one the learner cut off; `false` when none is held. */
export function endAnsweredRun(runId: string): boolean {
	const runs = answeredRuns();
	const answered = runs.get(runId);
	if (answered === undefined) return false;
	runs.delete(runId);
	expirePendingRun(answered, "aborted");
	return true;
}

/**
 * The runs waiting for approval. One that waits longer than `APPROVAL_IDLE_TIMEOUT_MS` is expired;
 * no timer watches for that, so every call sweeps, and an abandoned run does not stay in memory
 * unrecorded until someone asks for that very run. Take a run out with `take` before resuming it,
 * and put it back with `restore`, which keeps its deadline.
 */
export function getPendingRuns(): SessionRegistry<WaitingRun> {
	const { approval } = loadPlatformConfig(process.env);
	const registry = getSessionRegistry<WaitingRun>("safety-pending", {
		clock: systemClock,
		idleTimeoutMs: approval.idleTimeoutMs,
		onDispose: (_runId, { pending }) => expirePendingRun(pending, "idle"),
	});
	registry.sweep();
	return registry;
}
