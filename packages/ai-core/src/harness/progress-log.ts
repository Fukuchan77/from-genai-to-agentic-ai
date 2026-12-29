import { PlatformError } from "../errors";

/**
 * The progress log is committed inside the sandbox and exported, so everything written here is
 * public. Two rules follow: automatic denials take only a count and tool names (never arguments),
 * and every free-text value (it comes from a model) is flattened to one line so it cannot start a
 * heading, a list entry or a code fence of its own.
 */

const FEATURE_ID_PATTERN = /^[a-z0-9-]{1,40}$/;
const WHITESPACE = /\s/;
const MAX_TEXT_LENGTH = 300;
const NO_SUMMARY = "(no summary)";
const TRUNCATION_MARK = "...";

export interface Completion {
	readonly featureId: string;
	readonly summary: string;
}

export type Tampering =
	| { readonly kind: "feature-list" }
	| { readonly kind: "verification-test"; readonly featureId: string };

/** The only data an automatic denial may carry. There is deliberately no field for arguments. */
export interface AutoDenied {
	readonly count: number;
	readonly toolNames: readonly string[];
}

export interface ProgressLog {
	/** Starts the next session section; later entries go under it. */
	beginSession(): void;
	recordRegression(featureId: string): void;
	recordCompletion(completion: Completion): void;
	recordNextCandidates(candidates: readonly string[]): void;
	recordTampering(tampering: Tampering): void;
	recordAutoDenied(denied: AutoDenied): void;
	/** A snapshot: later appends never change a string returned earlier. */
	render(): string;
}

function invalid(message: string): PlatformError {
	return new PlatformError("invalid-request", message);
}

/** Control characters (C0, DEL, C1) and every whitespace character, including U+2028 and U+2029. */
function isBlank(char: string): boolean {
	const code = char.charCodeAt(0);
	return code < 0x20 || (code >= 0x7f && code <= 0x9f) || WHITESPACE.test(char);
}

/**
 * One line with no backticks, runs of blanks collapsed to a single space, capped at the maximum
 * length. Empty when nothing is left. Non-strings give an empty string.
 */
function flatten(value: unknown): string {
	if (typeof value !== "string") return "";
	let out = "";
	let pendingSpace = false;
	for (const char of value) {
		if (char === "`") continue;
		if (isBlank(char)) {
			pendingSpace = true;
			continue;
		}
		if (pendingSpace && out !== "") out += " ";
		pendingSpace = false;
		out += char;
	}
	if (out.length <= MAX_TEXT_LENGTH) return out;
	return `${out.slice(0, MAX_TEXT_LENGTH - TRUNCATION_MARK.length).trimEnd()}${TRUNCATION_MARK}`;
}

function checkedFeatureId(featureId: unknown): string {
	if (typeof featureId !== "string" || !FEATURE_ID_PATTERN.test(featureId)) {
		throw invalid(
			"A progress log entry needs a feature id of 1-40 characters from a-z, 0-9 and -.",
		);
	}
	return featureId;
}

export function createProgressLog(): ProgressLog {
	const sessions: string[][] = [];

	function append(entry: string): void {
		const current = sessions.at(-1);
		if (current === undefined) {
			throw invalid("Call beginSession() before recording a progress log entry.");
		}
		current.push(entry);
	}

	return {
		beginSession() {
			sessions.push([]);
		},
		recordRegression(featureId) {
			append(`- Regression: ${checkedFeatureId(featureId)} (passes reset to false)`);
		},
		recordCompletion(completion) {
			const featureId = checkedFeatureId(completion.featureId);
			append(`- Completed ${featureId}: ${flatten(completion.summary) || NO_SUMMARY}`);
		},
		recordNextCandidates(candidates) {
			if (sessions.length === 0) {
				throw invalid("Call beginSession() before recording a progress log entry.");
			}
			for (const candidate of [...candidates]) {
				const text = flatten(candidate);
				if (text !== "") append(`- Next candidate: ${text}`);
			}
		},
		recordTampering(tampering) {
			if (tampering.kind === "feature-list") {
				append("- Tampering: feature list was changed (restored)");
				return;
			}
			if (tampering.kind === "verification-test") {
				const featureId = checkedFeatureId(tampering.featureId);
				append(`- Tampering: verification test of ${featureId} was changed (restored)`);
				return;
			}
			throw invalid("Unknown tampering kind.");
		},
		recordAutoDenied(denied) {
			// Read the two named fields only: an object that carries more (arguments, inputs) is
			// never copied into the log.
			const { count, toolNames } = denied;
			if (!Number.isInteger(count) || count < 0) {
				throw invalid("The auto-denied count must be a non-negative integer.");
			}
			if (count === 0) {
				if (sessions.length === 0) {
					throw invalid("Call beginSession() before recording a progress log entry.");
				}
				return;
			}
			const names = new Set<string>();
			for (const name of [...toolNames]) {
				const clean = flatten(name);
				if (clean !== "") names.add(clean);
			}
			const noun = count === 1 ? "call" : "calls";
			const list = names.size === 0 ? "" : ` (${[...names].join(", ")})`;
			append(`- Auto-denied: ${count} ${noun}${list}`);
		},
		render() {
			const parts = ["# Progress log\n"];
			sessions.forEach((entries, index) => {
				const body = entries.length === 0 ? "No events recorded." : entries.join("\n");
				parts.push(`\n## Session ${index + 1}\n\n${body}\n`);
			});
			return parts.join("");
		},
	};
}
