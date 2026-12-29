import { z } from "zod";
import { type AnyAciTool, defineAciTool, ToolExecutionError } from "../aci";
import type { ToolRuntime } from "../aci/types";
import type { WorkspaceSession } from "../ports/workspace-sandbox";
import type { CanonicalFeatureList, Feature } from "./feature-list";
import type { ProgressLog } from "./progress-log";
import type { CanonicalVerificationScripts } from "./verification-scripts";
import { verifyFeature } from "./verify";

// The tools the harness's own agents (Initializer and Worker) use. Everything they do happens in
// the workspace session: files go through its port and commands through its argv `exec`, so the
// host is never touched. None of them declares `externalContent`: the files and output here were
// made by the harness's own agent inside the container, and treating them as untrusted external
// text would taint every run and put an approval in front of every write.

const WORKSPACE_ROOT = "/work";
const FEATURE_LIST_FILE = "feature_list.json";
const VERIFICATION_TEST_DIR = "tests";
// `HOME` of every command: caches and settings, not the work.
const HOME_DIR = ".home";
const GIT_DIR = ".git";

/** Characters of a file that `readFile` returns; the rest is cut and reported. */
export const HARNESS_READ_MAX_CHARS = 20_000;
/** Largest `content` that `writeFile` accepts, in characters. */
export const HARNESS_WRITE_MAX_CHARS = 200_000;
/** Directory entries that `listFiles` returns. */
export const HARNESS_LIST_MAX_ENTRIES = 200;
/** The end of stdout and of stderr that `runCommand` keeps; a failure is explained at the end. */
export const HARNESS_COMMAND_OUTPUT_TAIL_CHARS = 4_000;
/** The default time limit of one `runCommand` (and of one `ls`). */
export const HARNESS_DEFAULT_COMMAND_TIMEOUT_MS = 10_000;

/**
 * Time the tool limit keeps beyond the verification limit for what follows a passing verification:
 * the restored tests, two file writes and the `mkdir` and git runs. It leaves room for those four
 * commands at their 10 s limit and about 20 s for the files; it is no guaranteed bound.
 */
export const HARNESS_TOOL_TIMEOUT_MARGIN_MS = 60_000;

const WORKSPACE_FEATURE_LIST = `${WORKSPACE_ROOT}/${FEATURE_LIST_FILE}`;
const WORKSPACE_PROGRESS_LOG = `${WORKSPACE_ROOT}/progress.md`;
const COMMIT_SUBJECT_MAX_CHARS = 100;
const NEXT_CANDIDATE_LIMIT = 3;
const GIT_IDENTITY = ["-c", "user.name=harness", "-c", "user.email=harness@localhost"] as const;

const MAX_PATH_CHARS = 1_000;
const MAX_ARGV_ITEMS = 64;
const MAX_ARG_CHARS = 4_000;

export type HarnessRole = "initializer" | "worker";

/**
 * Says that the Worker's feature is done and its session must stop. `prepareStep` is what the
 * agent loop calls before each step: once a feature passed, it turns every tool off, so the model
 * can only answer in text and the loop ends as completed.
 */
export interface HarnessSessionEnd {
	readonly ended: boolean;
	end(): void;
	prepareStep(): { readonly activeTools: [] } | undefined;
}

export function createSessionEnd(): HarnessSessionEnd {
	let ended = false;
	return {
		get ended() {
			return ended;
		},
		end() {
			ended = true;
		},
		prepareStep() {
			return ended ? { activeTools: [] } : undefined;
		},
	};
}

/** What `markFeaturePassing` needs from the harness; it lives on the host, not in the workspace. */
export interface HarnessVerification {
	/** The host's feature list; `passes` changes only through this. */
	readonly featureList: CanonicalFeatureList;
	/** The host's copies of the verification tests, written back before each verification. */
	readonly scripts: CanonicalVerificationScripts;
	readonly progressLog: ProgressLog;
	/** Time limit of one verification run. */
	readonly verifyTimeoutMs: number;
	/** Told when a feature passed, so the session can stop. */
	readonly sessionEnd: HarnessSessionEnd;
}

export interface CreateHarnessToolsOptions {
	readonly role: HarnessRole;
	/** The run's workspace; every tool acts on this and nothing else. */
	readonly session: WorkspaceSession;
	/** Limit for one `runCommand`. Defaults to `HARNESS_DEFAULT_COMMAND_TIMEOUT_MS`. */
	readonly commandTimeoutMs?: number | undefined;
	/** Required for the worker (it gets `markFeaturePassing`), refused for the initializer. */
	readonly verification?: HarnessVerification | undefined;
}

function isPositiveFinite(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * The runtime the harness's tool set is built with. One verification may run for
 * `verifyTimeoutMs`, which is longer than the usual tool limit; with the usual limit a slow but
 * passing verification would time out in the tool and its result be thrown away. The tool limit
 * is raised to the verification limit plus the commit margin and never lowered.
 */
export function createHarnessToolRuntime(
	runtime: ToolRuntime,
	verifyTimeoutMs: number,
): ToolRuntime {
	if (!isPositiveFinite(verifyTimeoutMs)) {
		throw new RangeError("verifyTimeoutMs は正の有限な数にしてください。");
	}
	return {
		...runtime,
		toolTimeoutMs: Math.max(
			runtime.toolTimeoutMs,
			Math.ceil(verifyTimeoutMs) + HARNESS_TOOL_TIMEOUT_MARGIN_MS,
		),
	};
}

type Resolved =
	| { readonly ok: true; readonly segments: readonly string[] }
	| { readonly ok: false; readonly reason: string };

const OUTSIDE_REASON =
	"ワークスペース（/work）の外を指しているか、パスの形が不正です。/work の下の相対パスを指定してください。";

/**
 * Cleans a path the model wrote into the segments below the workspace root. `.`, empty segments
 * and `..` are resolved here, before any rule looks at the path, so `src/../feature_list.json` and
 * `./tests//a.test.mjs` are judged as the files they name. A path that climbs out of the root is
 * refused. One pass over the text.
 */
function resolveWorkspacePath(raw: string): Resolved {
	if (raw === "" || raw.length > MAX_PATH_CHARS || raw.includes("\0")) {
		return { ok: false, reason: OUTSIDE_REASON };
	}
	const segments: string[] = [];
	for (const segment of raw.split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") {
			if (segments.pop() === undefined) return { ok: false, reason: OUTSIDE_REASON };
			continue;
		}
		segments.push(segment);
	}
	if (!raw.startsWith("/")) return { ok: true, segments };
	// An absolute path must lie under the workspace root; the root's own name is dropped.
	if (segments[0] !== WORKSPACE_ROOT.slice(1)) return { ok: false, reason: OUTSIDE_REASON };
	return { ok: true, segments: segments.slice(1) };
}

function absolutePath(segments: readonly string[]): string {
	return segments.length === 0 ? WORKSPACE_ROOT : `${WORKSPACE_ROOT}/${segments.join("/")}`;
}

function relativePath(segments: readonly string[]): string {
	return segments.length === 0 ? "." : segments.join("/");
}

function resolveOrRefuse(raw: string): readonly string[] {
	const resolved = resolveWorkspacePath(raw);
	if (!resolved.ok) throw new ToolExecutionError(resolved.reason);
	return resolved.segments;
}

/**
 * The reason a write to this path is refused for this role, or undefined when it is allowed. The
 * Initializer creates the feature list and the verification tests, so only `.git` is closed to it.
 * The Worker may change neither of them: it could otherwise mark features as passing or weaken the
 * tests it has to pass. (A command can still write them; the host's canonical copies and the
 * restore before every verification are the second line.)
 */
function writeRefusal(role: HarnessRole, segments: readonly string[]): string | undefined {
	if (segments.length === 0) {
		return "ワークスペースのルートにはファイルとして書き込めません。ファイルのパスを指定してください。";
	}
	// Any `.git` segment, not just the root one: a nested repository would change what the
	// harness's own commits record.
	if (segments.includes(GIT_DIR)) {
		return ".git/ はバージョン管理が使うため、書き込めません。コミットは git のコマンド（runCommand）で行ってください。";
	}
	if (role === "worker") {
		if (segments[0] === FEATURE_LIST_FILE) {
			return `${FEATURE_LIST_FILE} には書き込めません。機能の合格は、検証に成功したときに markFeaturePassing だけが記録します。`;
		}
		if (segments[0] === VERIFICATION_TEST_DIR) {
			return "tests/ の検証テストには書き込めません。検証テストは変更せず、テストが通るように実装を直してください。";
		}
	}
	return undefined;
}

/** Keeps the last `limit` characters without starting on half of a surrogate pair. */
function tailOf(text: string, limit: number): { readonly text: string; readonly cut: boolean } {
	if (text.length <= limit) return { text, cut: false };
	let start = text.length - limit;
	const first = text.charCodeAt(start);
	if (first >= 0xdc00 && first <= 0xdfff) start += 1;
	return { text: text.slice(start), cut: true };
}

/** Keeps the first `limit` characters without ending on half of a surrogate pair. */
function headOf(text: string, limit: number): { readonly text: string; readonly cut: boolean } {
	if (text.length <= limit) return { text, cut: false };
	let end = limit;
	const last = text.charCodeAt(end - 1);
	if (last >= 0xd800 && last <= 0xdbff) end -= 1;
	return { text: text.slice(0, end), cut: true };
}

function assertValidOptions(options: CreateHarnessToolsOptions): number {
	if (options.role !== "initializer" && options.role !== "worker") {
		throw new RangeError("role は initializer か worker にしてください。");
	}
	if (options.role === "worker" && options.verification === undefined) {
		throw new RangeError("worker には verification（markFeaturePassing の検証の材料）が必要です。");
	}
	if (options.role === "initializer" && options.verification !== undefined) {
		throw new RangeError(
			"initializer には markFeaturePassing がないため verification は渡せません。",
		);
	}
	if (
		options.verification !== undefined &&
		!isPositiveFinite(options.verification.verifyTimeoutMs)
	) {
		throw new RangeError("verifyTimeoutMs は正の有限な数にしてください。");
	}
	const commandTimeoutMs = options.commandTimeoutMs ?? HARNESS_DEFAULT_COMMAND_TIMEOUT_MS;
	if (
		typeof commandTimeoutMs !== "number" ||
		!Number.isFinite(commandTimeoutMs) ||
		commandTimeoutMs <= 0
	) {
		throw new RangeError("commandTimeoutMs は正の有限な数にしてください。");
	}
	return commandTimeoutMs;
}

const pathField = (what: string) =>
	z
		.string()
		.min(1)
		.max(MAX_PATH_CHARS)
		.describe(`${what}。作業ディレクトリ（/work）からの相対パス。例: src/app.mjs`);

const readInputSchema = z.object({ path: pathField("読むファイルのパス") });

const listInputSchema = z.object({
	directory: z
		.string()
		.min(1)
		.max(MAX_PATH_CHARS)
		.optional()
		.describe(
			"一覧にするディレクトリ。作業ディレクトリからの相対パス。省略すると作業ディレクトリ全体の直下",
		),
});

const writeInputSchema = z.object({
	path: pathField("書き込むファイルのパス（親ディレクトリは無ければ作られる）"),
	content: z
		.string()
		.max(HARNESS_WRITE_MAX_CHARS)
		.describe(
			`ファイルの内容（UTF-8 のテキスト、${HARNESS_WRITE_MAX_CHARS} 文字まで）。既存の内容は置き換わる`,
		),
});

const commandInputSchema = z.object({
	argv: z
		.array(z.string().min(1).max(MAX_ARG_CHARS))
		.min(1)
		.max(MAX_ARGV_ITEMS)
		.refine((argv) => argv.every((item) => !item.includes("\0")), {
			error: "引数に NUL 文字は使えません。",
		})
		.describe(
			'プログラム名とその引数を 1 つずつに分けた配列。シェルを通さないので、パイプやリダイレクト、; や && は使えない。例: ["node", "--test", "src/app.test.mjs"]',
		),
});

function readFileTool(session: WorkspaceSession): AnyAciTool {
	return defineAciTool({
		name: "readFile",
		description: [
			"作業ディレクトリ（コンテナ内）のテキストファイルの内容を読む。長いファイルは先頭だけを返し、切ったことを truncated で示す。",
			"使うとき: 実装やテスト、機能リスト、進捗の記録を確かめるとき。",
			"使わないとき: ディレクトリの中身を知りたいとき（listFiles を使う）。バイナリファイルを読むとき。",
			'例: path="feature_list.json"',
		].join("\n"),
		inputSchema: readInputSchema,
		risk: "read-only",
		execute: async ({ path }, { abortSignal }) => {
			const segments = resolveOrRefuse(path);
			if (segments.length === 0) {
				throw new ToolExecutionError(
					"ワークスペースのルートはファイルではありません。ファイルのパスを指定してください。",
				);
			}
			abortSignal.throwIfAborted();
			const bytes = await session.readFile(absolutePath(segments));
			if (bytes.includes(0)) {
				throw new ToolExecutionError(
					"このファイルはテキストではないため読めません。テキストのファイルを指定してください。",
				);
			}
			const { text, cut } = headOf(new TextDecoder().decode(bytes), HARNESS_READ_MAX_CHARS);
			return { path: relativePath(segments), content: text, truncated: cut };
		},
	});
}

function listFilesTool(session: WorkspaceSession, commandTimeoutMs: number): AnyAciTool {
	return defineAciTool({
		name: "listFiles",
		description: [
			"作業ディレクトリ（コンテナ内）のディレクトリ直下にあるファイルとディレクトリの名前を返す。ディレクトリの名前は末尾が / になる。",
			"使うとき: どんなファイルがあるかを確かめるとき、書き込む前に置き場所を探すとき。",
			"使わないとき: ファイルの内容を読むとき（readFile を使う）。",
			'例: directory="src"',
		].join("\n"),
		inputSchema: listInputSchema,
		risk: "read-only",
		execute: async ({ directory }, { abortSignal }) => {
			const segments = resolveOrRefuse(directory ?? ".");
			abortSignal.throwIfAborted();
			// An absolute path never starts with a dash, so it cannot be read as an option.
			const run = await session.exec(["ls", "-1Ap", absolutePath(segments)], {
				cwd: WORKSPACE_ROOT,
				timeoutMs: commandTimeoutMs,
			});
			if (run.exitCode !== 0 || run.timedOut) {
				throw new ToolExecutionError(
					"ディレクトリの一覧を取れませんでした。ディレクトリがあるか確かめて、パスを見直してください。",
				);
			}
			const names = run.stdout.split("\n").filter((line) => line !== "");
			return {
				directory: relativePath(segments),
				entries: names.slice(0, HARNESS_LIST_MAX_ENTRIES),
				truncated: names.length > HARNESS_LIST_MAX_ENTRIES,
			};
		},
	});
}

function writeFileTool(role: HarnessRole, session: WorkspaceSession): AnyAciTool {
	const limits =
		role === "worker"
			? "feature_list.json、tests/ 以下の検証テスト、.git/ には書き込めない（書こうとすると理由つきで拒否される）。"
			: ".git/ には書き込めない（コミットは runCommand で git を使う）。";
	return defineAciTool({
		name: "writeFile",
		description: [
			`作業ディレクトリ（コンテナ内）にテキストファイルを書く。既にあれば内容を置き換え、親ディレクトリが無ければ作る。${limits}`,
			"使うとき: 実装やテスト、設定のファイルを作る・直すとき。",
			"使わないとき: コマンドを実行するとき（runCommand を使う）。ファイルを読むとき（readFile を使う）。",
			'例: path="src/app.mjs", content="export const answer = 42;\\n"',
		].join("\n"),
		inputSchema: writeInputSchema,
		risk: "write",
		execute: async ({ path, content }, { abortSignal }) => {
			const segments = resolveOrRefuse(path);
			const refusal = writeRefusal(role, segments);
			if (refusal !== undefined) throw new ToolExecutionError(refusal);
			const bytes = new TextEncoder().encode(content);
			const target = absolutePath(segments);
			abortSignal.throwIfAborted();
			try {
				await session.writeFile(target, bytes);
			} catch (error) {
				// The container cannot place a file in a directory that does not exist yet. Make it once
				// and retry once; if it cannot be made, the first error is the one that matters.
				if (segments.length < 2) throw error;
				abortSignal.throwIfAborted();
				const made = await session.exec(["mkdir", "-p", absolutePath(segments.slice(0, -1))], {
					cwd: WORKSPACE_ROOT,
					timeoutMs: HARNESS_DEFAULT_COMMAND_TIMEOUT_MS,
				});
				if (made.exitCode !== 0 || made.timedOut) throw error;
				abortSignal.throwIfAborted();
				await session.writeFile(target, bytes);
			}
			return { path: relativePath(segments), bytes: bytes.length };
		},
	});
}

function runCommandTool(session: WorkspaceSession, commandTimeoutMs: number): AnyAciTool {
	return defineAciTool({
		name: "runCommand",
		description: [
			"作業ディレクトリ（コンテナ内）でコマンドを 1 つ実行し、終了コードと標準出力・標準エラーの末尾を返す。コンテナの外では何も実行されない。",
			"使うとき: コードを動かして確かめるとき、git でコミットするとき。",
			"使わないとき: ファイルを書くとき（writeFile を使う）。シェルの構文（パイプ、リダイレクト、&&）が必要なとき（コマンドを分けて呼ぶ）。",
			'例: argv=["git", "commit", "-m", "Add the parser"]',
		].join("\n"),
		inputSchema: commandInputSchema,
		risk: "write",
		execute: async ({ argv }, { abortSignal }) => {
			abortSignal.throwIfAborted();
			const run = await session.exec(argv, { cwd: WORKSPACE_ROOT, timeoutMs: commandTimeoutMs });
			const stdout = tailOf(run.stdout, HARNESS_COMMAND_OUTPUT_TAIL_CHARS);
			const stderr = tailOf(run.stderr, HARNESS_COMMAND_OUTPUT_TAIL_CHARS);
			return {
				exitCode: run.exitCode,
				timedOut: run.timedOut,
				stdout: stdout.text,
				stderr: stderr.text,
				outputTruncated: stdout.cut || stderr.cut,
			};
		},
	});
}

const markInputSchema = z.strictObject({
	featureId: z
		.string()
		.min(1)
		.max(40)
		.describe("合格を記録する機能の ID（feature_list.json の id）。この 1 つだけを渡す"),
});

/** One line of at most `limit` characters; blanks collapse and a surrogate pair is never cut. */
function oneLine(text: string, limit: number): string {
	return headOf(text.replace(/\s+/gu, " ").trim(), limit).text.trimEnd();
}

function markFeaturePassingTool(
	session: WorkspaceSession,
	verification: HarnessVerification,
): AnyAciTool {
	const { featureList, scripts, progressLog, verifyTimeoutMs, sessionEnd } = verification;
	// One feature per session. `claimed` is taken before the first await, so two calls made in the
	// same step cannot both verify; it is released unless the feature passed.
	let claimed = false;

	async function git(args: readonly string[], abortSignal: AbortSignal): Promise<boolean> {
		abortSignal.throwIfAborted();
		const run = await session.exec(["git", ...args], {
			cwd: WORKSPACE_ROOT,
			timeoutMs: HARNESS_DEFAULT_COMMAND_TIMEOUT_MS,
		});
		return run.exitCode === 0 && !run.timedOut;
	}

	async function writeText(path: string, text: string): Promise<void> {
		await session.writeFile(path, new TextEncoder().encode(text));
	}

	/**
	 * Puts the host's tests, feature list and progress log into the workspace and commits everything
	 * but the home directory of the commands.
	 */
	async function commit(feature: Feature, abortSignal: AbortSignal): Promise<boolean> {
		try {
			// The Worker may have changed the test of any feature, and its own code ran since the one
			// that was verified was restored. A command can also have removed the directory.
			await session.exec(["mkdir", "-p", `${WORKSPACE_ROOT}/${VERIFICATION_TEST_DIR}`], {
				cwd: WORKSPACE_ROOT,
				timeoutMs: HARNESS_DEFAULT_COMMAND_TIMEOUT_MS,
			});
			for (const { featureId, tampered } of await scripts.restoreAll(session)) {
				if (tampered) progressLog.recordTampering({ kind: "verification-test", featureId });
			}
			// `restoreContent` is the canonical list as file text; the empty copy is only a way to ask.
			await writeText(WORKSPACE_FEATURE_LIST, featureList.compareWithCopy("").restoreContent);
			await writeText(WORKSPACE_PROGRESS_LOG, progressLog.render());
			if (!(await git(["add", "-A"], abortSignal))) return false;
			// Not an exclusion in the `add`: git fails that when the directory is also ignored.
			if (!(await git(["reset", "-q", "--", HOME_DIR], abortSignal))) return false;
			const subject = oneLine(
				`Complete ${feature.id}: ${feature.description}`,
				COMMIT_SUBJECT_MAX_CHARS,
			);
			return await git([...GIT_IDENTITY, "commit", "-m", subject], abortSignal);
		} catch (error) {
			if (abortSignal.aborted) throw error;
			return false;
		}
	}

	return defineAciTool({
		name: "markFeaturePassing",
		description: [
			"1 つの機能の検証テストをハーネスが実行し、成功したときだけその機能を合格として記録してコミットする。合格を宣言する手段はこのツールだけで、テストの結果は変えられない。",
			"使うとき: 選んだ機能の実装が終わり、その検証テストに通るはずのとき。1 回のセッションで合格にできる機能は 1 つだけで、成功するとセッションは終わる。",
			"使わないとき: 実装の途中でテストを試すとき（runCommand で node --test を使う）。すでに合格の機能、feature_list.json にない機能、2 つ目の機能に使うとき。",
			'例: featureId="parse-input"',
		].join("\n"),
		inputSchema: markInputSchema,
		risk: "write",
		execute: async ({ featureId }, { abortSignal }) => {
			abortSignal.throwIfAborted();
			const feature = featureList.snapshot().features.find((item) => item.id === featureId);
			if (feature === undefined) {
				throw new ToolExecutionError(
					"その ID の機能は feature_list.json に存在しません。readFile で feature_list.json を読み、id を確かめてください。",
				);
			}
			if (feature.passes) {
				throw new ToolExecutionError(
					"その機能はすでに合格しています。passes が false の機能から 1 つ選んでください。",
				);
			}
			if (claimed || sessionEnd.ended) {
				throw new ToolExecutionError(
					"このセッションで合格にできる機能は 1 つだけです。別の機能の検証が進行中か、すでに合格を記録しました。",
				);
			}
			claimed = true;
			let passed = false;
			try {
				const result = await verifyFeature(session, feature, verifyTimeoutMs, scripts);
				// The tool may have timed out, or the run been stopped, while the verification ran.
				// The verdict then belongs to a call nobody is waiting for: record nothing.
				abortSignal.throwIfAborted();
				if (result.tampered) {
					progressLog.recordTampering({ kind: "verification-test", featureId: feature.id });
				}
				if (!result.passed) {
					return {
						marked: false,
						featureId: feature.id,
						outcome: result.outcome,
						summary: result.summary,
					};
				}
				passed = true;
				featureList.setPasses(feature.id, true);
				sessionEnd.end();
				progressLog.recordCompletion({ featureId: feature.id, summary: feature.description });
				const nextCandidates = featureList
					.snapshot()
					.features.filter((item) => !item.passes)
					.slice(0, NEXT_CANDIDATE_LIMIT);
				progressLog.recordNextCandidates(
					nextCandidates.map((item) => `${item.id}: ${item.description}`),
				);
				const committed = await commit(feature, abortSignal);
				if (!committed) {
					// The verification, not the commit, is what makes the feature pass: passes stays true.
					progressLog.recordNextCandidates([
						`The commit of ${feature.id} failed: commit the changes again with git`,
					]);
					await writeText(WORKSPACE_PROGRESS_LOG, progressLog.render()).catch(() => undefined);
				}
				return {
					marked: true,
					featureId: feature.id,
					committed,
					nextCandidates: nextCandidates.map((item) => item.id),
				};
			} finally {
				if (!passed) claimed = false;
			}
		},
	});
}

/**
 * The harness tools of one role: `readFile` and `listFiles` (`read-only`), `writeFile` and
 * `runCommand` (`write`, inside the workspace only; commands are argv, never a shell string), and,
 * for the Worker, `markFeaturePassing` (`write`; the only way `passes` becomes true).
 * `writeFile` refuses `.git` for both roles and, for the Worker, also `feature_list.json` and
 * `tests/`; the refusal is a tool result that says why.
 */
export function createHarnessTools(options: CreateHarnessToolsOptions): readonly AnyAciTool[] {
	const commandTimeoutMs = assertValidOptions(options);
	const { role, session, verification } = options;
	const tools = [
		readFileTool(session),
		listFilesTool(session, commandTimeoutMs),
		writeFileTool(role, session),
		runCommandTool(session, commandTimeoutMs),
	];
	if (verification !== undefined) tools.push(markFeaturePassingTool(session, verification));
	return tools;
}
