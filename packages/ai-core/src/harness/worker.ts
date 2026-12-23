import { randomUUID } from "node:crypto";
import type { LanguageModel, ToolSet } from "ai";
import { asRiskAware, buildToolSet } from "../aci/tool-set";
import {
	type AgentRunSummary,
	createExternalContentLog,
	createGuardedAgent,
	type GuardedAgentOptions,
	type LoopLimits,
	type RunObserver,
} from "../agents";
import { PlatformError } from "../errors";
import type { Clock } from "../ports/clock";
import type { WorkspaceSession } from "../ports/workspace-sandbox";
import type { ApprovalBinding, ApprovalGate } from "../safety/approval-gate";
import { createRunSafety } from "../safety/external-content";
import type { CanonicalFeatureList, Feature } from "./feature-list";
import type { AutoDenied, ProgressLog } from "./progress-log";
import { HARNESS_ARTIFACT_MAX_BYTES, WORKER_PROMPT } from "./prompts";
import {
	createHarnessToolRuntime,
	createHarnessTools,
	createSessionEnd,
	HARNESS_DEFAULT_COMMAND_TIMEOUT_MS,
} from "./tools";
import type { CanonicalVerificationScripts } from "./verification-scripts";
import { verifyFeature } from "./verify";

// One Worker session: the host checks what already passed, has a guarded agent implement one failing
// feature, and puts its own files back. The workspace was written by a model and by code it ran, so
// nothing read from it is trusted and everything taken into the request is bounded.

/** The most characters of one feature's description that the request carries. */
export const WORKER_DESCRIPTION_MAX_CHARS = 500;
/** The most characters of one log (the workspace's notes, the harness's log, git) in the request. */
export const WORKER_SECTION_MAX_CHARS = 8_000;

// The container workspace takes only absolute paths below this root.
const WORKSPACE_ROOT = "/work";
const FEATURE_LIST_PATH = `${WORKSPACE_ROOT}/feature_list.json`;
const PROGRESS_PATH = `${WORKSPACE_ROOT}/progress.md`;
const TEST_DIRECTORY = `${WORKSPACE_ROOT}/tests`;
const GIT_LOG_COMMITS = 30;
const UNREADABLE_HISTORY = "（履歴を読めませんでした）";

export interface RunWorkerSessionParams {
	/** The harness's workspace, a git repository holding what the earlier runs left. */
	readonly session: WorkspaceSession;
	/** The host's feature list; this session changes its `passes`. */
	readonly featureList: CanonicalFeatureList;
	/** The host's copies of the verification tests. */
	readonly scripts: CanonicalVerificationScripts;
	/** The host's progress log, shared by all sessions; this call starts its next section. */
	readonly progressLog: ProgressLog;
	readonly model: LanguageModel;
	/** The limits of the agent run. */
	readonly limits: LoopLimits;
	/** The time limit of one verification test. */
	readonly verifyTimeoutMs: number;
	/** Bound non-interactively, so anything that would need the learner is denied. */
	readonly gate: ApprovalGate;
	readonly clock: Clock;
	readonly signal: AbortSignal;
	readonly providerOptions?: GuardedAgentOptions<ToolSet>["providerOptions"] | undefined;
	readonly observers?: readonly RunObserver[] | undefined;
}

export interface WorkerSessionResult {
	/** Features that had passed and no longer did when the session started. */
	readonly regressed: readonly string[];
	/** The feature this session made pass, if it did. */
	readonly completed: string | undefined;
	/** Undefined when no feature was left to work on, so no agent ran. */
	readonly run: AgentRunSummary | undefined;
	/** The calls that needed a learner and were denied: how many and of which tools. */
	readonly autoDenied: AutoDenied;
}

/** Whether a failed read says something about the file itself, rather than about the workspace. */
function isBadFile(error: unknown): boolean {
	if (!(error instanceof PlatformError)) return false;
	const { reason, operation, status } = error.details;
	// The fake workspace says "not-found"; the container engine answers 404 to the archive request.
	if (error.code === "source-unavailable" && reason === "not-found") return true;
	if (operation === "get-archive" && status === 404) return true;
	// Too large for the port, or not a regular file (a link or a directory).
	return error.code === "output-invalid";
}

/** The file's bytes, or undefined when it is missing or unreadable. */
async function readIfPossible(
	session: WorkspaceSession,
	path: string,
): Promise<Uint8Array | undefined> {
	try {
		return await session.readFile(path);
	} catch (error) {
		if (isBadFile(error)) return undefined;
		throw error;
	}
}

async function writeText(session: WorkspaceSession, path: string, text: string): Promise<void> {
	await session.writeFile(path, new TextEncoder().encode(text));
}

function canonicalListText(featureList: CanonicalFeatureList): string {
	// `restoreContent` is the canonical list as file text; the empty copy is only a way to ask.
	return featureList.compareWithCopy("").restoreContent;
}

/** Whether the workspace's feature list says something else than the host's. */
async function featureListChanged(
	session: WorkspaceSession,
	featureList: CanonicalFeatureList,
): Promise<boolean> {
	const bytes = await readIfPossible(session, FEATURE_LIST_PATH);
	// A copy far beyond any honest one is changed; there is no need to parse it to know that.
	if (bytes === undefined || bytes.length > 4 * HARNESS_ARTIFACT_MAX_BYTES) return true;
	return featureList.compareWithCopy(new TextDecoder().decode(bytes)).differences.length > 0;
}

/**
 * Writes the host's verification tests and feature list over the workspace's, and records in the
 * progress log what differed from them.
 */
async function restoreCanonicalFiles(params: RunWorkerSessionParams): Promise<void> {
	const { session, featureList, scripts, progressLog } = params;
	// A command can remove the directory, and the container cannot write into a missing one.
	await session.exec(["mkdir", "-p", TEST_DIRECTORY], {
		cwd: WORKSPACE_ROOT,
		timeoutMs: HARNESS_DEFAULT_COMMAND_TIMEOUT_MS,
	});
	for (const { featureId, tampered } of await scripts.restoreAll(session)) {
		if (tampered) progressLog.recordTampering({ kind: "verification-test", featureId });
	}
	if (await featureListChanged(session, featureList)) {
		progressLog.recordTampering({ kind: "feature-list" });
	}
	await writeText(session, FEATURE_LIST_PATH, canonicalListText(featureList));
}

/** Runs the test of every passing feature and resets the ones that no longer succeed. */
async function resetRegressions(params: RunWorkerSessionParams): Promise<readonly string[]> {
	const { session, featureList, scripts, progressLog, signal, verifyTimeoutMs } = params;
	const regressed: string[] = [];
	for (const feature of featureList.snapshot().features.filter((item) => item.passes)) {
		signal.throwIfAborted();
		const run = await verifyFeature(session, feature, verifyTimeoutMs, scripts);
		// A verification the abort cut off says nothing about the feature.
		signal.throwIfAborted();
		if (run.passed) continue;
		featureList.setPasses(feature.id, false);
		progressLog.recordRegression(feature.id);
		regressed.push(feature.id);
	}
	return regressed;
}

/** The start (or end) of a text, without half of a surrogate pair at the cut. */
function clip(text: string, limit: number, keep: "start" | "end" = "start"): string {
	if (text.length <= limit) return text;
	return keep === "start"
		? `${text.slice(0, limit).toWellFormed()}...`
		: `...${text.slice(-limit).toWellFormed()}`;
}

/**
 * The harness's log, preceded by what the workspace's file holds beyond it (the Initializer's notes
 * before the first session). Later the file is an earlier state of the same log and adds nothing.
 */
async function progressText(session: WorkspaceSession, progressLog: ProgressLog): Promise<string> {
	const bytes = await readIfPossible(session, PROGRESS_PATH);
	const notes = new TextDecoder().decode(bytes?.subarray(0, HARNESS_ARTIFACT_MAX_BYTES));
	const log = progressLog.render();
	const recent = clip(log, WORKER_SECTION_MAX_CHARS, "end");
	return log.startsWith(notes) ? recent : `${clip(notes, WORKER_SECTION_MAX_CHARS)}\n${recent}`;
}

async function historyText(session: WorkspaceSession): Promise<string> {
	const run = await session.exec(["git", "log", "--oneline", "-n", String(GIT_LOG_COMMITS)], {
		cwd: WORKSPACE_ROOT,
		timeoutMs: HARNESS_DEFAULT_COMMAND_TIMEOUT_MS,
	});
	if (run.exitCode !== 0 || run.timedOut) return UNREADABLE_HISTORY;
	return clip(run.stdout, WORKER_SECTION_MAX_CHARS);
}

function listText(features: readonly Feature[]): string {
	// Descriptions are cut, never features: a hidden one could not be chosen.
	const listed = features.map((feature) => ({
		...feature,
		description: clip(feature.description, WORKER_DESCRIPTION_MAX_CHARS),
	}));
	return JSON.stringify({ features: listed });
}

async function sessionMessage(params: RunWorkerSessionParams): Promise<string> {
	const { session, featureList, progressLog } = params;
	const section = (tag: string, body: string) => [`<${tag}>`, body, `</${tag}>`];
	return [
		"<feature-list> の passes が false の機能を 1 つだけ選んで実装し、markFeaturePassing で合格を記録してください。",
		"",
		...section("feature-list", listText(featureList.snapshot().features)),
		...section("progress-log", await progressText(session, progressLog)),
		...section("git-log", await historyText(session)),
	].join("\n");
}

/** One guarded agent run. A limit ending it is not an error: the session is wrapped up as usual. */
async function runAgent(
	params: RunWorkerSessionParams,
	prompt: string,
): Promise<{ readonly run: AgentRunSummary; readonly autoDenied: AutoDenied }> {
	const { session, featureList, scripts, progressLog, verifyTimeoutMs, limits, clock, gate } =
		params;
	const runId = `harness-worker-${randomUUID()}`;
	const sessionEnd = createSessionEnd();
	const { tools } = buildToolSet(
		createHarnessTools({
			role: "worker",
			session,
			// A command limit above the tool limit would never be reached.
			commandTimeoutMs: Math.min(HARNESS_DEFAULT_COMMAND_TIMEOUT_MS, limits.toolTimeoutMs),
			verification: { featureList, scripts, progressLog, verifyTimeoutMs, sessionEnd },
		}),
		{},
		// The harness's runtime lets one verification outlast the usual tool limit.
		createHarnessToolRuntime(
			{ clock, toolTimeoutMs: limits.toolTimeoutMs, gate: gate.handle(runId) },
			verifyTimeoutMs,
		),
	);
	const binding = gate.bind({
		runId,
		tools: asRiskAware(tools),
		// The harness's own files are not external content, so the run is never tainted.
		safety: createRunSafety({ log: createExternalContentLog() }),
		interactive: false,
	});
	// With no learner to ask, every denial is the gate's own. Only names are kept, never inputs.
	const denied: string[] = [];
	const approval: ApprovalBinding = {
		...binding,
		policy: (toolName, input) => {
			const decision = binding.policy(toolName, input);
			if (typeof decision === "object") denied.push(toolName);
			return decision;
		},
	};
	const guarded = createGuardedAgent({
		model: params.model,
		instructions: WORKER_PROMPT.render(),
		tools,
		limits,
		clock,
		approval,
		signal: params.signal,
		providerOptions: params.providerOptions,
		observers: params.observers,
		// Turns every tool off once a feature passed.
		prepareStep: () => sessionEnd.prepareStep(),
	});
	try {
		await guarded.agent.generate({ prompt, abortSignal: guarded.abortSignal });
	} catch (error) {
		// Only the run's own deadline is a limit; every other error ends the session.
		if ((await guarded.done).stopReason !== "timeout") throw error;
	}
	return {
		run: await guarded.done,
		autoDenied: { count: denied.length, toolNames: [...new Set(denied)] },
	};
}

/**
 * Runs one Worker session. First every passing feature is verified in the workspace, and one whose
 * test no longer succeeds is reset and recorded as a regression. Then a guarded agent gets the
 * feature list, the progress log and the git history, and implements one failing feature. After it,
 * changes to the feature list or the tests are undone and recorded. The progress log is written to
 * the workspace at the end; only a feature that passed was committed.
 *
 * An abort rejects with the signal's reason. Model and workspace failures reject too.
 */
export async function runWorkerSession(
	params: RunWorkerSessionParams,
): Promise<WorkerSessionResult> {
	const { session, featureList, progressLog, signal } = params;
	signal.throwIfAborted();
	try {
		progressLog.beginSession();
		// Also catches what a session that was cut off left behind.
		await restoreCanonicalFiles(params);
		const regressed = await resetRegressions(params);
		await writeText(session, FEATURE_LIST_PATH, canonicalListText(featureList));

		const open = featureList.snapshot().features.filter((feature) => !feature.passes);
		let agent: Awaited<ReturnType<typeof runAgent>> | undefined;
		if (open.length > 0) {
			const prompt = await sessionMessage(params);
			signal.throwIfAborted();
			agent = await runAgent(params, prompt);
			signal.throwIfAborted();
			await restoreCanonicalFiles(params);
		}

		const autoDenied = agent?.autoDenied ?? { count: 0, toolNames: [] };
		progressLog.recordAutoDenied(autoDenied);
		await writeText(session, PROGRESS_PATH, progressLog.render());
		const openIds = new Set(open.map((feature) => feature.id));
		return {
			regressed,
			completed: featureList
				.snapshot()
				.features.find((feature) => feature.passes && openIds.has(feature.id))?.id,
			run: agent?.run,
			autoDenied,
		};
	} catch (error) {
		// Once the caller has aborted, whatever failed did so because of that.
		signal.throwIfAborted();
		throw error;
	}
}
