import { createHash } from "node:crypto";
import { PlatformError } from "../errors";

export type LedgerVerdict =
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: "unknown" | "consumed" | "expired" | "input-mismatch" };

export type LedgerFailureReason = Extract<LedgerVerdict, { ok: false }>["reason"];

export type ConsumeAllVerdict =
	| { readonly ok: true }
	| {
			readonly ok: false;
			readonly approvalId: string;
			readonly reason: LedgerFailureReason;
	  };

export interface LedgerIssue {
	readonly runId: string;
	readonly approvalId: string;
	readonly toolCallId: string;
	readonly toolName: string;
	readonly input: unknown;
}

export interface LedgerResponse {
	readonly runId: string;
	readonly approvalId: string;
	readonly toolCallId: string;
	readonly input: unknown;
}

export interface ApprovalLedger {
	/**
	 * Records an approval request. Throws when the approval ID was ever issued before, or when the
	 * run was expired: a request that arrives after its run ended must not become usable.
	 */
	issue(request: LedgerIssue): void;
	/** Matches one response and, on a match, consumes the approval. A mismatch changes nothing. */
	consume(response: LedgerResponse): LedgerVerdict;
	/** All-or-nothing: checks every response first, and consumes either all of them or none. */
	consumeAll(responses: readonly LedgerResponse[]): ConsumeAllVerdict;
	/** Ends one run: expires its still-issued entries, returns how many, and refuses new ones. */
	expireRun(runId: string, reason: "aborted" | "idle"): number;
	/**
	 * The approval ID of a consumed entry; issued and expired entries yield nothing. A model server
	 * may use a tool call ID again within a run: the newest consumed entry then counts, because the
	 * call that is running belongs to the latest stop.
	 */
	approvalIdOf(runId: string, toolCallId: string): string | undefined;
}

interface LedgerEntry {
	readonly approvalId: string;
	readonly runId: string;
	readonly toolCallId: string;
	readonly toolName: string;
	readonly inputDigest: string;
	state: "issued" | "consumed" | "expired";
}

/**
 * Serializes a value so equal inputs always give equal text: object keys are sorted by code unit
 * at every depth, array order is kept, and an undefined property is dropped like JSON does.
 * Values JSON cannot tell apart stay distinct, because the text is only ever compared: NaN,
 * Infinity, an undefined array element and a bigint use bare tokens that no JSON text contains.
 */
export function canonicalJson(value: unknown): string {
	return serialize(value, new Set());
}

function serialize(value: unknown, ancestors: Set<object>): string {
	switch (typeof value) {
		case "string":
		case "boolean":
			return JSON.stringify(value);
		case "number":
			return Number.isFinite(value) ? JSON.stringify(value) : String(value);
		case "bigint":
			return `${value}n`;
		case "undefined":
		case "function":
		case "symbol":
			return "undefined";
		default:
			break;
	}
	if (value === null) return "null";
	const object = value as object;
	if (ancestors.has(object)) {
		throw new PlatformError("invalid-request", "An approval input must not be circular.");
	}
	ancestors.add(object);
	try {
		if ("toJSON" in object && typeof object.toJSON === "function") {
			return serialize(object.toJSON(), ancestors);
		}
		if (Array.isArray(object)) {
			return `[${object.map((item) => serialize(item, ancestors)).join(",")}]`;
		}
		const members: string[] = [];
		for (const key of Object.keys(object).sort()) {
			const member = (object as Record<string, unknown>)[key];
			if (member === undefined || typeof member === "function" || typeof member === "symbol") {
				continue;
			}
			members.push(`${JSON.stringify(key)}:${serialize(member, ancestors)}`);
		}
		return `{${members.join(",")}}`;
	} finally {
		ancestors.delete(object);
	}
}

function digestOf(input: unknown): string {
	return createHash("sha256").update(canonicalJson(input)).digest("hex");
}

/**
 * Process-local record of approval requests. Each approval ID can be issued once and consumed
 * once; `consumed` and `expired` are terminal. Entries are never deleted, so a spent ID can
 * never be issued again.
 */
export function createApprovalLedger(): ApprovalLedger {
	const entries = new Map<string, LedgerEntry>();
	const expiredRuns = new Set<string>();

	function check(response: LedgerResponse): LedgerVerdict {
		const entry = entries.get(response.approvalId);
		if (
			entry === undefined ||
			entry.runId !== response.runId ||
			entry.toolCallId !== response.toolCallId
		) {
			return { ok: false, reason: "unknown" };
		}
		if (entry.state === "consumed") return { ok: false, reason: "consumed" };
		if (entry.state === "expired") return { ok: false, reason: "expired" };
		let digest: string;
		try {
			digest = digestOf(response.input);
		} catch {
			return { ok: false, reason: "input-mismatch" };
		}
		return digest === entry.inputDigest ? { ok: true } : { ok: false, reason: "input-mismatch" };
	}

	return {
		issue(request) {
			if (entries.has(request.approvalId)) {
				throw new PlatformError("invalid-request", "An approval ID can only be issued once.", {
					approvalId: request.approvalId,
				});
			}
			if (expiredRuns.has(request.runId)) {
				throw new PlatformError(
					"invalid-request",
					"An approval cannot be issued for a run that has expired.",
					{ approvalId: request.approvalId },
				);
			}
			entries.set(request.approvalId, {
				approvalId: request.approvalId,
				runId: request.runId,
				toolCallId: request.toolCallId,
				toolName: request.toolName,
				inputDigest: digestOf(request.input),
				state: "issued",
			});
		},

		consume(response) {
			const verdict = check(response);
			if (verdict.ok) {
				const entry = entries.get(response.approvalId);
				if (entry) entry.state = "consumed";
			}
			return verdict;
		},

		consumeAll(responses) {
			const seen = new Set<string>();
			for (const response of responses) {
				const verdict = seen.has(response.approvalId)
					? ({ ok: false, reason: "consumed" } as const)
					: check(response);
				if (!verdict.ok) {
					return { ok: false, approvalId: response.approvalId, reason: verdict.reason };
				}
				seen.add(response.approvalId);
			}
			for (const response of responses) {
				const entry = entries.get(response.approvalId);
				if (entry) entry.state = "consumed";
			}
			return { ok: true };
		},

		expireRun(runId, _reason) {
			expiredRuns.add(runId);
			let count = 0;
			for (const entry of entries.values()) {
				if (entry.runId === runId && entry.state === "issued") {
					entry.state = "expired";
					count += 1;
				}
			}
			return count;
		},

		approvalIdOf(runId, toolCallId) {
			let newest: string | undefined;
			for (const entry of entries.values()) {
				if (
					entry.runId === runId &&
					entry.toolCallId === toolCallId &&
					entry.state === "consumed"
				) {
					newest = entry.approvalId;
				}
			}
			return newest;
		},
	};
}
