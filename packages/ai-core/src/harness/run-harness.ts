import { createHash, randomUUID } from "node:crypto";
import { access, constants, realpath, stat } from "node:fs/promises";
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
// The Worker can change the repository's settings, and a filter or an old index would then change
// what is committed without an error. No global settings are read, and attributes come from Git's
// built-in empty tree instead of the work directory or a file the settings name.
const GIT_ENV = {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_ATTR_SOURCE: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
	GIT_CONFIG_COUNT: "1",
	GIT_CONFIG_KEY_0: "core.attributesFile",
	GIT_CONFIG_VALUE_0: "/dev/null",
} as const;
// In the workspace that checks a bundle: the bundle and its clones, one for each passing feature.
const CHECK_BUNDLE = "export.bundle";
const CHECK_CLONE = `${WORKSPACE_ROOT}/repository`;
// The container workspace writes at most 32 MiB at once, and an export can be larger.
const WRITE_CHUNK_BYTES = 32 * 1024 * 1024;
const RESET_REASON =
	"its test fails in a new clone of the commits. Commit every file it needs, and use no path outside the repository.";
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
	/** The report's `unrecorded` says what the export lacks because of it. */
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
	/**
	 * Files of the host's own record (the feature list, the progress log, the tests) that the export
	 * does not hold as the host wrote them. Absent when it holds them all.
	 */
	readonly unrecorded?: readonly string[];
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

/** The repository as one file, read out of the workspace: what is checked is what is exported. */
interface Bundle {
	readonly fileName: string;
	readonly bytes: Uint8Array;
	/** The progress log it should hold. */
	readonly progress: string;
}

interface CheckedBundle extends Bundle {
	readonly unrecorded: readonly string[];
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
	try {
		await access(real, constants.W_OK | constants.X_OK);
	} catch {
		throw refuse("write-failed");
	}
	for (const from of [dirname(fileURLToPath(import.meta.url)), process.cwd()]) {
		const repository = findRepositoryRoot(from);
		if (repository === undefined) continue;
		const inside = await realpath(repository);
		if (real === inside || real.startsWith(`${inside}${sep}`)) throw refuse("inside-repository");
	}
}

/** A backstop against a container that is never removed: longer than the run can take. */
function workspaceLifetimeMs({ session, maxSessions, verifyTimeoutMs }: HarnessLimits): number {
	// One agent run, with every feature verified before it, after it, and in the check of a bundle.
	const perRun = session.maxDurationMs + 3 * HARNESS_MAX_FEATURES * verifyTimeoutMs;
	const total = (INITIALIZER_MAX_RUNS + maxSessions) * perRun + LIFETIME_MARGIN_MS;
	return Math.min(MAX_TIME_LIMIT_MS, Math.ceil(total));
}

/** For the workspace that checks one bundle. */
function checkLifetimeMs({ verifyTimeoutMs }: HarnessLimits): number {
	const total = HARNESS_MAX_FEATURES * (verifyTimeoutMs + BUNDLE_TIMEOUT_MS) + LIFETIME_MARGIN_MS;
	return Math.min(MAX_TIME_LIMIT_MS, total);
}

function exec(
	session: WorkspaceSession,
	argv: readonly string[],
	timeoutMs = HARNESS_DEFAULT_COMMAND_TIMEOUT_MS,
	env?: Readonly<Record<string, string>>,
): Promise<ExecResult> {
	return session.exec(argv, { cwd: WORKSPACE_ROOT, timeoutMs, ...(env ? { env } : {}) });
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
	const git = (args: readonly string[]) => exec(session, ["git", ...args], undefined, GIT_ENV);
	// An index, a lock or attributes a command left could keep a file out or change it. The reset
	// makes a new index from the last commit; before the first commit it has nothing to do.
	await exec(session, ["rm", "-f", ".git/index", ".git/index.lock", ".git/info/attributes"]);
	await git(["reset", "-q"]);
	const paths = [
		FEATURE_LIST_FILE,
		PROGRESS_FILE,
		...scripts.featureIds().map(verificationScriptPath),
	];
	if (!succeeded(await git(["add", "--", ...paths]))) return false;
	const commit = await git([...GIT_COMMIT_CONFIG, "commit", "-m", message]);
	return succeeded(commit) || NOTHING_TO_COMMIT.test(commit.stdout);
}

/** A clone seen as a workspace, so a feature is verified there as it is in the work directory. */
function inClone(session: WorkspaceSession, clone: string): WorkspaceSession {
	const moved = (path: string) => `${clone}${path.slice(WORKSPACE_ROOT.length)}`;
	return {
		exec: (argv, options) => session.exec(argv, { ...options, cwd: moved(options.cwd) }),
		writeFile: (path, bytes) => session.writeFile(moved(path), bytes),
		readFile: (path) => session.readFile(moved(path)),
		exportFile: (path) => session.exportFile(moved(path)),
		close: () => session.close(),
	};
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/**
 * The host's files that a clone does not hold byte for byte. The hashes are taken in the check's
 * workspace before any generated code runs there.
 */
async function findUnrecorded(
	session: WorkspaceSession,
	clone: string,
	{ featureList, scripts }: HostState,
	progress: string,
): Promise<readonly string[]> {
	const expected = new Map([
		[FEATURE_LIST_FILE, sha256(featureList.compareWithCopy("").restoreContent)],
		[PROGRESS_FILE, sha256(progress)],
	]);
	for (const id of scripts.featureIds()) {
		expected.set(verificationScriptPath(id), scripts.get(id)?.sha256 ?? "");
	}
	const { exitCode, stdout, timedOut } = await session.exec(
		["sha256sum", "--", ...expected.keys()],
		{
			cwd: clone,
			timeoutMs: HARNESS_DEFAULT_COMMAND_TIMEOUT_MS,
		},
	);
	// A missing file has no line in the output and makes the exit code 1, which is an answer here.
	if (timedOut || exitCode > 1) throw workspaceFailure("書き出すファイルを確認");
	const found = new Set(stdout.split("\n"));
	return [...expected].flatMap(([path, hash]) => (found.has(`${hash}  ${path}`) ? [] : [path]));
}

/** Commits the host's record and reads the repository out of the workspace as one bundle. */
async function bundleRepository(harness: Harness, state: HostState): Promise<Bundle> {
	const { session, params } = harness;
	const { featureList, scripts, progressLog } = state;
	// Generated code ran since the files were last written, so each is written once more.
	for (const featureId of await restoreTests(session, scripts)) {
		progressLog.recordTampering({ kind: "verification-test", featureId });
	}
	await writeFeatureList(session, featureList);
	const progress = progressLog.render();
	await writeText(session, PROGRESS_FILE, progress);
	if (!(await commitHostFiles(session, scripts, FINAL_COMMIT))) {
		params.onEvent?.({ type: "commit-failed" });
	}

	const stamp = new Date(params.clock.now()).toISOString().replace(/[-:.]/g, "");
	const fileName = `harness-${stamp}.bundle`;
	// Inside the repository's own directory, so no commit can pick the bundle up.
	const source = `${WORKSPACE_ROOT}/.git/${fileName}`;
	const bundle = await exec(
		session,
		["git", "bundle", "create", source, "--all"],
		BUNDLE_TIMEOUT_MS,
	);
	if (!succeeded(bundle)) throw workspaceFailure("書き出すファイルを作成");
	return { fileName, bytes: await session.exportFile(source), progress };
}

/** Clones the bundle `count` times in a workspace that has nothing else in it. */
async function cloneBundle(
	session: WorkspaceSession,
	bytes: Uint8Array,
	count: number,
): Promise<readonly string[]> {
	if (bytes.length <= WRITE_CHUNK_BYTES) {
		await session.writeFile(`${WORKSPACE_ROOT}/${CHECK_BUNDLE}`, bytes);
	} else {
		const parts: string[] = [];
		for (let start = 0; start < bytes.length; start += WRITE_CHUNK_BYTES) {
			const part = `part-${parts.length}`;
			const chunk = bytes.subarray(start, start + WRITE_CHUNK_BYTES);
			await session.writeFile(`${WORKSPACE_ROOT}/${part}`, chunk);
			parts.push(part);
		}
		const join = ["sh", "-c", 'out=$1; shift; cat -- "$@" > "$out"', "sh", CHECK_BUNDLE, ...parts];
		if (!succeeded(await exec(session, join, BUNDLE_TIMEOUT_MS))) {
			throw workspaceFailure("書き出すファイルを確認");
		}
	}
	const clones = Array.from({ length: count }, (_, index) => `${CHECK_CLONE}-${index + 1}`);
	for (const clone of clones) {
		const command = ["git", "clone", "-q", CHECK_BUNDLE, clone];
		if (!succeeded(await exec(session, command, BUNDLE_TIMEOUT_MS))) {
			throw workspaceFailure("書き出すファイルを確認");
		}
	}
	return clones;
}

/**
 * Verifies every passing feature on a clone of the bundle, in a workspace of its own. The last
 * session is checked by no later one, and in the work directory a test could pass with files that
 * no commit holds. Each feature gets its own clone, because a test can leave such files too; all
 * are made before any generated code runs, which could change the bundle. A feature whose test fails here, or is not the host's test, is reset and
 * recorded as a regression.
 */
async function checkBundle(
	harness: Harness,
	state: HostState,
	bundle: Bundle,
): Promise<{ readonly regressed: readonly string[]; readonly unrecorded: readonly string[] }> {
	const { signal, limits, provider, onEvent } = harness.params;
	const { featureList, scripts, progressLog } = state;
	const regressed: string[] = [];
	let unrecorded: readonly string[];
	const session = await provider.create({ timeoutMs: checkLifetimeMs(limits), signal });
	try {
		const passing = featureList.snapshot().features.filter((item) => item.passes);
		// The host's files are compared even when no feature passes.
		const clones = await cloneBundle(session, bundle.bytes, Math.max(1, passing.length));
		unrecorded = await findUnrecorded(session, clones[0] as string, state, bundle.progress);
		for (const [index, feature] of passing.entries()) {
			signal.throwIfAborted();
			if (!unrecorded.includes(verificationScriptPath(feature.id))) {
				const clone = inClone(session, clones[index] as string);
				const run = await verifyFeature(clone, feature, limits.verifyTimeoutMs, scripts);
				// A verification the stop cut off says nothing about the feature.
				signal.throwIfAborted();
				if (run.passed) continue;
			}
			featureList.setPasses(feature.id, false);
			progressLog.recordRegression(feature.id);
			// In the work directory the test may still pass, so the next session needs the reason.
			progressLog.recordNextCandidates([`${feature.id}: ${RESET_REASON}`]);
			regressed.push(feature.id);
		}
	} finally {
		await closeWorkspace(session, onEvent);
	}
	if (regressed.length > 0) {
		// Without this a next session would take the old copy for a change the agent made.
		await writeFeatureList(harness.session, featureList);
		await writeText(harness.session, PROGRESS_FILE, progressLog.render());
	}
	return { regressed, unrecorded };
}

/** A failed removal must not replace the run's result or its error. */
async function closeWorkspace(
	session: WorkspaceSession,
	onEvent: RunHarnessParams["onEvent"],
): Promise<void> {
	await session.close().catch(() => onEvent?.({ type: "close-failed" }));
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
 * Runs sessions while a feature is open and the limit allows, and returns the bundle to export.
 * Before ending for either reason the passing features are verified on a clone of that bundle; a
 * regression opens them, and a remaining session takes it.
 */
async function runSessions(harness: Harness, state: HostState): Promise<CheckedBundle> {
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
		const bundle = await bundleRepository(harness, state);
		const { regressed, unrecorded } = await checkBundle(harness, state, bundle);
		if (regressed.length === 0) return { ...bundle, unrecorded };
		onEvent?.({ type: "final-regression", regressed });
		// With no session left the next bundle, which has the new record, is checked the same way.
		// Each round leaves fewer passing features, so this ends.
	}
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
	const { fileName, bytes, unrecorded } = await runSessions(harness, state);
	signal.throwIfAborted();
	const exportedTo = await writeExport({ exportDir: params.exportDir, fileName, bytes });
	onEvent?.({ type: "exported", path: exportedTo });
	const open = featureList.snapshot().features.some((feature) => !feature.passes);
	return reportOf(open ? "max-sessions" : "all-passed", progress, {
		exportedTo,
		...(unrecorded.length > 0 ? { unrecorded } : {}),
	});
}

/**
 * Runs the long-running harness: the Initializer prepares a git repository of its own inside a
 * container, Worker sessions implement one feature each until every feature passes or the session
 * limit is reached, and the repository is exported as one git bundle in `exportDir`. Before that the
 * bundle is checked in a second, short-lived container.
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
			if (session !== undefined) await closeWorkspace(session, onEvent);
		}
	});
}
