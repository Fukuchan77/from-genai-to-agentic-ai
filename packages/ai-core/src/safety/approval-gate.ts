import { randomBytes } from "node:crypto";
import type { GuardedToolSet, ToolRisk } from "../aci/types";
import { PlatformError } from "../errors";
import type { Clock } from "../ports/clock";
import { type ApprovalLedger, createApprovalLedger } from "./approval-ledger";
import { type ApprovalDecision, decideApproval } from "./approval-policy";
import type { ApprovalAuditEntry, AuditDecision, AuditLog } from "./audit-log";
import type { RunSafety } from "./external-content";
import type { RemovedKind } from "./sanitize";

/**
 * A tool set the gate can be bound to: a guarded set that also says how risky each tool is and
 * which disallowed values an input holds in its outbound text fields. `buildToolSet` provides both.
 */
export type ApprovalToolSet = GuardedToolSet & {
	/** The risk class of a registered tool. Throws for a name that is not registered. */
	riskOf(toolName: string): ToolRisk;
	/** Kinds of disallowed values in the tool's outbound text fields; empty when the input is clean. */
	inspectInput(toolName: string, input: unknown): readonly RemovedKind[];
};

/** One approval request as the stream reports it, with the call it belongs to. */
export interface ApprovalRequestedPart {
	readonly approvalId: string;
	readonly toolCallId: string;
	readonly toolName: string;
	readonly input: unknown;
}

/** An approval request the gate did not issue. The reason is a fixed sentence, never the input. */
export interface ApprovalRefusal {
	readonly approvalId: string;
	readonly toolCallId: string;
	readonly reason: string;
}

/** What a tool set needs from the gate for the run it was built for. */
export interface ApprovalGateHandle {
	/** The gate that produced this handle, for checking that two parts belong to one gate. */
	readonly gate: ApprovalGate;
	readonly runId: string;
	/** The approval ID that was consumed for a tool call of this run; nothing for other runs' calls. */
	approvalIdOf(toolCallId: string): string | undefined;
}

export interface ApprovalBinding {
	readonly runId: string;
	readonly handle: ApprovalGateHandle;
	/** Decides, for one tool call, whether it runs, needs the learner's approval, or is denied. */
	policy(toolName: string, input: unknown): ApprovalDecision;
	/** The key that signs approval requests of this gate. */
	readonly secret: Uint8Array;
	/**
	 * Records each approval request in the ledger. A request the ledger refuses (an ID issued
	 * before, or a run that has expired) is not issued and is returned as a refusal, which the
	 * caller treats as a denial; this never throws.
	 */
	onRequested(parts: readonly ApprovalRequestedPart[]): readonly ApprovalRefusal[];
}

export interface ApprovalDecisionRecord {
	readonly runId: string;
	readonly approvalId: string;
	readonly toolName: string;
	readonly input: unknown;
	readonly decision: AuditDecision;
	readonly reason?: string;
}

export interface ApprovalGate {
	readonly ledger: ApprovalLedger;
	bind(run: {
		readonly runId: string;
		readonly tools: ApprovalToolSet;
		readonly safety: RunSafety;
		readonly interactive: boolean;
	}): ApprovalBinding;
	/** The handle a tool set takes as `runtime.gate`; pass the same run ID to `bind`. */
	handle(runId: string): ApprovalGateHandle;
	/**
	 * Writes one decision to the audit log, stamped with the gate's clock, and throws when it cannot
	 * be written. A failed write also makes the gate refuse new approvals until a write succeeds.
	 */
	record(entry: ApprovalDecisionRecord): void;
}

export interface ApprovalGateDeps {
	readonly clock: Clock;
	readonly audit: AuditLog;
	/** The signing key. Defaults to 32 random bytes that belong to this gate alone. */
	readonly secret?: Uint8Array | undefined;
}

const SECRET_BYTES = 32;

// Fixed sentences: a denial reason goes back to the model and into logs, so it never echoes the
// tool input or an error message.
const REASON_AUDIT_UNAVAILABLE =
	"This action needs the learner's approval, but the approval record cannot be written right now, so it was denied.";
const REASON_UNKNOWN_TOOL = "The tool could not be checked for approval, so the call was denied.";
const REASON_NOT_ISSUED = "The approval request could not be recorded, so it was not issued.";

function requireText(value: unknown, what: string): string {
	if (typeof value !== "string" || value.length === 0) {
		throw new PlatformError("invalid-request", `${what} must be a non-empty string.`);
	}
	return value;
}

/**
 * Bundles the approval policy, the ledger, the signing key and the audit log. One gate serves
 * many runs; each run gets its own binding. The audit log is the record of every decision: when it
 * cannot be written, the gate stops creating approvals instead of approving without a record.
 */
export function createApprovalGate(deps: ApprovalGateDeps): ApprovalGate {
	if (deps.secret !== undefined && deps.secret.length === 0) {
		throw new PlatformError("invalid-request", "The approval signing key must not be empty.");
	}
	const secret =
		deps.secret === undefined
			? new Uint8Array(randomBytes(SECRET_BYTES))
			: Uint8Array.from(deps.secret);
	const ledger = createApprovalLedger();
	// True after a failed write, until the next successful one.
	let auditFailing = false;

	function record(entry: ApprovalDecisionRecord): void {
		try {
			const full: ApprovalAuditEntry = {
				at: new Date(deps.clock.now()).toISOString(),
				runId: entry.runId,
				approvalId: entry.approvalId,
				toolName: entry.toolName,
				input: entry.input,
				decision: entry.decision,
				...(entry.reason === undefined ? {} : { reason: entry.reason }),
			};
			deps.audit.append(full);
			auditFailing = false;
		} catch (error) {
			auditFailing = true;
			throw error;
		}
	}

	function handle(runId: string): ApprovalGateHandle {
		const bound = requireText(runId, "The run ID");
		const self: ApprovalGateHandle = {
			gate,
			runId: bound,
			approvalIdOf: (toolCallId) => ledger.approvalIdOf(bound, toolCallId),
		};
		return self;
	}

	function bind(run: Parameters<ApprovalGate["bind"]>[0]): ApprovalBinding {
		const runId = requireText(run.runId, "The run ID");
		const { tools, safety, interactive } = run;
		if (typeof tools.riskOf !== "function" || typeof tools.inspectInput !== "function") {
			throw new PlatformError(
				"invalid-request",
				"The tool set must provide riskOf and inspectInput to be bound to an approval gate.",
			);
		}

		/** Records a denial the gate made itself. The call is denied either way, so a failed write is
		 * only held in `auditFailing`. A call denied before any request has no approval ID. */
		function tryRecord(
			toolName: string,
			input: unknown,
			decision: "denied" | "auto-denied",
			reason: string,
		): void {
			try {
				record({ runId, approvalId: "", toolName, input, decision, reason });
			} catch {
				// Held in `auditFailing` by `record`.
			}
		}

		function policy(toolName: string, input: unknown): ApprovalDecision {
			let risk: ToolRisk;
			let violations: readonly RemovedKind[];
			try {
				risk = tools.riskOf(toolName);
				violations = tools.inspectInput(toolName, input);
			} catch {
				return { type: "denied", reason: REASON_UNKNOWN_TOOL };
			}
			const decision = decideApproval({
				risk,
				tainted: safety.tainted(),
				interactive,
				inputViolations: violations,
			});
			if (decision === "user-approval") {
				if (!auditFailing) return decision;
				// The denial is written to the log too; if that write succeeds the log works again and
				// the next call is decided normally.
				tryRecord(toolName, input, "denied", REASON_AUDIT_UNAVAILABLE);
				return { type: "denied", reason: REASON_AUDIT_UNAVAILABLE };
			}
			if (typeof decision === "object") {
				// A denial comes before any approval request, so the SDK does not ask about the call
				// again when a run resumes. `auto-denied` tells a reader of the log that nobody was there
				// to ask; a disallowed value is denied with a learner present too.
				const recorded = violations.length > 0 ? "denied" : "auto-denied";
				tryRecord(toolName, input, recorded, decision.reason);
			}
			return decision;
		}

		function onRequested(parts: readonly ApprovalRequestedPart[]): readonly ApprovalRefusal[] {
			const refusals: ApprovalRefusal[] = [];
			for (const part of parts) {
				try {
					ledger.issue({
						runId,
						approvalId: part.approvalId,
						toolCallId: part.toolCallId,
						toolName: part.toolName,
						input: part.input,
					});
				} catch {
					// An approval ID issued before, or a run that has already expired: the request
					// must not become usable, so it is refused.
					refusals.push({
						approvalId: part.approvalId,
						toolCallId: part.toolCallId,
						reason: REASON_NOT_ISSUED,
					});
				}
			}
			return refusals;
		}

		return { runId, handle: handle(runId), policy, secret: Uint8Array.from(secret), onRequested };
	}

	const gate: ApprovalGate = { ledger, bind, handle, record };
	return gate;
}
