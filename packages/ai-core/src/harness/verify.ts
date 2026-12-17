import { PlatformError } from "../errors";
import type { WorkspaceSession } from "../ports/workspace-sandbox";
import type { Feature } from "./feature-list";
import type { CanonicalVerificationScripts } from "./verification-scripts";

/** The workspace root both the container and the fake mount the work directory at. */
const WORKSPACE_ROOT = "/work";

/** How much of a failed run's output is kept: the end of it, where the failing assertion is. */
export const VERIFY_OUTPUT_TAIL_CHARS = 4000;

export type VerifyOutcome = "passed" | "failed" | "timeout";

export interface VerifyResult {
	readonly featureId: string;
	/** True only for exit code 0 on a run that was not stopped by the time limit. */
	readonly passed: boolean;
	readonly outcome: VerifyOutcome;
	readonly exitCode: number;
	readonly timedOut: boolean;
	/** True when the container's test differed from the canonical one before it was written back. */
	readonly tampered: boolean;
	/** Empty for a pass; otherwise the reason and the capped tail of the test output. */
	readonly summary: string;
}

/** Keeps the last `limit` characters without starting on half of a surrogate pair. */
function tailOf(text: string, limit: number): { readonly text: string; readonly cut: boolean } {
	if (text.length <= limit) return { text, cut: false };
	let start = text.length - limit;
	const first = text.charCodeAt(start);
	if (first >= 0xdc00 && first <= 0xdfff) start += 1;
	return { text: text.slice(start), cut: true };
}

function summarize(
	outcome: Exclude<VerifyOutcome, "passed">,
	exitCode: number,
	timeoutMs: number,
	stdout: string,
	stderr: string,
): string {
	const header =
		outcome === "timeout"
			? `The verification test did not finish within ${timeoutMs} ms (exit code ${exitCode}).`
			: `The verification test failed (exit code ${exitCode}).`;
	const output = stderr === "" ? stdout : stdout === "" ? stderr : `${stdout}\n${stderr}`;
	if (output.trim() === "") return `${header} It printed no output.`;
	const { text, cut } = tailOf(output, VERIFY_OUTPUT_TAIL_CHARS);
	return `${header} ${cut ? "Last part of the output:\n..." : "Output:\n"}${text}`;
}

/**
 * Runs one feature's verification test inside the workspace. The canonical test is written back
 * first, so what runs is never what the Worker left in `tests/`. Only exit code 0 on a run that did
 * not time out is a pass; a failure or timeout returns a capped tail of the output. A workspace
 * error (a closed or aborted workspace, a failed restore) propagates: it is not a verdict.
 */
export async function verifyFeature(
	session: WorkspaceSession,
	feature: Feature,
	timeoutMs: number,
	scripts: CanonicalVerificationScripts,
): Promise<VerifyResult> {
	if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		throw new PlatformError("invalid-request", "The verification time limit must be positive.");
	}
	const restored = await scripts.restoreBeforeVerify(session, feature.id);
	const run = await session.exec(["node", "--test", restored.path], {
		cwd: WORKSPACE_ROOT,
		timeoutMs,
	});
	const timedOut = run.timedOut;
	const passed = run.exitCode === 0 && !timedOut;
	const outcome: VerifyOutcome = passed ? "passed" : timedOut ? "timeout" : "failed";
	return Object.freeze({
		featureId: feature.id,
		passed,
		outcome,
		exitCode: run.exitCode,
		timedOut,
		tampered: restored.tampered,
		summary:
			outcome === "passed"
				? ""
				: summarize(outcome, run.exitCode, timeoutMs, run.stdout, run.stderr),
	});
}
