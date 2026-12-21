import { z } from "zod";
import { type AnyAciTool, defineAciTool, ToolExecutionError } from "../aci";
import type { WorkspaceSession } from "../ports/workspace-sandbox";

// The tools the harness's own agents (Initializer and Worker) use. Everything they do happens in
// the workspace session: files go through its port and commands through its argv `exec`, so the
// host is never touched. None of them declares `externalContent`: the files and output here were
// made by the harness's own agent inside the container, and treating them as untrusted external
// text would taint every run and put an approval in front of every write.

const WORKSPACE_ROOT = "/work";
const FEATURE_LIST_FILE = "feature_list.json";
const VERIFICATION_TEST_DIR = "tests";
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

const MAX_PATH_CHARS = 1_000;
const MAX_ARGV_ITEMS = 64;
const MAX_ARG_CHARS = 4_000;

export type HarnessRole = "initializer" | "worker";

export interface CreateHarnessToolsOptions {
	readonly role: HarnessRole;
	/** The run's workspace; every tool acts on this and nothing else. */
	readonly session: WorkspaceSession;
	/** Limit for one `runCommand`. Defaults to `HARNESS_DEFAULT_COMMAND_TIMEOUT_MS`. */
	readonly commandTimeoutMs?: number | undefined;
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

/**
 * The harness tools of one role: `readFile` and `listFiles` (`read-only`), `writeFile` and
 * `runCommand` (`write`, inside the workspace only; commands are argv, never a shell string).
 * `writeFile` refuses `.git` for both roles and, for the Worker, also `feature_list.json` and
 * `tests/`; the refusal is a tool result that says why.
 */
export function createHarnessTools(options: CreateHarnessToolsOptions): readonly AnyAciTool[] {
	const commandTimeoutMs = assertValidOptions(options);
	const { role, session } = options;
	return [
		readFileTool(session),
		listFilesTool(session, commandTimeoutMs),
		writeFileTool(role, session),
		runCommandTool(session, commandTimeoutMs),
	];
}
