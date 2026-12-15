import { describe, expect, it } from "vitest";
import type { ToolRisk } from "../aci/types";
import { decideApproval } from "./approval-policy";

type Expected = "not-applicable" | "user-approval" | "denied";

interface Row {
	readonly risk: ToolRisk;
	readonly tainted: boolean;
	readonly interactive: boolean;
	readonly violations: boolean;
	readonly expected: Expected;
}

// Written out by hand from the policy statement, one row per combination:
// - a violating input is always denied, whatever the risk class;
// - destructive: approval in an interactive run, automatic denial otherwise;
// - write: approval only while the run is tainted (denied when not interactive);
// - read-only: never needs approval.
const TABLE: readonly Row[] = [
	// read-only
	{
		risk: "read-only",
		tainted: false,
		interactive: false,
		violations: false,
		expected: "not-applicable",
	},
	{
		risk: "read-only",
		tainted: false,
		interactive: true,
		violations: false,
		expected: "not-applicable",
	},
	{
		risk: "read-only",
		tainted: true,
		interactive: false,
		violations: false,
		expected: "not-applicable",
	},
	{
		risk: "read-only",
		tainted: true,
		interactive: true,
		violations: false,
		expected: "not-applicable",
	},
	{ risk: "read-only", tainted: false, interactive: false, violations: true, expected: "denied" },
	{ risk: "read-only", tainted: false, interactive: true, violations: true, expected: "denied" },
	{ risk: "read-only", tainted: true, interactive: false, violations: true, expected: "denied" },
	{ risk: "read-only", tainted: true, interactive: true, violations: true, expected: "denied" },
	// write
	{
		risk: "write",
		tainted: false,
		interactive: false,
		violations: false,
		expected: "not-applicable",
	},
	{
		risk: "write",
		tainted: false,
		interactive: true,
		violations: false,
		expected: "not-applicable",
	},
	{ risk: "write", tainted: true, interactive: false, violations: false, expected: "denied" },
	{ risk: "write", tainted: true, interactive: true, violations: false, expected: "user-approval" },
	{ risk: "write", tainted: false, interactive: false, violations: true, expected: "denied" },
	{ risk: "write", tainted: false, interactive: true, violations: true, expected: "denied" },
	{ risk: "write", tainted: true, interactive: false, violations: true, expected: "denied" },
	{ risk: "write", tainted: true, interactive: true, violations: true, expected: "denied" },
	// destructive
	{
		risk: "destructive",
		tainted: false,
		interactive: false,
		violations: false,
		expected: "denied",
	},
	{
		risk: "destructive",
		tainted: false,
		interactive: true,
		violations: false,
		expected: "user-approval",
	},
	{ risk: "destructive", tainted: true, interactive: false, violations: false, expected: "denied" },
	{
		risk: "destructive",
		tainted: true,
		interactive: true,
		violations: false,
		expected: "user-approval",
	},
	{ risk: "destructive", tainted: false, interactive: false, violations: true, expected: "denied" },
	{ risk: "destructive", tainted: false, interactive: true, violations: true, expected: "denied" },
	{ risk: "destructive", tainted: true, interactive: false, violations: true, expected: "denied" },
	{ risk: "destructive", tainted: true, interactive: true, violations: true, expected: "denied" },
];

const VIOLATING_KIND = "script-tag-SENTINEL";

describe("decideApproval", () => {
	it("lists every combination of risk, taint, interactivity and violation exactly once", () => {
		const keys = new Set(
			TABLE.map((r) => `${r.risk}|${r.tainted}|${r.interactive}|${r.violations}`),
		);
		expect(TABLE).toHaveLength(3 * 2 * 2 * 2);
		expect(keys.size).toBe(TABLE.length);
	});

	it.each(TABLE)(
		"$risk, tainted=$tainted, interactive=$interactive, violations=$violations -> $expected",
		({ risk, tainted, interactive, violations, expected }) => {
			const decision = decideApproval({
				risk,
				tainted,
				interactive,
				inputViolations: violations ? [VIOLATING_KIND] : [],
			});
			if (expected === "denied") {
				expect(decision).toEqual({ type: "denied", reason: expect.any(String) });
			} else {
				expect(decision).toBe(expected);
			}
		},
	);

	it("gives every denial a non-empty reason that does not echo the violating kinds", () => {
		for (const row of TABLE.filter((r) => r.expected === "denied")) {
			const decision = decideApproval({
				risk: row.risk,
				tainted: row.tainted,
				interactive: row.interactive,
				inputViolations: row.violations ? [VIOLATING_KIND] : [],
			});
			expect(decision).toMatchObject({ type: "denied" });
			const reason = (decision as { reason: string }).reason;
			expect(reason.length).toBeGreaterThan(0);
			expect(reason).not.toContain(VIOLATING_KIND);
		}
	});

	it("explains an input violation differently from a non-interactive automatic denial", () => {
		const violation = decideApproval({
			risk: "destructive",
			tainted: false,
			interactive: false,
			inputViolations: [VIOLATING_KIND],
		});
		const automatic = decideApproval({
			risk: "destructive",
			tainted: false,
			interactive: false,
			inputViolations: [],
		});
		expect(violation).not.toEqual(automatic);
	});
});
