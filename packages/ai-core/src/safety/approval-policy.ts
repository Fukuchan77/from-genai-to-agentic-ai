import type { ToolRisk } from "../aci/types";

export type ApprovalDecision =
	"not-applicable" | "user-approval" | { type: "denied"; reason: string };

export interface ApprovalPolicyInput {
	readonly risk: ToolRisk;
	/** True once the run has taken in external content; it never goes back to false. */
	readonly tainted: boolean;
	/** True when a learner is present to answer an approval dialog. */
	readonly interactive: boolean;
	/**
	 * Kinds of disallowed values found in the tool input's outbound text fields (an empty list when
	 * the input is clean). Only the kinds are passed in; the offending text never reaches the policy.
	 */
	readonly inputViolations: readonly string[];
}

// Fixed sentences: a denial reason goes back to the model and into logs, so it never echoes the
// tool input or the text that violated the input rules.
const REASON_INPUT_VIOLATION =
	"The tool input contains a value that is not allowed in an outbound text field. Remove it and try again.";
const REASON_NO_LEARNER =
	"This action needs the learner's approval, and this run has no learner to ask, so it was denied.";

/**
 * Decides whether a tool call needs the learner's approval, from the tool's risk class and the run's
 * state alone. A call with a violating input is denied before any approval is requested.
 */
export function decideApproval(input: ApprovalPolicyInput): ApprovalDecision {
	if (input.inputViolations.length > 0) {
		return { type: "denied", reason: REASON_INPUT_VIOLATION };
	}
	const requiresApproval =
		input.risk === "destructive" || (input.risk === "write" && input.tainted);
	if (!requiresApproval) return "not-applicable";
	return input.interactive ? "user-approval" : { type: "denied", reason: REASON_NO_LEARNER };
}
