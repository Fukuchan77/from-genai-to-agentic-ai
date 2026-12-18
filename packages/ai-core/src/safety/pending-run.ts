import type { ModelMessage } from "ai";
import type { LoopLimits } from "../agents/guarded-agent";
import type { StopReason } from "../agents/stop-reason";
import { PlatformError } from "../errors";

/** One approval request a stopped run is waiting on; `decision` is unset until a person answers. */
export interface PendingApproval {
	readonly approvalId: string;
	readonly toolCallId: string;
	readonly toolName: string;
	readonly input: unknown;
	readonly decision?: boolean;
}

/**
 * What the server keeps of a run that stopped for approval, so a later request can continue it.
 * The used counters cover only the time the run actually worked: the wait for a person's decision
 * is never added to `usedMs`.
 */
export interface PendingRun {
	readonly runId: string;
	readonly messages: readonly ModelMessage[];
	readonly approvals: readonly PendingApproval[];
	/** True once the run read external content; the resumed run starts tainted. */
	readonly taint: boolean;
	readonly usedSteps: number;
	readonly usedTokens: number;
	readonly usedMs: number;
	readonly readOnly: boolean;
	/** W3C traceparent of the run's root span; the resumed run continues the same trace. */
	readonly traceParent: string | undefined;
}

/** What is left of each loop limit after the work already done. */
export interface RemainingBudget {
	readonly steps: number;
	readonly tokens: number;
	readonly ms: number;
}

/**
 * Records one decision and returns the updated run; the input run is not changed. Rejects an
 * approval ID the run never issued and an approval that already has a decision, so a replayed or
 * forged answer cannot flip an earlier one.
 */
export function recordDecision(run: PendingRun, approvalId: string, approved: boolean): PendingRun {
	const index = run.approvals.findIndex((approval) => approval.approvalId === approvalId);
	const target = run.approvals[index];
	if (target === undefined) {
		throw new PlatformError("invalid-request", "The approval ID does not belong to this run.", {
			reason: "unknown",
		});
	}
	if (target.decision !== undefined) {
		throw new PlatformError("invalid-request", "The approval already has a decision.", {
			reason: "already-decided",
		});
	}
	return {
		...run,
		approvals: run.approvals.map((approval, i) =>
			i === index ? { ...approval, decision: approved } : approval,
		),
	};
}

/** True when the run holds approvals and every one has a decision; an empty run never resumes. */
export function allDecided(run: PendingRun): boolean {
	return (
		run.approvals.length > 0 && run.approvals.every((approval) => approval.decision !== undefined)
	);
}

/** A counter that is not a finite number counts as fully spent; a negative one counts as zero. */
function spent(used: number): number {
	if (!Number.isFinite(used)) return Number.POSITIVE_INFINITY;
	return Math.max(0, used);
}

/**
 * The limits minus the work already done. Only the used counters enter, so the time spent waiting
 * for a decision never shortens the resumed run. A remainder can be zero or negative.
 */
export function remainingBudget(
	run: Pick<PendingRun, "usedSteps" | "usedTokens" | "usedMs">,
	limits: Pick<LoopLimits, "maxSteps" | "maxTotalTokens" | "maxDurationMs">,
): RemainingBudget {
	return {
		steps: limits.maxSteps - spent(run.usedSteps),
		tokens: limits.maxTotalTokens - spent(run.usedTokens),
		ms: limits.maxDurationMs - spent(run.usedMs),
	};
}

/**
 * The stop reason of a limit with nothing left, or undefined when every limit has room. A guarded
 * agent refuses a limit of zero or less, so the caller ends the run with this reason instead of
 * building one. When several are exhausted the order matches `deriveStopReason`.
 */
export function exhaustedStopReason(
	remaining: RemainingBudget,
): Extract<StopReason, "timeout" | "token-budget" | "step-limit"> | undefined {
	if (!(remaining.ms > 0)) return "timeout";
	if (!(remaining.tokens > 0)) return "token-budget";
	if (!(remaining.steps > 0)) return "step-limit";
	return undefined;
}
