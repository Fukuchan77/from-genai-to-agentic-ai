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
import { createTracingObserver, type RunSpanOptions, withRunSpan } from "../observability/span";
import type { Clock } from "../ports/clock";
import type { WorkspaceSession } from "../ports/workspace-sandbox";
import type { ApprovalGate } from "../safety/approval-gate";
import { createRunSafety } from "../safety/external-content";
import { CanonicalFeatureList, type FeatureList, parseFeatureList } from "./feature-list";
import { HARNESS_ARTIFACT_MAX_BYTES, HARNESS_MAX_FEATURES, INITIALIZER_PROMPT } from "./prompts";
import { createHarnessTools, HARNESS_DEFAULT_COMMAND_TIMEOUT_MS } from "./tools";
import { CanonicalVerificationScripts, verificationScriptPath } from "./verification-scripts";
import { verifyFeature } from "./verify";

// One Initializer run and the host's check of what it left behind. Everything in the workspace was
// written by a model or by code it ran, so nothing is taken over before it has been validated.

/** The longest requirements text the Initializer takes, in characters. */
export const HARNESS_REQUIREMENTS_MAX_CHARS = 20_000;

// The container workspace takes only absolute paths below this root.
const WORKSPACE_ROOT = "/work";
const FEATURE_LIST_FILE = "feature_list.json";
const PROGRESS_FILE = "progress.md";
/** The most agent runs of one call: the first and one regeneration. */
export const INITIALIZER_MAX_RUNS = 2;
const MAX_REPORTED_ISSUES = 10;

/** Where the feature list breaks its format. Never the value found there. */
export interface FeatureListIssue {
	readonly path: string;
	readonly code: string;
}

/** Why one artifact cannot be used. `file` is relative to the workspace root. */
export type InitializerProblem =
	| {
			readonly file: string;
			readonly kind:
				| "missing"
				| "unreadable"
				| "empty"
				| "too-large"
				| "not-json"
				| "too-many-features"
				/** The test succeeds although nothing is implemented, so it can prove nothing. */
				| "passes-unimplemented";
	  }
	| {
			readonly file: string;
			readonly kind: "schema";
			readonly issues: readonly FeatureListIssue[];
	  };

export type InitializerResult =
	| {
			readonly status: "initialized";
			/** The host's feature list, every `passes` false. */
			readonly featureList: CanonicalFeatureList;
			/** The host's copies of the verification tests, one per feature. */
			readonly scripts: CanonicalVerificationScripts;
			/** One summary per agent run: one, or two after a regeneration. */
			readonly runs: readonly AgentRunSummary[];
	  }
	| {
			readonly status: "initializer-failed";
			/** What was still wrong after the regeneration. */
			readonly problems: readonly InitializerProblem[];
			readonly runs: readonly AgentRunSummary[];
	  };

export interface RunInitializerParams {
	/** The learner's description of what to build. */
	readonly requirements: string;
	/** The harness's workspace, already a git repository if the caller wants one. */
	readonly session: WorkspaceSession;
	readonly model: LanguageModel;
	/** The limits of each agent run. */
	readonly limits: LoopLimits;
	/** The time limit of one verification test. */
	readonly verifyTimeoutMs: number;
	/** Bound non-interactively, so anything that would need the learner is denied. */
	readonly gate: ApprovalGate;
	readonly clock: Clock;
	readonly signal: AbortSignal;
	readonly providerOptions?: GuardedAgentOptions<ToolSet>["providerOptions"] | undefined;
	readonly observers?: readonly RunObserver[] | undefined;
	/**
	 * When given, each agent run gets a run span of its own that carries its outcome, below
	 * `traceParent` and grouped under `runId`. Only the trace uses this ID.
	 */
	readonly trace?: RunSpanOptions | undefined;
}

type Artifact =
	| { readonly ok: true; readonly bytes: Uint8Array; readonly text: string }
	| { readonly ok: false; readonly problem: InitializerProblem };

type Inspection =
	| {
			readonly ok: true;
			readonly list: FeatureList;
			readonly tests: readonly { readonly featureId: string; readonly bytes: Uint8Array }[];
	  }
	| { readonly ok: false; readonly problems: readonly InitializerProblem[] };

/**
 * What a failed read says about the file itself. Undefined means the failure is the workspace's,
 * which must not be reported to the model as a mistake in its files.
 */
function badFileKind(error: unknown): "missing" | "unreadable" | undefined {
	if (!(error instanceof PlatformError)) return undefined;
	const { reason, operation, status } = error.details;
	// The fake workspace says "not-found"; the container engine answers 404 to the archive request.
	if (error.code === "source-unavailable" && reason === "not-found") return "missing";
	if (operation === "get-archive" && status === 404) return "missing";
	// Too large for the port, or not a regular file (a link or a directory).
	if (error.code === "output-invalid") return "unreadable";
	return undefined;
}

async function readArtifact(session: WorkspaceSession, file: string): Promise<Artifact> {
	let bytes: Uint8Array;
	try {
		bytes = await session.readFile(`${WORKSPACE_ROOT}/${file}`);
	} catch (error) {
		const kind = badFileKind(error);
		if (kind === undefined) throw error;
		return { ok: false, problem: { file, kind } };
	}
	if (bytes.length > HARNESS_ARTIFACT_MAX_BYTES) {
		return { ok: false, problem: { file, kind: "too-large" } };
	}
	const text = new TextDecoder().decode(bytes);
	// A blank test would pass without testing anything.
	if (text.trim() === "") return { ok: false, problem: { file, kind: "empty" } };
	return { ok: true, bytes, text };
}

function parseList(
	text: string,
):
	| { readonly ok: true; readonly list: FeatureList }
	| { readonly ok: false; readonly problem: InitializerProblem } {
	const file = FEATURE_LIST_FILE;
	let list: FeatureList;
	try {
		list = parseFeatureList(text);
	} catch (error) {
		const details = error instanceof PlatformError ? error.details : {};
		if (details.reason !== "schema") return { ok: false, problem: { file, kind: "not-json" } };
		const issues = (details.issues as readonly FeatureListIssue[]).slice(0, MAX_REPORTED_ISSUES);
		return { ok: false, problem: { file, kind: "schema", issues } };
	}
	if (list.features.length > HARNESS_MAX_FEATURES) {
		return { ok: false, problem: { file, kind: "too-many-features" } };
	}
	return { ok: true, list };
}

/** Reads and validates every artifact, collecting all problems so one retry can fix them all. */
async function inspectArtifacts(session: WorkspaceSession): Promise<Inspection> {
	const problems: InitializerProblem[] = [];
	const tests: { featureId: string; bytes: Uint8Array }[] = [];
	let list: FeatureList | undefined;

	const listFile = await readArtifact(session, FEATURE_LIST_FILE);
	const parsed = listFile.ok ? parseList(listFile.text) : listFile;
	if (parsed.ok) list = parsed.list;
	else problems.push(parsed.problem);

	// The schema has checked every id, so each path stays inside tests/.
	for (const { id } of list?.features ?? []) {
		const test = await readArtifact(session, verificationScriptPath(id));
		if (test.ok) tests.push({ featureId: id, bytes: test.bytes });
		else problems.push(test.problem);
	}

	const progress = await readArtifact(session, PROGRESS_FILE);
	if (!progress.ok) problems.push(progress.problem);

	if (list === undefined || problems.length > 0) {
		// A removed container answers 404 like a missing file. A command throws if it is gone.
		await session.exec(["ls", WORKSPACE_ROOT], {
			cwd: WORKSPACE_ROOT,
			timeoutMs: HARNESS_DEFAULT_COMMAND_TIMEOUT_MS,
		});
		return { ok: false, problems };
	}
	return { ok: true, list, tests };
}

function describeProblem(problem: InitializerProblem): string {
	const { file } = problem;
	switch (problem.kind) {
		case "missing":
			return `${file} がありません。`;
		case "unreadable":
			return `${file} を通常のファイルとして読めません。`;
		case "empty":
			return `${file} が空です。`;
		case "too-large":
			return `${file} が大きすぎます（${HARNESS_ARTIFACT_MAX_BYTES} バイトまで）。`;
		case "not-json":
			return `${file} が JSON として読めません。`;
		case "too-many-features":
			return `${file} の機能が多すぎます（${HARNESS_MAX_FEATURES} 件まで）。`;
		case "passes-unimplemented":
			return `${file} は、機能を実装する前に成功しました。機能の結果を assert で確かめるテストにし、機能の実装は作業ディレクトリに置かないでください。`;
		case "schema": {
			const where = problem.issues.map(({ path, code }) => `${path || "(全体)"}: ${code}`);
			return `${file} が指定の形式に合いません（${where.join(", ")}）。`;
		}
	}
}

function runMessage(requirements: string, problems: readonly InitializerProblem[]): string {
	const request = ["<requirements>", requirements, "</requirements>"];
	const lead =
		problems.length === 0
			? ["次の要件から、機能リスト、検証テスト、進捗ログを作ってください。"]
			: [
					"前回の成果物に次の問題があります。問題を直してください。問題のないファイルはそのままで構いません。",
					...problems.map((problem) => `- ${describeProblem(problem)}`),
				];
	return [...lead, "", ...request].join("\n");
}

/** One guarded agent run. A limit ending it is not an error: the artifacts are judged afterwards. */
async function runAgent(params: RunInitializerParams, prompt: string): Promise<AgentRunSummary> {
	const { session, limits, clock, gate } = params;
	const runId = `harness-initializer-${randomUUID()}`;
	const { tools } = buildToolSet(
		createHarnessTools({
			role: "initializer",
			session,
			// A command limit above the tool limit would never be reached.
			commandTimeoutMs: Math.min(HARNESS_DEFAULT_COMMAND_TIMEOUT_MS, limits.toolTimeoutMs),
		}),
		{},
		{ clock, toolTimeoutMs: limits.toolTimeoutMs, gate: gate.handle(runId) },
	);
	const guarded = createGuardedAgent({
		model: params.model,
		instructions: INITIALIZER_PROMPT.render(),
		tools,
		limits,
		clock,
		approval: gate.bind({
			runId,
			tools: asRiskAware(tools),
			safety: createRunSafety({ log: createExternalContentLog() }),
			interactive: false,
		}),
		signal: params.signal,
		providerOptions: params.providerOptions,
		observers: params.observers,
	});
	try {
		await guarded.agent.generate({ prompt, abortSignal: guarded.abortSignal });
	} catch (error) {
		// Only the run's own deadline is a limit; every other error ends the call.
		if ((await guarded.done).stopReason !== "timeout") throw error;
	}
	return guarded.done;
}

/**
 * One agent run inside its own run span, when the caller traces. The observer is made inside the
 * span, so a second run cannot overwrite the first one's outcome.
 */
function runTraced(params: RunInitializerParams, prompt: string): Promise<AgentRunSummary> {
	const { trace, observers = [] } = params;
	if (trace === undefined) return runAgent(params, prompt);
	return withRunSpan("harness.initializer", trace, () =>
		runAgent({ ...params, observers: [...observers, createTracingObserver()] }, prompt),
	);
}

/**
 * Runs every test once in the workspace, where no feature is implemented yet. A test that succeeds
 * there checks nothing (or the Initializer implemented the feature), and would later mark the
 * feature as done without any work.
 */
async function findTestsPassingEarly(
	params: RunInitializerParams,
	list: FeatureList,
	scripts: CanonicalVerificationScripts,
): Promise<readonly InitializerProblem[]> {
	const problems: InitializerProblem[] = [];
	for (const feature of list.features) {
		params.signal.throwIfAborted();
		const run = await verifyFeature(params.session, feature, params.verifyTimeoutMs, scripts);
		if (run.passed) {
			problems.push({ file: verificationScriptPath(feature.id), kind: "passes-unimplemented" });
		}
	}
	return problems;
}

/**
 * Has the Initializer write `feature_list.json`, one `tests/<id>.test.mjs` per feature and
 * `progress.md`, then validates them on the host. Unusable artifacts get one regeneration, also
 * when a step, token or time limit ended the first run; after that the result is
 * `initializer-failed`. On success the host holds the feature list (every `passes` false) and the
 * canonical tests, and the workspace's feature list is overwritten from the host's. Every test has
 * run once and did not succeed.
 *
 * An abort rejects with the signal's reason. Model and workspace failures reject too: neither says
 * anything about the artifacts, so neither is retried or reported as `initializer-failed`.
 */
export async function runInitializer(params: RunInitializerParams): Promise<InitializerResult> {
	const { requirements, session, signal } = params;
	if (requirements.length > HARNESS_REQUIREMENTS_MAX_CHARS || requirements.trim() === "") {
		throw new PlatformError(
			"invalid-request",
			`要件記述は 1 文字以上 ${HARNESS_REQUIREMENTS_MAX_CHARS} 文字以内で指定してください。`,
		);
	}
	try {
		const runs: AgentRunSummary[] = [];
		let problems: readonly InitializerProblem[] = [];
		while (runs.length < INITIALIZER_MAX_RUNS) {
			signal.throwIfAborted();
			runs.push(await runTraced(params, runMessage(requirements, problems)));
			const inspected = await inspectArtifacts(session);
			signal.throwIfAborted();
			if (!inspected.ok) {
				problems = inspected.problems;
				continue;
			}
			const scripts = new CanonicalVerificationScripts();
			for (const { featureId, bytes } of inspected.tests) scripts.register(featureId, bytes);
			problems = await findTestsPassingEarly(params, inspected.list, scripts);
			signal.throwIfAborted();
			if (problems.length > 0) continue;
			const featureList = new CanonicalFeatureList(inspected.list);
			// Replaces the model's text, including any `passes: true` or repeated key in it.
			await session.writeFile(
				`${WORKSPACE_ROOT}/${FEATURE_LIST_FILE}`,
				new TextEncoder().encode(featureList.compareWithCopy("").restoreContent),
			);
			return { status: "initialized", featureList, scripts, runs };
		}
		return { status: "initializer-failed", problems, runs };
	} catch (error) {
		// Once the caller has aborted, whatever failed did so because of that.
		signal.throwIfAborted();
		throw error;
	}
}
