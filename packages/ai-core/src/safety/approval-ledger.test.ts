import { describe, expect, it } from "vitest";
import { PlatformError } from "../errors";
import { type ApprovalLedger, canonicalJson, createApprovalLedger } from "./approval-ledger";

const ISSUE = {
	runId: "run-1",
	approvalId: "appr-1",
	toolCallId: "call-1",
	toolName: "sendHelpdeskReply",
	input: { ticketId: "T-1", body: "hello" },
};

function respond(overrides: Partial<Parameters<ApprovalLedger["consume"]>[0]> = {}) {
	return {
		runId: ISSUE.runId,
		approvalId: ISSUE.approvalId,
		toolCallId: ISSUE.toolCallId,
		input: ISSUE.input,
		...overrides,
	};
}

describe("canonicalJson", () => {
	it("ignores object key order at every nesting level", () => {
		expect(canonicalJson({ a: 1, b: { c: 2, d: [{ x: 1, y: 2 }] } })).toBe(
			canonicalJson({ b: { d: [{ y: 2, x: 1 }], c: 2 }, a: 1 }),
		);
	});

	it("keeps array order significant", () => {
		expect(canonicalJson([1, 2, 3])).not.toBe(canonicalJson([3, 2, 1]));
	});

	it("treats an undefined object property as absent", () => {
		expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }));
	});

	it("tells an undefined array element from null", () => {
		expect(canonicalJson([undefined])).not.toBe(canonicalJson([null]));
	});

	it("tells non-finite numbers from null and from each other", () => {
		const forms = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null].map((v) =>
			canonicalJson({ n: v }),
		);
		expect(new Set(forms).size).toBe(4);
	});

	it("tells a non-finite number from the string of the same name", () => {
		expect(canonicalJson(Number.NaN)).not.toBe(canonicalJson("NaN"));
		expect(canonicalJson(Number.POSITIVE_INFINITY)).not.toBe(canonicalJson("Infinity"));
	});

	it("tells value types apart", () => {
		expect(canonicalJson(1)).not.toBe(canonicalJson("1"));
		expect(canonicalJson(true)).not.toBe(canonicalJson("true"));
		expect(canonicalJson(null)).not.toBe(canonicalJson("null"));
		expect(canonicalJson({})).not.toBe(canonicalJson([]));
		expect(canonicalJson(10n)).not.toBe(canonicalJson(10));
	});

	it("orders keys by code unit, not by locale", () => {
		const text = canonicalJson({ b: 1, B: 2, a: 3 });
		expect(text.indexOf('"B"')).toBeLessThan(text.indexOf('"a"'));
		expect(text.indexOf('"a"')).toBeLessThan(text.indexOf('"b"'));
	});

	it("serializes dates through toJSON so two dates differ", () => {
		expect(canonicalJson(new Date(0))).not.toBe(canonicalJson(new Date(1000)));
	});

	it("rejects a circular value", () => {
		const loop: Record<string, unknown> = {};
		loop.self = loop;
		expect(() => canonicalJson(loop)).toThrow(PlatformError);
	});

	it("accepts a value that is shared but not circular", () => {
		const shared = { x: 1 };
		expect(canonicalJson({ a: shared, b: shared })).toBe(
			canonicalJson({ a: { x: 1 }, b: { x: 1 } }),
		);
	});
});

describe("ApprovalLedger", () => {
	it("consumes a matching response once and reports consumed afterwards", () => {
		const ledger = createApprovalLedger();
		ledger.issue(ISSUE);
		expect(ledger.consume(respond())).toEqual({ ok: true });
		expect(ledger.consume(respond())).toEqual({ ok: false, reason: "consumed" });
	});

	it("binds the input regardless of key order", () => {
		const ledger = createApprovalLedger();
		ledger.issue(ISSUE);
		expect(ledger.consume(respond({ input: { body: "hello", ticketId: "T-1" } }))).toEqual({
			ok: true,
		});
	});

	it("reports an unknown approval ID", () => {
		const ledger = createApprovalLedger();
		ledger.issue(ISSUE);
		expect(ledger.consume(respond({ approvalId: "other" }))).toEqual({
			ok: false,
			reason: "unknown",
		});
	});

	it("does not accept another run's approval ID", () => {
		const ledger = createApprovalLedger();
		ledger.issue(ISSUE);
		expect(ledger.consume(respond({ runId: "run-2" }))).toEqual({ ok: false, reason: "unknown" });
		expect(ledger.consume(respond())).toEqual({ ok: true });
	});

	it("does not accept a tool call ID that was not issued under the approval", () => {
		const ledger = createApprovalLedger();
		ledger.issue(ISSUE);
		expect(ledger.consume(respond({ toolCallId: "call-2" }))).toEqual({
			ok: false,
			reason: "unknown",
		});
		expect(ledger.consume(respond())).toEqual({ ok: true });
	});

	it("reports an input mismatch and leaves the approval usable", () => {
		const ledger = createApprovalLedger();
		ledger.issue(ISSUE);
		expect(ledger.consume(respond({ input: { ticketId: "T-1", body: "tampered" } }))).toEqual({
			ok: false,
			reason: "input-mismatch",
		});
		expect(ledger.consume(respond())).toEqual({ ok: true });
	});

	it("reports an input mismatch for an input that cannot be serialized", () => {
		const ledger = createApprovalLedger();
		ledger.issue(ISSUE);
		const loop: Record<string, unknown> = {};
		loop.self = loop;
		expect(ledger.consume(respond({ input: loop }))).toEqual({
			ok: false,
			reason: "input-mismatch",
		});
	});

	it("treats an array order change as a mismatch", () => {
		const ledger = createApprovalLedger();
		ledger.issue({ ...ISSUE, input: { ids: [1, 2] } });
		expect(ledger.consume(respond({ input: { ids: [2, 1] } }))).toEqual({
			ok: false,
			reason: "input-mismatch",
		});
	});

	it("binds an input that is undefined or non-finite", () => {
		const ledger = createApprovalLedger();
		ledger.issue({ ...ISSUE, approvalId: "a-undef", input: undefined });
		ledger.issue({ ...ISSUE, approvalId: "a-nan", input: { n: Number.NaN } });
		expect(ledger.consume(respond({ approvalId: "a-undef", input: null }))).toEqual({
			ok: false,
			reason: "input-mismatch",
		});
		expect(ledger.consume(respond({ approvalId: "a-nan", input: { n: null } }))).toEqual({
			ok: false,
			reason: "input-mismatch",
		});
		expect(ledger.consume(respond({ approvalId: "a-undef", input: undefined }))).toEqual({
			ok: true,
		});
		expect(ledger.consume(respond({ approvalId: "a-nan", input: { n: Number.NaN } }))).toEqual({
			ok: true,
		});
	});

	it("reports expired after the run is expired, even for a matching response", () => {
		const ledger = createApprovalLedger();
		ledger.issue(ISSUE);
		expect(ledger.expireRun("run-1", "idle")).toBe(1);
		expect(ledger.consume(respond())).toEqual({ ok: false, reason: "expired" });
	});

	it("reports expired before an input mismatch", () => {
		const ledger = createApprovalLedger();
		ledger.issue(ISSUE);
		ledger.expireRun("run-1", "aborted");
		expect(ledger.consume(respond({ input: { other: true } }))).toEqual({
			ok: false,
			reason: "expired",
		});
	});

	it("expires only the issued entries of the named run and counts them", () => {
		const ledger = createApprovalLedger();
		ledger.issue(ISSUE);
		ledger.issue({ ...ISSUE, approvalId: "appr-2", toolCallId: "call-2" });
		ledger.issue({ ...ISSUE, approvalId: "appr-3", toolCallId: "call-3" });
		ledger.issue({ ...ISSUE, runId: "run-2", approvalId: "appr-4", toolCallId: "call-4" });
		expect(ledger.consume(respond({ approvalId: "appr-3", toolCallId: "call-3" }))).toEqual({
			ok: true,
		});
		expect(ledger.expireRun("run-1", "idle")).toBe(2);
		// The consumed entry stays consumed and the other run is untouched.
		expect(ledger.consume(respond({ approvalId: "appr-3", toolCallId: "call-3" }))).toEqual({
			ok: false,
			reason: "consumed",
		});
		expect(
			ledger.consume(respond({ runId: "run-2", approvalId: "appr-4", toolCallId: "call-4" })),
		).toEqual({ ok: true });
		expect(ledger.expireRun("run-1", "idle")).toBe(0);
		expect(ledger.expireRun("unknown-run", "idle")).toBe(0);
	});

	it("keeps an expired entry expired", () => {
		const ledger = createApprovalLedger();
		ledger.issue(ISSUE);
		ledger.expireRun("run-1", "idle");
		ledger.expireRun("run-1", "aborted");
		expect(ledger.consume(respond())).toEqual({ ok: false, reason: "expired" });
	});

	describe("issue", () => {
		it("rejects a second issue of the same approval ID and keeps the first entry", () => {
			const ledger = createApprovalLedger();
			ledger.issue(ISSUE);
			expect(() => ledger.issue({ ...ISSUE, input: { ticketId: "T-2" } })).toThrow(PlatformError);
			expect(ledger.consume(respond({ input: { ticketId: "T-2" } }))).toEqual({
				ok: false,
				reason: "input-mismatch",
			});
			expect(ledger.consume(respond())).toEqual({ ok: true });
		});

		it("cannot reopen a consumed approval by issuing it again", () => {
			const ledger = createApprovalLedger();
			ledger.issue(ISSUE);
			ledger.consume(respond());
			expect(() => ledger.issue(ISSUE)).toThrow(PlatformError);
			expect(ledger.consume(respond())).toEqual({ ok: false, reason: "consumed" });
		});

		it("cannot reopen an expired approval, or take it over for another run", () => {
			const ledger = createApprovalLedger();
			ledger.issue(ISSUE);
			ledger.expireRun("run-1", "idle");
			expect(() => ledger.issue(ISSUE)).toThrow(PlatformError);
			expect(() => ledger.issue({ ...ISSUE, runId: "run-2" })).toThrow(PlatformError);
			expect(ledger.consume(respond())).toEqual({ ok: false, reason: "expired" });
			expect(ledger.consume(respond({ runId: "run-2" }))).toEqual({
				ok: false,
				reason: "unknown",
			});
		});

		it("rejects a new approval for a run that was expired, and leaves other runs alone", () => {
			const ledger = createApprovalLedger();
			const late = { ...ISSUE, approvalId: "appr-2", toolCallId: "call-2" };
			ledger.issue(ISSUE);
			ledger.expireRun("run-1", "aborted");
			expect(() => ledger.issue(late)).toThrow(PlatformError);
			expect(ledger.consume(respond({ approvalId: "appr-2", toolCallId: "call-2" }))).toEqual({
				ok: false,
				reason: "unknown",
			});
			ledger.issue({ ...late, runId: "run-2" });
			expect(
				ledger.consume(respond({ runId: "run-2", approvalId: "appr-2", toolCallId: "call-2" })),
			).toEqual({ ok: true });
		});

		it("rejects an approval for a run that was expired before it asked for any", () => {
			const ledger = createApprovalLedger();
			expect(ledger.expireRun("run-1", "aborted")).toBe(0);
			expect(() => ledger.issue(ISSUE)).toThrow(PlatformError);
		});

		it("rejects an input that cannot be serialized without recording anything", () => {
			const ledger = createApprovalLedger();
			const loop: Record<string, unknown> = {};
			loop.self = loop;
			expect(() => ledger.issue({ ...ISSUE, input: loop })).toThrow(PlatformError);
			expect(ledger.consume(respond())).toEqual({ ok: false, reason: "unknown" });
		});

		it("does not retain the caller's input object", () => {
			const ledger = createApprovalLedger();
			const input = { ticketId: "T-1", body: "hello" };
			ledger.issue({ ...ISSUE, input });
			input.body = "changed after issue";
			expect(ledger.consume(respond())).toEqual({ ok: true });
		});
	});

	describe("consumeAll", () => {
		function issueTwo(ledger: ApprovalLedger) {
			ledger.issue(ISSUE);
			ledger.issue({
				...ISSUE,
				approvalId: "appr-2",
				toolCallId: "call-2",
				input: { ticketId: "T-2" },
			});
		}
		const second = respond({
			approvalId: "appr-2",
			toolCallId: "call-2",
			input: { ticketId: "T-2" },
		});

		it("consumes every response when all match", () => {
			const ledger = createApprovalLedger();
			issueTwo(ledger);
			expect(ledger.consumeAll([respond(), second])).toEqual({ ok: true });
			expect(ledger.consume(respond())).toEqual({ ok: false, reason: "consumed" });
			expect(ledger.consume(second)).toEqual({ ok: false, reason: "consumed" });
		});

		it("consumes none when a later response does not match, and names the mismatch", () => {
			const ledger = createApprovalLedger();
			issueTwo(ledger);
			const bad = { ...second, input: { ticketId: "tampered" } };
			expect(ledger.consumeAll([respond(), bad])).toEqual({
				ok: false,
				approvalId: "appr-2",
				reason: "input-mismatch",
			});
			// The first response was not consumed, so retrying it still succeeds.
			expect(ledger.consume(respond())).toEqual({ ok: true });
		});

		it("names the first mismatch in order", () => {
			const ledger = createApprovalLedger();
			issueTwo(ledger);
			const result = ledger.consumeAll([
				respond({ approvalId: "ghost" }),
				{ ...second, input: { ticketId: "tampered" } },
			]);
			expect(result).toEqual({ ok: false, approvalId: "ghost", reason: "unknown" });
		});

		it("reports an already consumed response and consumes nothing else", () => {
			const ledger = createApprovalLedger();
			issueTwo(ledger);
			ledger.consume(respond());
			expect(ledger.consumeAll([second, respond()])).toEqual({
				ok: false,
				approvalId: "appr-1",
				reason: "consumed",
			});
			expect(ledger.consume(second)).toEqual({ ok: true });
		});

		it("rejects the same approval ID twice in one batch", () => {
			const ledger = createApprovalLedger();
			issueTwo(ledger);
			expect(ledger.consumeAll([respond(), respond()])).toEqual({
				ok: false,
				approvalId: "appr-1",
				reason: "consumed",
			});
			expect(ledger.consume(respond())).toEqual({ ok: true });
		});

		it("rejects a batch that contains an expired entry", () => {
			const ledger = createApprovalLedger();
			issueTwo(ledger);
			ledger.expireRun("run-1", "idle");
			expect(ledger.consumeAll([respond(), second])).toEqual({
				ok: false,
				approvalId: "appr-1",
				reason: "expired",
			});
		});

		it("accepts an empty batch", () => {
			expect(createApprovalLedger().consumeAll([])).toEqual({ ok: true });
		});
	});

	describe("approvalIdOf", () => {
		it("returns the approval ID only after it was consumed", () => {
			const ledger = createApprovalLedger();
			ledger.issue(ISSUE);
			expect(ledger.approvalIdOf("run-1", "call-1")).toBeUndefined();
			ledger.consume(respond());
			expect(ledger.approvalIdOf("run-1", "call-1")).toBe("appr-1");
		});

		it("does not return an approval ID of another run or tool call", () => {
			const ledger = createApprovalLedger();
			ledger.issue(ISSUE);
			ledger.consume(respond());
			expect(ledger.approvalIdOf("run-2", "call-1")).toBeUndefined();
			expect(ledger.approvalIdOf("run-1", "call-2")).toBeUndefined();
		});

		it("does not return an expired or never-consumed approval ID", () => {
			const ledger = createApprovalLedger();
			ledger.issue(ISSUE);
			ledger.expireRun("run-1", "idle");
			expect(ledger.approvalIdOf("run-1", "call-1")).toBeUndefined();
		});

		it("returns the approval ID after consumeAll", () => {
			const ledger = createApprovalLedger();
			ledger.issue(ISSUE);
			ledger.consumeAll([respond()]);
			expect(ledger.approvalIdOf("run-1", "call-1")).toBe("appr-1");
		});

		it("returns the newest consumed approval when a tool call ID repeats", () => {
			const ledger = createApprovalLedger();
			ledger.issue(ISSUE);
			ledger.consume(respond());
			ledger.issue({ ...ISSUE, approvalId: "appr-2" });
			expect(ledger.approvalIdOf("run-1", "call-1")).toBe("appr-1");
			ledger.consume(respond({ approvalId: "appr-2" }));
			expect(ledger.approvalIdOf("run-1", "call-1")).toBe("appr-2");
		});
	});
});
