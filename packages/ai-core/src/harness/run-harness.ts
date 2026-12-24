import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { LanguageModel, ToolSet } from "ai";
import { z } from "zod";
import type { GuardedAgentOptions, LoopLimits, StopReason } from "../agents";
import { PlatformError } from "../errors";
import { ollamaRuntimeOptions } from "../models/runtime-options";
import type { ModelEntry } from "../models/types";
import { createTracingObserver, type RunSpanOptions, withRunSpan } from "../observability/span";
import type { Clock } from "../ports/clock";
import type {
	ExecResult,
	WorkspaceSandboxProvider,
	WorkspaceSession,
} from "../ports/workspace-sandbox";
import { type ApprovalGate, createApprovalGate } from "../safety/approval-gate";
import { createMemoryAuditLog } from "../safety/audit-log";
import type { WorkspaceSelection } from "../sandbox/select-workspace";
import { type ExportRefusal, findRepositoryRoot, writeExport } from "./export";
import type { CanonicalFeatureList } from "./feature-list";
import { INITIALIZER_MAX_RUNS, type InitializerProblem, runInitializer } from "./initializer";
import { type AutoDenied, createProgressLog, type ProgressLog } from "./progress-log";
import { HARNESS_MAX_FEATURES } from "./prompts";
import { HARNESS_DEFAULT_COMMAND_TIMEOUT_MS } from "./tools";
import { type CanonicalVerificationScripts, verificationScriptPath } from "./verification-scripts";
import { verifyFeature } from "./verify";
import { runWorkerSession } from "./worker";

// The harness's control flow is code, not a model: it decides how many sessions run, when the work
// is done and what leaves the container. The only write to the host is the one exported bundle;
// the approval audit of these non-interactive runs stays in memory and ends with the process.

// The container workspace takes only absolute paths below this root.
const WORKSPACE_ROOT = "/work";
const FEATURE_LIST_FILE = "feature_list.json";
const PROGRESS_FILE = "progress.md";
const INITIAL_COMMIT = "Initialize the harness workspace";
const FINAL_COMMIT = "Record the harness state";
// A hook or a signing setting left in the repository's configuration must not stop the commits the
// export depends on.
const GIT_COMMIT_CONFIG = [
	"-c",
	"core.hooksPath=/dev/null",
	"-c",
	"commit.gpgsign=false",
	"-c",
	"user.name=harness",
	"-c",
	"user.email=harness@localhost",
] as const;
// Git says so instead of failing for a different reason when the files are already committed.
const NOTHING_TO_COMMIT = /nothing (added )?to commit|no changes added to commit/;
const BUNDLE_TIMEOUT_MS = 60_000;
const MAX_TIME_LIMIT_MS = 7 * 24 * 60 * 60 * 1000;
const LIFETIME_MARGIN_MS = 10 * 60 * 1000;

/**
 * The arguments of the harness run command, as `node:util` `parseArgs` gives them: every value is a
 * string. `requirements` is a file and `export` a directory.
 */
export const harnessRunArgsSchema = z.strictObject({
	requirements: z.string().min(1),
	export: z.string().min(1),
	maxSessions: z.coerce.number().int().positive().optional(),
});

export interface HarnessLimits {
	/** The limits of each agent run. */
	readonly session: LoopLimits;
	/** The most Worker sessions. */
	readonly maxSessions: number;
	/** The time limit of one verification test. */
	readonly verifyTimeoutMs: number;
}

/** Progress of a run. It carries feature IDs, counts and closed codes, never a model's text. */
export type HarnessEvent =
	| { readonly type: "initialized"; readonly features: number }
	| { readonly type: "session-started"; readonly session: number; readonly remaining: number }
	| {
			readonly type: "session-finished";
			readonly session: number;
			readonly completed: string | undefined;
			readonly regressed: readonly string[];
			readonly stopReason: StopReason | undefined;
	  }
	/** The check before the end reset these features. */
	| { readonly type: "final-regression"; readonly regressed: readonly string[] }
	/** The export lacks the last record, but holds every earlier commit. */
	| { readonly type: "commit-failed" }
	| { readonly type: "exported"; readonly path: string }
	/** The workspace may still exist. */
	| { readonly type: "close-failed" };

export interface HarnessReport {
	readonly status:
		| "all-passed"
		| "max-sessions"
		| "aborted"
		| "sandbox-unavailable"
		| "initializer-failed";
	/** Worker sessions started. */
	readonly sessions: number;
	/** Features that pass, and that do not. Both zero when no feature list was accepted. */
	readonly passed: number;
	readonly remaining: number;
	readonly exportedTo: string | undefined;
	/** The calls that needed a learner and were denied: how many and of which tools. */
	readonly autoDenied: AutoDenied;
	/** With `sandbox-unavailable`: why, and what to do about it. */
	readonly reason?: string;
	readonly guidance?: string;
	/** With `initializer-failed`: what was still wrong with the Initializer's files. */
	readonly problems?: readonly InitializerProblem[];
}

export interface RunHarnessParams {
	/** The learner's description of what to build. */
	readonly requirements: string;
	/** An existing absolute directory outside the platform's repository. */
	readonly exportDir: string;
	/** Whether the workspace can run at all, from `selectWorkspaceSandbox`. */
	readonly selection: WorkspaceSelection;
	readonly provider: WorkspaceSandboxProvider;
	readonly models: { readonly initializer: LanguageModel; readonly worker: LanguageModel };
	/** The catalog entry of the models; an Ollama model needs its context length on every call. */
	readonly entry: ModelEntry;
	readonly limits: HarnessLimits;
	readonly clock: Clock;
	/** The learner's stop. */
	readonly signal: AbortSignal;
	readonly onEvent?: ((event: HarnessEvent) => void) | undefined;
}

/** What the run has reached so far, so that a stop can still be reported. */
interface Progress {
	sessions: number;
	featureList: CanonicalFeatureList | undefined;
	denied: number;
	readonly deniedTools: Set<string>;
}

interface Harness {
	readonly params: RunHarnessParams;
	readonly session: WorkspaceSession;
	readonly gate: ApprovalGate;
	readonly trace: RunSpanOptions;
	readonly providerOptions: GuardedAgentOptions<ToolSet>["providerOptions"];
	readonly progress: Progress;
}

/** The host's own record of the work: what decides, and what is committed. */
interface HostState {
	readonly featureList: CanonicalFeatureList;
	readonly scripts: CanonicalVerificationScripts;
	readonly progressLog: ProgressLog;
}

function emptyProgress(): Progress {
	return { sessions: 0, featureList: undefined, denied: 0, deniedTools: new Set() };
}

function reportOf(
	status: HarnessReport["status"],
	progress: Progress,
	more: Partial<HarnessReport> = {},
): HarnessReport {
	const features = progress.featureList?.snapshot().features ?? [];
	const passed = features.filter((feature) => feature.passes).length;
	return {
		status,
		sessions: progress.sessions,
		passed,
		remaining: features.length - passed,
		exportedTo: undefined,
		autoDenied: { count: progress.denied, toolNames: [...progress.deniedTools] },
		...more,
	};
}

function assertLimits({ maxSessions, verifyTimeoutMs }: HarnessLimits): void {
	if (!Number.isSafeInteger(maxSessions) || maxSessions < 1) {
		throw new PlatformError("invalid-request", "最大セッション数は 1 以上の整数にしてください。");
	}
	if (
		!Number.isInteger(verifyTimeoutMs) ||
		verifyTimeoutMs < 1 ||
		verifyTimeoutMs > MAX_TIME_LIMIT_MS
	) {
		throw new PlatformError(
			"invalid-request",
			"検証テストの制限時間は 1 ミリ秒以上、7 日以内の整数にしてください。",
		);
	}
}

/**
 * Refuses an unusable export directory before any work is done, by the same rules as the write at
 * the end. `writeExport` checks again and is what protects the host.
 */
async function assertExportDirectory(exportDir: string): Promise<void> {
	const refuse = (reason: ExportRefusal) =>
		new PlatformError("invalid-request", `Export refused: ${reason}.`, { reason });
	if (!isAbsolute(exportDir)) throw refuse("relative");
	if (exportDir.split(sep).some((segment) => segment === "." || segment === "..")) {
		throw refuse("invalid-directory");
	}
	let real: string;
	try {
		real = await realpath(exportDir);
	} catch {
		throw refuse("not-found");
	}
	// `realpath` follows every link on the way, so a different path means there was one.
	if (real !== resolve(exportDir)) throw refuse("symlink");
	if (!(await stat(real)).isDirectory()) throw refuse("not-directory");
	for (const from of [dirname(fileURLToPath(import.meta.url)), process.cwd()]) {
		const repository = findRepositoryRoot(from);
		if (repository === undefined) continue;
		const inside = await realpath(repository);
		if (real === inside || real.startsWith(`${inside}${sep}`)) throw refuse("inside-repository");
	}
}

/** A backstop against a container that is never removed: longer than the run can take. */
function workspaceLifetimeMs({ session, maxSessions, verifyTimeoutMs }: HarnessLimits): number {
	// One agent run, with every feature verified before and after it.
	const perRun = session.maxDurationMs + 2 * HARNESS_MAX_FEATURES * verifyTimeoutMs;
	const total = (INITIALIZER_MAX_RUNS + maxSessions) * perRun + LIFETIME_MARGIN_MS;
	return Math.min(MAX_TIME_LIMIT_MS, Math.ceil(total));
}

function exec(
	session: WorkspaceSession,
	argv: readonly string[],
	timeoutMs = HARNESS_DEFAULT_COMMAND_TIMEOUT_MS,
): Promise<ExecResult> {
	return session.exec(argv, { cwd: WORKSPACE_ROOT, timeoutMs });
}

const succeeded = (run: ExecResult): boolean => run.exitCode === 0 && !run.timedOut;

/** The command's output is not quoted: generated code can write it. */
function workspaceFailure(what: string): PlatformError {
	return new PlatformError("provider-unavailable", `ワークスペースで${what}できませんでした。`);
}

async function writeText(session: WorkspaceSession, file: string, text: string): Promise<void> {
	await session.writeFile(`${WORKSPACE_ROOT}/${file}`, new TextEncoder().encode(text));
}

/** Writes the host's verification tests over the workspace's; returns the features whose differed. */
async function restoreTests(
	session: WorkspaceSession,
	scripts: CanonicalVerificationScripts,
): Promise<readonly string[]> {
	// A command can remove the directory, and the container cannot write into a missing one.
	await exec(session, ["mkdir", "-p", `${WORKSPACE_ROOT}/tests`]);
	const restored = await scripts.restoreAll(session);
	return restored.filter((result) => result.tampered).map((result) => result.featureId);
}

async function writeFeatureList(
	session: WorkspaceSession,
	featureList: CanonicalFeatureList,
): Promise<void> {
	// `restoreContent` is the canonical list as file text; the empty copy is only a way to ask.
	await writeText(session, FEATURE_LIST_FILE, featureList.compareWithCopy("").restoreContent);
}

/**
 * Commits the host's files and nothing else: whatever else the agents left, staged or not, may be
 * unfinished. Returns false when git refused.
 */
async function commitHostFiles(
	session: WorkspaceSession,
	scripts: CanonicalVerificationScripts,
	message: string,
): Promise<boolean> {
	// Unstages what a command staged by hand. With nothing to unstage its result does not matter.
	await exec(session, ["git", "reset", "-q"]);
	const paths = [
		FEATURE_LIST_FILE,
		PROGRESS_FILE,
		...scripts.featureIds().map(verificationScriptPath),
	];
	if (!succeeded(await exec(session, ["git", "add", "--", ...paths]))) return false;
	const commit = await exec(session, ["git", ...GIT_COMMIT_CONFIG, "commit", "-m", message]);
	return succeeded(commit) || NOTHING_TO_COMMIT.test(commit.stdout);
}

/**
 * Verifies every passing feature once more, because the last session is checked by no later one. A
 * feature whose test no longer succeeds is reset and recorded as a regression.
 */
async function verifyPassingAgain(harness: Harness, state: HostState): Promise<readonly string[]> {
	const { session, params } = harness;
	const { signal, limits } = params;
	const { featureList, scripts, progressLog } = state;
	const regressed: string[] = [];
	for (const feature of featureList.snapshot().features.filter((item) => item.passes)) {
		signal.throwIfAborted();
		// Restores this feature's test again first: the previous test run could have rewritten it.
		const run = await verifyFeature(session, feature, limits.verifyTimeoutMs, scripts);
		// A verification the stop cut off says nothing about the feature.
		signal.throwIfAborted();
		if (run.tampered) {
			progressLog.recordTampering({ kind: "verification-test", featureId: feature.id });
		}
		if (run.passed) continue;
		featureList.setPasses(feature.id, false);
		progressLog.recordRegression(feature.id);
		regressed.push(feature.id);
	}
	if (regressed.length > 0) {
		// Without this a next session would take the old copy for a change the agent made.
		await writeFeatureList(session, featureList);
		await writeText(session, PROGRESS_FILE, progressLog.render());
	}
	return regressed;
}

async function runSession(harness: Harness, state: HostState): Promise<void> {
	const { params, session, gate, trace, providerOptions, progress } = harness;
	const { limits, signal, clock, models, onEvent } = params;
	progress.sessions += 1;
	const number = progress.sessions;
	const remaining = state.featureList.snapshot().features.filter((item) => !item.passes).length;
	onEvent?.({ type: "session-started", session: number, remaining });
	const result = await withRunSpan("harness.worker-session", trace, () =>
		runWorkerSession({
			session,
			...state,
			model: models.worker,
			limits: limits.session,
			verifyTimeoutMs: limits.verifyTimeoutMs,
			gate,
			clock,
			signal,
			providerOptions,
			// Made inside the span, so each session's outcome stays on its own span.
			observers: [createTracingObserver()],
		}),
	);
	progress.denied += result.autoDenied.count;
	for (const name of result.autoDenied.toolNames) progress.deniedTools.add(name);
	onEvent?.({
		type: "session-finished",
		session: number,
		completed: result.completed,
		regressed: result.regressed,
		stopReason: result.run?.stopReason,
	});
}

/**
 * Runs sessions while a feature is open and the limit allows. Before ending for either reason the
 * passing features are verified again; a regression opens them, and a remaining session takes it.
 */
async function runSessions(harness: Harness, state: HostState): Promise<void> {
	const { params } = harness;
	const { signal, limits, onEvent } = params;
	for (;;) {
		signal.throwIfAborted();
		const open = state.featureList.snapshot().features.some((feature) => !feature.passes);
		const spent = harness.progress.sessions >= limits.maxSessions;
		if (open && !spent) {
			await runSession(harness, state);
			continue;
		}
		const regressed = await verifyPassingAgain(harness, state);
		if (regressed.length === 0) return;
		onEvent?.({ type: "final-regression", regressed });
		if (spent) return;
	}
}

/** Commits the final record, bundles the repository and writes that one file to the host. */
async function exportRepository(harness: Harness, state: HostState): Promise<string> {
	const { session, params } = harness;
	const { signal, clock, exportDir, onEvent } = params;
	const { featureList, scripts, progressLog } = state;
	// The last verification ran generated code, so every file is written from the host's once more.
	for (const featureId of await restoreTests(session, scripts)) {
		progressLog.recordTampering({ kind: "verification-test", featureId });
	}
	await writeFeatureList(session, featureList);
	await writeText(session, PROGRESS_FILE, progressLog.render());
	if (!(await commitHostFiles(session, scripts, FINAL_COMMIT))) {
		onEvent?.({ type: "commit-failed" });
	}

	const stamp = new Date(clock.now()).toISOString().replace(/[-:.]/g, "");
	const fileName = `harness-${stamp}.bundle`;
	// Inside the repository's own directory, so no commit can pick the bundle up.
	const source = `${WORKSPACE_ROOT}/.git/${fileName}`;
	const bundle = await exec(
		session,
		["git", "bundle", "create", source, "--all"],
		BUNDLE_TIMEOUT_MS,
	);
	if (!succeeded(bundle)) throw workspaceFailure("書き出すファイルを作成");
	const bytes = await session.exportFile(source);
	signal.throwIfAborted();
	const exportedTo = await writeExport({ exportDir, fileName, bytes });
	onEvent?.({ type: "exported", path: exportedTo });
	return exportedTo;
}

/** The whole run inside an open workspace. */
async function runInWorkspace(harness: Harness): Promise<HarnessReport> {
	const { params, session, gate, trace, providerOptions, progress } = harness;
	const { limits, signal, clock, models, requirements, onEvent } = params;

	// A repository of the work's own inside the workspace, never the platform's.
	if (!succeeded(await exec(session, ["git", "init", "-b", "main"]))) {
		throw workspaceFailure("git リポジトリを初期化");
	}
	const initialized = await runInitializer({
		requirements,
		session,
		model: models.initializer,
		limits: limits.session,
		verifyTimeoutMs: limits.verifyTimeoutMs,
		gate,
		clock,
		signal,
		providerOptions,
		trace,
	});
	if (initialized.status === "initializer-failed") {
		return reportOf("initializer-failed", progress, { problems: initialized.problems });
	}
	const { featureList, scripts } = initialized;
	progress.featureList = featureList;
	onEvent?.({ type: "initialized", features: featureList.snapshot().features.length });
	// Running the tests once may have changed them. The progress log is still the Initializer's.
	await restoreTests(session, scripts);
	if (!(await commitHostFiles(session, scripts, INITIAL_COMMIT))) {
		// Without a commit there is no history to read and nothing to bundle.
		throw workspaceFailure("最初のコミットを作成");
	}

	const state: HostState = { featureList, scripts, progressLog: createProgressLog() };
	await runSessions(harness, state);
	const exportedTo = await exportRepository(harness, state);
	const open = featureList.snapshot().features.some((feature) => !feature.passes);
	return reportOf(open ? "max-sessions" : "all-passed", progress, { exportedTo });
}

/**
 * Runs the long-running harness: the Initializer prepares a git repository of its own inside a
 * container, Worker sessions implement one feature each until every feature passes or the session
 * limit is reached, and the repository is exported as one git bundle in `exportDir`.
 *
 * A stop through `signal` removes the container and returns `aborted` without exporting. A missing
 * container runtime returns `sandbox-unavailable` without creating anything. An unusable export
 * directory or limit, and model or workspace failures, reject; the container is removed first.
 */
export async function runHarness(params: RunHarnessParams): Promise<HarnessReport> {
	const { selection, limits, signal, clock, entry, provider, onEvent } = params;
	const progress = emptyProgress();
	if (selection.kind === "disabled") {
		return reportOf("sandbox-unavailable", progress, {
			reason: selection.reason,
			guidance: selection.guidance,
		});
	}
	assertLimits(limits);
	await assertExportDirectory(params.exportDir);

	// Groups the trace of this run and nothing else; the approval runs keep their own IDs.
	const runId = `harness-${randomUUID()}`;
	return withRunSpan("harness.run", { runId }, async (traceParent) => {
		let session: WorkspaceSession | undefined;
		try {
			signal.throwIfAborted();
			session = await provider.create({ timeoutMs: workspaceLifetimeMs(limits), signal });
			return await runInWorkspace({
				params,
				session,
				gate: createApprovalGate({ clock, audit: createMemoryAuditLog() }),
				trace: { runId, traceParent },
				providerOptions: ollamaRuntimeOptions(entry).providerOptions,
				progress,
			});
		} catch (error) {
			// Once the learner has stopped the run, whatever failed did so because of that.
			if (signal.aborted) return reportOf("aborted", progress);
			throw error;
		} finally {
			// A failed removal must not replace the run's result or its error.
			await session?.close().catch(() => onEvent?.({ type: "close-failed" }));
		}
	});
}
