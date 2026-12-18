import { describe, expect, it } from "vitest";
import type { LoopLimits } from "../agents/guarded-agent";
import { PlatformError } from "../errors";
import {
	allDecided,
	exhaustedStopReason,
	type PendingApproval,
	type PendingRun,
	recordDecision,
	remainingBudget,
} from "./pending-run";

const LIMITS: LoopLimits = {
	maxSteps: 10,
	maxTotalTokens: 1000,
	maxDurationMs: 60_000,
	toolTimeoutMs: 5_000,
};

function approval(id: string, decision?: boolean): PendingApproval {
	return {
		approvalId: `appr-${id}`,
		toolCallId: `call-${id}`,
		toolName: "deleteFile",
		input: { path: `${id}.txt` },
		...(decision === undefined ? {} : { decision }),
	};
}

function pendingRun(overrides: Partial<PendingRun> = {}): PendingRun {
	return {
		runId: "run-1",
		messages: [{ role: "user", content: "hi" }],
		approvals: [approval("1"), approval("2")],
		taint: true,
		usedSteps: 3,
		usedTokens: 400,
		usedMs: 12_000,
		readOnly: false,
		traceParent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
		...overrides,
	};
}

describe("recordDecision", () => {
	it("records the decision on the matching approval only", () => {
		const next = recordDecision(pendingRun(), "appr-2", false);
		expect(next.approvals).toEqual([approval("1"), approval("2", false)]);
	});

	it("records an approval as true and a denial as false", () => {
		const approved = recordDecision(pendingRun(), "appr-1", true);
		expect(approved.approvals[0]?.decision).toBe(true);
		const denied = recordDecision(pendingRun(), "appr-1", false);
		expect(denied.approvals[0]?.decision).toBe(false);
	});

	it("leaves the input run unchanged and returns a new one", () => {
		const before = pendingRun();
		const next = recordDecision(before, "appr-1", true);
		expect(next).not.toBe(before);
		expect(before.approvals[0]?.decision).toBeUndefined();
	});

	it("keeps every other field, including the usage counters, as they were", () => {
		const before = pendingRun();
		const next = recordDecision(before, "appr-1", true);
		expect({ ...next, approvals: before.approvals }).toEqual(before);
	});

	it("rejects an approval ID that the run never issued", () => {
		const before = pendingRun();
		let error: unknown;
		try {
			recordDecision(before, "appr-unknown", true);
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(PlatformError);
		expect((error as PlatformError).code).toBe("invalid-request");
		expect(before.approvals).toEqual([approval("1"), approval("2")]);
	});

	it("rejects every approval ID when the run holds no approvals", () => {
		expect(() => recordDecision(pendingRun({ approvals: [] }), "appr-1", true)).toThrow(
			PlatformError,
		);
	});

	it("rejects a second decision on the same approval, whether it agrees or not", () => {
		const decided = recordDecision(pendingRun(), "appr-1", true);
		expect(() => recordDecision(decided, "appr-1", false)).toThrow(PlatformError);
		expect(() => recordDecision(decided, "appr-1", true)).toThrow(PlatformError);
		expect(decided.approvals[0]?.decision).toBe(true);
	});

	it("rejects a repeated decision even when the first one was a denial", () => {
		const decided = recordDecision(pendingRun(), "appr-1", false);
		expect(() => recordDecision(decided, "appr-1", true)).toThrow(PlatformError);
	});

	it("does not put the approved input into the error message", () => {
		const secret = "sk-hostile-value";
		const run = pendingRun({
			approvals: [{ ...approval("1", true), input: { token: secret } }],
		});
		try {
			recordDecision(run, "appr-1", false);
			expect.unreachable();
		} catch (error) {
			expect(JSON.stringify((error as PlatformError).details)).not.toContain(secret);
			expect((error as PlatformError).message).not.toContain(secret);
		}
	});

	it("does not match inherited object keys as approval IDs", () => {
		expect(() => recordDecision(pendingRun(), "__proto__", true)).toThrow(PlatformError);
		expect(() => recordDecision(pendingRun(), "constructor", true)).toThrow(PlatformError);
	});
});

describe("allDecided", () => {
	it("is false while any approval has no decision", () => {
		const oneDone = recordDecision(pendingRun(), "appr-1", true);
		expect(allDecided(pendingRun())).toBe(false);
		expect(allDecided(oneDone)).toBe(false);
	});

	it("is true once every approval has a decision, approved or denied", () => {
		const first = recordDecision(pendingRun(), "appr-1", true);
		const second = recordDecision(first, "appr-2", false);
		expect(allDecided(second)).toBe(true);
	});

	it("is true after a single decision when only one approval is pending", () => {
		const single = pendingRun({ approvals: [approval("1")] });
		expect(allDecided(single)).toBe(false);
		expect(allDecided(recordDecision(single, "appr-1", false))).toBe(true);
	});

	it("is false when the run holds no approvals, so nothing resumes without a decision", () => {
		expect(allDecided(pendingRun({ approvals: [] }))).toBe(false);
	});
});

describe("remainingBudget", () => {
	it("subtracts the used steps, tokens and time from each limit", () => {
		expect(remainingBudget(pendingRun(), LIMITS)).toEqual({
			steps: 7,
			tokens: 600,
			ms: 48_000,
		});
	});

	it("does not change when decisions are recorded, because waiting is not run time", () => {
		const decided = recordDecision(recordDecision(pendingRun(), "appr-1", true), "appr-2", true);
		expect(remainingBudget(decided, LIMITS)).toEqual(remainingBudget(pendingRun(), LIMITS));
	});

	it("depends on the used counters only, never on how long the run waited", () => {
		const fresh = pendingRun({ usedSteps: 0, usedTokens: 0, usedMs: 0 });
		expect(remainingBudget(fresh, LIMITS)).toEqual({ steps: 10, tokens: 1000, ms: 60_000 });
	});

	it("reports a negative remainder for a limit that was overspent", () => {
		const over = pendingRun({ usedSteps: 12, usedTokens: 1500, usedMs: 70_000 });
		expect(remainingBudget(over, LIMITS)).toEqual({ steps: -2, tokens: -500, ms: -10_000 });
	});

	it("treats a non-finite used counter as an exhausted limit", () => {
		const hostile = pendingRun({
			usedSteps: Number.NaN,
			usedTokens: Number.POSITIVE_INFINITY,
			usedMs: Number.NaN,
		});
		const remaining = remainingBudget(hostile, LIMITS);
		expect(remaining.steps).toBeLessThanOrEqual(0);
		expect(remaining.tokens).toBeLessThanOrEqual(0);
		expect(remaining.ms).toBeLessThanOrEqual(0);
	});

	it("does not let a negative used counter grow the budget past the limit", () => {
		const hostile = pendingRun({ usedSteps: -5, usedTokens: -5, usedMs: -5 });
		expect(remainingBudget(hostile, LIMITS)).toEqual({ steps: 10, tokens: 1000, ms: 60_000 });
	});
});

describe("exhaustedStopReason", () => {
	it("is undefined while every limit has something left", () => {
		expect(exhaustedStopReason({ steps: 1, tokens: 1, ms: 1 })).toBeUndefined();
	});

	it("names the step limit when no step remains", () => {
		expect(exhaustedStopReason({ steps: 0, tokens: 100, ms: 100 })).toBe("step-limit");
	});

	it("names the token budget when no token remains", () => {
		expect(exhaustedStopReason({ steps: 5, tokens: 0, ms: 100 })).toBe("token-budget");
	});

	it("names the timeout when no time remains", () => {
		expect(exhaustedStopReason({ steps: 5, tokens: 100, ms: 0 })).toBe("timeout");
	});

	it("treats a negative remainder like zero", () => {
		expect(exhaustedStopReason({ steps: -1, tokens: 100, ms: 100 })).toBe("step-limit");
		expect(exhaustedStopReason({ steps: 5, tokens: -1, ms: 100 })).toBe("token-budget");
		expect(exhaustedStopReason({ steps: 5, tokens: 100, ms: -1 })).toBe("timeout");
	});

	it("picks timeout, then token-budget, then step-limit when several are exhausted", () => {
		expect(exhaustedStopReason({ steps: 0, tokens: 0, ms: 0 })).toBe("timeout");
		expect(exhaustedStopReason({ steps: 0, tokens: 0, ms: 5 })).toBe("token-budget");
	});

	it("treats NaN as exhausted", () => {
		expect(exhaustedStopReason({ steps: Number.NaN, tokens: 1, ms: 1 })).toBe("step-limit");
	});

	it("works with the output of remainingBudget", () => {
		const spent = pendingRun({ usedSteps: 10 });
		expect(exhaustedStopReason(remainingBudget(spent, LIMITS))).toBe("step-limit");
		expect(exhaustedStopReason(remainingBudget(pendingRun(), LIMITS))).toBeUndefined();
	});
});
