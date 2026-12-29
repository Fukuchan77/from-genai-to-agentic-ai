import type { ToolRisk } from "../aci/types";

function hint(annotations: object, name: "readOnlyHint" | "destructiveHint"): unknown {
	// An own property only: an annotations object with a prototype must not lend a hint.
	return Object.hasOwn(annotations, name)
		? (annotations as Record<string, unknown>)[name]
		: undefined;
}

/** A hint is usable only when absent or a real boolean; anything else is malformed. */
function isMalformed(value: unknown): boolean {
	return value !== undefined && typeof value !== "boolean";
}

/**
 * Maps MCP tool annotations to a risk class. Annotations are hints a server
 * gives about itself, so the mapping fails closed: a missing, malformed or non-boolean annotation
 * is `destructive`, and when `readOnlyHint` is not `true` a missing `destructiveHint` counts as
 * `true` (the MCP default).
 *
 * - `readOnlyHint: true` without `destructiveHint: true` is `read-only`. A tool that also claims
 *   `destructiveHint: true` contradicts itself and is not trusted.
 * - Otherwise an explicit `destructiveHint: false` is `write`.
 * - Everything else is `destructive`.
 */
export function riskFromAnnotations(annotations: unknown): ToolRisk {
	if (typeof annotations !== "object" || annotations === null || Array.isArray(annotations)) {
		return "destructive";
	}
	const readOnly = hint(annotations, "readOnlyHint");
	const destructive = hint(annotations, "destructiveHint");
	if (isMalformed(readOnly) || isMalformed(destructive)) return "destructive";
	if (readOnly === true) return destructive === true ? "destructive" : "read-only";
	return destructive === false ? "write" : "destructive";
}
