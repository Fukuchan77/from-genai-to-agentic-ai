import { PlatformError } from "../errors";
import type {
	ExecResult,
	WorkspaceExecOptions,
	WorkspaceSandboxProvider,
	WorkspaceSession,
} from "../ports/workspace-sandbox";

// A workspace that runs nothing. Files live in a Map, `git` is answered from that Map, and the
// verification command is answered from the script, so the harness's control flow can be tested in
// `mock` mode without Docker. Its imports are limited to the port types and the error class on
// purpose: nothing here can start a program or touch the host.

/** The workspace root, the same path the container workspace mounts its volume at. */
export const FAKE_WORKSPACE_ROOT = "/work";

const FEATURE_ID = /^[a-z0-9-]{1,40}$/u;
// The one verification form the harness runs: `node --test tests/<id>.test.mjs`.
const VERIFY_FILE = /^tests\/([a-z0-9-]{1,40})\.test\.mjs$/u;
const DEFAULT_TIMEOUT_EXIT_CODE = 124;
const NOT_A_REPOSITORY = "fatal: not a git repository (or any of the parent directories): .git\n";
const MAX_ECHO_CHARS = 80;

/** One scripted run of `node --test tests/<id>.test.mjs`. */
export type FakeVerifyOutcome =
	| { readonly kind: "pass"; readonly stdout?: string; readonly stderr?: string }
	| {
			readonly kind: "fail" | "timeout";
			readonly stdout?: string;
			readonly stderr?: string;
			/** Non-zero. Defaults to 1 for a failure and 124 for a timeout. */
			readonly exitCode?: number;
	  };

export interface FakeVerifyCall {
	readonly featureId: string;
	/** How many times this feature was verified before in this session, from 0. */
	readonly run: number;
	/** A copy of a workspace file (path relative to the root), or undefined when it does not exist. */
	file(path: string): Uint8Array | undefined;
}

/**
 * Per feature: one outcome for every run, or a sequence walked one run at a time whose last entry
 * repeats. A function decides from the call instead; returning undefined means "not scripted".
 */
export type FakeVerifyScript =
	| Readonly<Record<string, FakeVerifyOutcome | readonly FakeVerifyOutcome[]>>
	| ((call: FakeVerifyCall) => FakeVerifyOutcome | undefined);

export interface FakeCommit {
	/** 40 hex characters, deterministic for the session's commit sequence. */
	readonly hash: string;
	readonly message: string;
	/** Paths added or changed by this commit, sorted. */
	readonly changed: readonly string[];
}

export interface FakeCommandCall {
	readonly argv: readonly string[];
	/** Absolute, normalized working directory. */
	readonly cwd: string;
	readonly timeoutMs: number;
	readonly env: Readonly<Record<string, string>> | undefined;
	readFile(path: string): Uint8Array | undefined;
	/** Changes a file the way the command would (not recorded as a port write). */
	writeFile(path: string, bytes: Uint8Array): void;
}

export interface FakeCommandResult {
	readonly exitCode: number;
	readonly stdout?: string;
	readonly stderr?: string;
	/** A timed-out result needs a non-zero exit code. */
	readonly timedOut?: boolean;
}

export interface FakeWorkspaceScript {
	readonly verify?: FakeVerifyScript;
	/** What `git bundle create` writes. Defaults to a bundle header naming the last commit. */
	readonly bundle?:
		| Uint8Array
		| ((repo: { readonly commits: readonly FakeCommit[] }) => Uint8Array);
	/** Answers any other command (not `git`, not the verification form); undefined means 127. */
	readonly commands?: (call: FakeCommandCall) => FakeCommandResult | undefined;
}

export type FakeWorkspaceEvent =
	| {
			readonly kind: "exec";
			readonly argv: readonly string[];
			readonly cwd: string;
			readonly timeoutMs: number;
			readonly env: Readonly<Record<string, string>> | undefined;
			readonly result: ExecResult;
	  }
	/** `bytes` returns a fresh copy on every read. */
	| { readonly kind: "write"; readonly path: string; readonly bytes: Uint8Array }
	| { readonly kind: "export"; readonly path: string };

/** What a test sees of one session. Every value is a snapshot; changing it changes nothing. */
export interface FakeWorkspaceRecord {
	/** Copies of the files by path relative to the root (kept after close, for inspection). */
	readonly files: ReadonlyMap<string, Uint8Array>;
	/** Every exec, port write and export, in order. Frozen. */
	readonly history: readonly FakeWorkspaceEvent[];
	readonly commits: readonly FakeCommit[];
	/** True after `close` or after the create signal aborted. */
	readonly closed: boolean;
	/** How many times `close` was called (an abort is not a call). */
	readonly closeCalls: number;
}

export interface FakeWorkspaceProvider extends WorkspaceSandboxProvider {
	readonly kind: "fake";
	/** Every session created so far, in creation order. */
	readonly sessions: readonly FakeWorkspaceRecord[];
}

type VerifyEntry = readonly FakeVerifyOutcome[];

interface CompiledScript {
	readonly verify: ReadonlyMap<string, VerifyEntry> | FakeVerifyScript | undefined;
	readonly bundle: FakeWorkspaceScript["bundle"];
	readonly commands: FakeWorkspaceScript["commands"];
}

function invalid(message: string): PlatformError {
	return new PlatformError("invalid-request", message);
}

function scriptError(): PlatformError {
	return invalid("疑似ワークスペースの台本が不正です。");
}

function pathError(): PlatformError {
	return invalid(
		`ワークスペースのパスが不正です（作業ディレクトリからの相対パスか ${FAKE_WORKSPACE_ROOT} の下の絶対パスにしてください）。`,
	);
}

function isPositiveFinite(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isNonZeroInteger(value: unknown): boolean {
	return typeof value === "number" && Number.isInteger(value) && value !== 0;
}

function assertOutcome(outcome: unknown): asserts outcome is FakeVerifyOutcome {
	if (typeof outcome !== "object" || outcome === null) throw scriptError();
	const value = outcome as Record<string, unknown>;
	const textOk = ["stdout", "stderr"].every(
		(key) => value[key] === undefined || typeof value[key] === "string",
	);
	const codeOk =
		value.kind === "pass"
			? value.exitCode === undefined
			: (value.kind === "fail" || value.kind === "timeout") &&
				(value.exitCode === undefined || isNonZeroInteger(value.exitCode));
	if (!textOk || !codeOk) throw scriptError();
}

function compileScript(script: FakeWorkspaceScript): CompiledScript {
	const { verify, bundle, commands } = script;
	let compiled: CompiledScript["verify"] = verify;
	if (verify !== undefined && typeof verify !== "function") {
		const table = new Map<string, VerifyEntry>();
		for (const [id, entry] of Object.entries(verify)) {
			if (!FEATURE_ID.test(id)) throw scriptError();
			const outcomes: VerifyEntry = Array.isArray(entry) ? [...entry] : [entry];
			if (outcomes.length === 0) throw scriptError();
			for (const outcome of outcomes) assertOutcome(outcome);
			table.set(id, outcomes);
		}
		compiled = table;
	}
	if (bundle !== undefined && typeof bundle !== "function" && !(bundle instanceof Uint8Array)) {
		throw scriptError();
	}
	return {
		verify: compiled,
		bundle: bundle instanceof Uint8Array ? bundle.slice() : bundle,
		commands,
	};
}

/**
 * Resolves `raw` to a path relative to the root ("" is the root itself), or undefined when it
 * leaves the workspace. Any `..` is refused, even one that would stay inside: the harness never
 * needs it, and refusing it keeps the rule simple to state.
 */
function resolveInside(raw: unknown, base: string): string | undefined {
	if (typeof raw !== "string" || raw === "" || raw.includes("\0")) return undefined;
	let rest = raw;
	const segments = base === "" ? [] : base.split("/");
	if (raw.startsWith("/")) {
		if (raw !== FAKE_WORKSPACE_ROOT && !raw.startsWith(`${FAKE_WORKSPACE_ROOT}/`)) return undefined;
		rest = raw.slice(FAKE_WORKSPACE_ROOT.length);
		segments.length = 0;
	}
	for (const segment of rest.split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") return undefined;
		segments.push(segment);
	}
	return segments.join("/");
}

function resolveFile(raw: unknown, base: string): string | undefined {
	const resolved = resolveInside(raw, base);
	if (resolved === undefined || resolved === "" || (raw as string).endsWith("/")) return undefined;
	return resolved;
}

function absolute(relative: string): string {
	return relative === "" ? FAKE_WORKSPACE_ROOT : `${FAKE_WORKSPACE_ROOT}/${relative}`;
}

function echo(value: string): string {
	return value.length > MAX_ECHO_CHARS ? `${value.slice(0, MAX_ECHO_CHARS)}...` : value;
}

function result(exitCode: number, stdout = "", stderr = "", timedOut = false): ExecResult {
	return Object.freeze({ exitCode, stdout, stderr, timedOut });
}

function notScripted(argv: readonly string[]): ExecResult {
	return result(127, "", `fake workspace: '${echo(argv.join(" "))}' is not scripted\n`);
}

function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
	if (a === b) return true;
	if (a === undefined || b === undefined || a.length !== b.length) return false;
	for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
	return true;
}

// FNV-1a over the commit's content with five seeds: 40 hex characters, deterministic, and distinct
// per commit because the sequence number is part of the input.
function pseudoHash(input: string): string {
	let out = "";
	for (const seed of [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]) {
		let hash = seed >>> 0;
		for (let index = 0; index < input.length; index += 1) {
			hash ^= input.charCodeAt(index);
			hash = Math.imul(hash, 0x01000193) >>> 0;
		}
		out += hash.toString(16).padStart(8, "0");
	}
	return out;
}

function closedError(): PlatformError {
	return new PlatformError("provider-unavailable", "ワークスペースは終了しています。");
}

/**
 * Creates the fake. Each session keeps its own files, git state and verification counters. The
 * script is checked here, so a typo in a test's table fails at once rather than as a 127 later.
 */
export function createFakeWorkspaceSandbox(script: FakeWorkspaceScript): FakeWorkspaceProvider {
	const compiled = compileScript(script);
	const records: FakeWorkspaceRecord[] = [];
	return {
		kind: "fake",
		get sessions() {
			return records.slice();
		},
		async create({ timeoutMs, signal }) {
			signal?.throwIfAborted();
			if (!isPositiveFinite(timeoutMs)) throw invalid("ワークスペースの作成の上限時間が不正です。");
			const { session, record } = openSession(compiled, signal);
			records.push(record);
			return session;
		},
	};
}

function openSession(
	script: CompiledScript,
	signal: AbortSignal | undefined,
): { session: WorkspaceSession; record: FakeWorkspaceRecord } {
	// Stored arrays are private copies that are replaced, never changed in place, so the git index and
	// commits can share them without copying.
	const files = new Map<string, Uint8Array>();
	const dirs = new Set<string>([""]);
	const events: FakeWorkspaceEvent[] = [];
	let frozenHistory: readonly FakeWorkspaceEvent[] | undefined;
	const verifyRuns = new Map<string, number>();
	let closed = false;
	let closeCalls = 0;

	const git = {
		initialized: false,
		branch: "main",
		index: new Map<string, Uint8Array>(),
		head: new Map<string, Uint8Array>(),
		commits: [] as FakeCommit[],
	};

	const onAbort = () => {
		closed = true;
	};
	signal?.addEventListener("abort", onAbort, { once: true });

	function record(event: FakeWorkspaceEvent): void {
		events.push(Object.freeze(event));
		frozenHistory = undefined;
	}

	function assertOpen(): void {
		if (closed) throw closedError();
	}

	/** Stores a copy; false when a directory is in the way or the path runs through a file. */
	function store(path: string, bytes: Uint8Array): boolean {
		if (dirs.has(path)) return false;
		const parts = path.split("/");
		for (let end = 1; end < parts.length; end += 1) {
			if (files.has(parts.slice(0, end).join("/"))) return false;
		}
		for (let end = 1; end < parts.length; end += 1) dirs.add(parts.slice(0, end).join("/"));
		files.set(path, bytes.slice());
		return true;
	}

	function copyOf(path: string): Uint8Array {
		const bytes = files.get(path);
		if (bytes === undefined) {
			throw new PlatformError("source-unavailable", "ワークスペースにそのファイルはありません。", {
				reason: "not-found",
			});
		}
		return bytes.slice();
	}

	function peek(raw: string, base: string): Uint8Array | undefined {
		const path = resolveFile(raw, base);
		if (path === undefined) throw pathError();
		return files.get(path)?.slice();
	}

	function filesUnder(prefix: string): string[] {
		const out: string[] = [];
		for (const path of files.keys()) {
			if (path === ".git" || path.startsWith(".git/")) continue;
			if (prefix === "" || path === prefix || path.startsWith(`${prefix}/`)) out.push(path);
		}
		return out;
	}

	function verify(argv: readonly string[], cwd: string): ExecResult {
		const target = argv[2] ?? "";
		const featureId = VERIFY_FILE.exec(target)?.[1] ?? "";
		const testFile = resolveFile(target, cwd);
		if (testFile === undefined || !files.has(testFile)) {
			return result(1, "", `Could not find '${target}'\n`);
		}
		const run = verifyRuns.get(featureId) ?? 0;
		let outcome: FakeVerifyOutcome | undefined;
		const table = script.verify;
		if (table instanceof Map) {
			const entry = table.get(featureId);
			outcome = entry?.[Math.min(run, entry.length - 1)];
		} else if (typeof table === "function") {
			outcome = table({ featureId, run, file: (path) => peek(path, "") });
			if (outcome !== undefined) assertOutcome(outcome);
		}
		if (outcome === undefined) return notScripted(argv);
		verifyRuns.set(featureId, run + 1);
		const stdout = outcome.stdout ?? "";
		const stderr = outcome.stderr ?? "";
		if (outcome.kind === "pass") return result(0, stdout, stderr);
		if (outcome.kind === "fail") return result(outcome.exitCode ?? 1, stdout, stderr);
		return result(outcome.exitCode ?? DEFAULT_TIMEOUT_EXIT_CODE, stdout, stderr, true);
	}

	function gitInit(args: readonly string[]): ExecResult {
		let branch: string | undefined;
		for (let index = 0; index < args.length; index += 1) {
			const arg = args[index] ?? "";
			if (arg === "-q" || arg === "--quiet") continue;
			if ((arg === "-b" || arg === "--initial-branch") && args[index + 1]) {
				branch = args[index + 1];
				index += 1;
			} else if (arg.startsWith("--initial-branch=") && arg.length > 17) {
				branch = arg.slice(17);
			} else {
				return result(129, "", `error: unknown option '${echo(arg)}' for git init\n`);
			}
		}
		const where = `${FAKE_WORKSPACE_ROOT}/.git/`;
		if (git.initialized) return result(0, `Reinitialized existing Git repository in ${where}\n`);
		git.initialized = true;
		git.branch = branch ?? git.branch;
		store(".git/HEAD", new TextEncoder().encode(`ref: refs/heads/${git.branch}\n`));
		return result(0, `Initialized empty Git repository in ${where}\n`);
	}

	function gitAdd(args: readonly string[], cwd: string): ExecResult {
		const staged = new Map<string, Uint8Array>();
		const specs: string[] = [];
		for (const arg of args) {
			if (arg === "-A" || arg === "--all") specs.push(FAKE_WORKSPACE_ROOT);
			else if (arg === "--") continue;
			else if (arg.startsWith("-"))
				return result(129, "", `error: unknown option '${echo(arg)}'\n`);
			else specs.push(arg);
		}
		if (specs.length === 0) return result(0, "", "Nothing specified, nothing added.\n");
		for (const spec of specs) {
			const prefix = resolveInside(spec, cwd);
			if (prefix === undefined) {
				return result(
					128,
					"",
					`fatal: '${echo(spec)}' is outside repository at '${FAKE_WORKSPACE_ROOT}'\n`,
				);
			}
			const matched = filesUnder(prefix);
			if (matched.length === 0) {
				return result(128, "", `fatal: pathspec '${echo(spec)}' did not match any files\n`);
			}
			for (const path of matched) staged.set(path, files.get(path) as Uint8Array);
		}
		// All or nothing, like git: one bad pathspec stages none of the others.
		for (const [path, bytes] of staged) git.index.set(path, bytes);
		return result(0);
	}

	/** Only `git reset -q -- <path>...`: the index entries go back to what the last commit holds. */
	function gitReset(paths: readonly string[]): ExecResult {
		const under = (path: string) =>
			paths.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
		for (const path of [...git.index.keys()]) if (under(path)) git.index.delete(path);
		for (const [path, bytes] of git.head) if (under(path)) git.index.set(path, bytes);
		return result(0);
	}

	function gitCommit(args: readonly string[]): ExecResult {
		const messages: string[] = [];
		for (let index = 0; index < args.length; index += 1) {
			const arg = args[index] ?? "";
			if (arg === "-q" || arg === "--quiet") continue;
			if (arg === "-m" || arg === "--message") {
				const value = args[index + 1];
				if (value === undefined) return result(129, "", "error: switch `m' requires a value\n");
				messages.push(value);
				index += 1;
			} else if (arg.startsWith("--message=")) {
				messages.push(arg.slice(10));
			} else if (arg.startsWith("-m")) {
				messages.push(arg.slice(2));
			} else {
				return result(129, "", `error: unknown option '${echo(arg)}' for git commit\n`);
			}
		}
		const changed: string[] = [];
		for (const [path, bytes] of git.index) {
			if (!sameBytes(git.head.get(path), bytes)) changed.push(path);
		}
		if (changed.length === 0) {
			return result(1, `On branch ${git.branch}\nnothing to commit, working tree clean\n`);
		}
		const message = messages.join("\n\n");
		if (message.trim() === "") {
			return result(1, "", "Aborting commit due to empty commit message.\n");
		}
		changed.sort();
		const hash = pseudoHash(`${git.commits.length}\0${message}\0${changed.join("\0")}`);
		const root = git.commits.length === 0 ? " (root-commit)" : "";
		git.commits.push(Object.freeze({ hash, message, changed: Object.freeze(changed) }));
		git.head = new Map(git.index);
		const subject = message.split("\n")[0] ?? "";
		const count = `${changed.length} file${changed.length === 1 ? "" : "s"} changed`;
		return result(0, `[${git.branch}${root} ${hash.slice(0, 7)}] ${subject}\n ${count}\n`);
	}

	function gitLog(args: readonly string[]): ExecResult {
		let oneline = false;
		let limit = Number.POSITIVE_INFINITY;
		for (let index = 0; index < args.length; index += 1) {
			const arg = args[index] ?? "";
			let count: string | undefined;
			if (arg === "--oneline") oneline = true;
			else if (arg === "-n") {
				count = args[index + 1] ?? "";
				index += 1;
			} else if (arg.startsWith("--max-count=")) count = arg.slice(12);
			else if (/^-[0-9]+$/u.test(arg)) count = arg.slice(1);
			else return result(129, "", `fatal: unrecognized argument: ${echo(arg)}\n`);
			if (count !== undefined) {
				if (!/^[0-9]{1,9}$/u.test(count)) {
					return result(128, "", `fatal: '${echo(count)}': not an integer\n`);
				}
				limit = Number(count);
			}
		}
		if (git.commits.length === 0) {
			return result(
				128,
				"",
				`fatal: your current branch '${git.branch}' does not have any commits yet\n`,
			);
		}
		const lines: string[] = [];
		for (let index = git.commits.length - 1; index >= 0 && lines.length < limit; index -= 1) {
			const commit = git.commits[index] as FakeCommit;
			if (oneline) {
				lines.push(`${commit.hash.slice(0, 7)} ${commit.message.split("\n")[0] ?? ""}\n`);
			} else {
				const body = commit.message
					.split("\n")
					.map((line) => `    ${line}\n`)
					.join("");
				lines.push(
					`commit ${commit.hash}\nAuthor: Fake Workspace <fake@example.invalid>\n\n${body}\n`,
				);
			}
		}
		return result(0, lines.join(""));
	}

	function gitBundle(args: readonly string[], cwd: string): ExecResult {
		const [action, file, ...revisions] = args;
		if (action !== "create") return notScripted(["git", "bundle", ...args]);
		if (file === undefined)
			return result(129, "", "usage: git bundle create <file> <git-rev-list args>\n");
		if (revisions.length === 0 || git.commits.length === 0) {
			return result(128, "", "fatal: Refusing to create empty bundle.\n");
		}
		const target = resolveFile(file, cwd);
		const bytes =
			typeof script.bundle === "function"
				? script.bundle({ commits: Object.freeze(git.commits.slice()) })
				: (script.bundle ?? defaultBundle());
		if (!(bytes instanceof Uint8Array)) throw scriptError();
		if (target === undefined || !store(target, bytes)) {
			return result(128, "", `fatal: cannot create '${echo(file)}'\n`);
		}
		return result(0);
	}

	function defaultBundle(): Uint8Array {
		const last = git.commits.at(-1) as FakeCommit;
		return new TextEncoder().encode(`# v2 git bundle\n${last.hash} refs/heads/${git.branch}\n\n`);
	}

	function runGit(argv: readonly string[], cwd: string): ExecResult {
		let index = 1;
		// `git -c key=value ...` sets configuration for one command (for example the identity).
		while (argv[index] === "-c") {
			if (!argv[index + 1]?.includes("=")) return result(129, "", "error: -c expects key=value\n");
			index += 2;
		}
		const subcommand = argv[index];
		const args = argv.slice(index + 1);
		const resetsPaths = subcommand === "reset" && args[0] === "-q" && args[1] === "--";
		if (!resetsPaths && !["init", "add", "commit", "log", "bundle"].includes(subcommand ?? "")) {
			return notScripted(argv);
		}
		if (subcommand === "init") return gitInit(args);
		if (!git.initialized) return result(128, "", NOT_A_REPOSITORY);
		if (subcommand === "add") return gitAdd(args, cwd);
		if (resetsPaths) return gitReset(args.slice(2));
		if (subcommand === "commit") return gitCommit(args);
		if (subcommand === "log") return gitLog(args);
		return gitBundle(args, cwd);
	}

	function runCommand(
		argv: readonly string[],
		cwd: string,
		options: WorkspaceExecOptions,
		env: Readonly<Record<string, string>> | undefined,
	): ExecResult {
		if (argv[0] === "git") return runGit(argv, cwd);
		if (
			argv[0] === "node" &&
			argv[1] === "--test" &&
			argv.length === 3 &&
			VERIFY_FILE.test(argv[2] ?? "")
		) {
			return verify(argv, cwd);
		}
		const answer = script.commands?.({
			argv,
			cwd: absolute(cwd),
			timeoutMs: options.timeoutMs,
			env,
			readFile: (path) => peek(path, cwd),
			writeFile: (path, bytes) => {
				const target = resolveFile(path, cwd);
				if (target === undefined || !(bytes instanceof Uint8Array) || !store(target, bytes)) {
					throw pathError();
				}
			},
		});
		if (answer === undefined) return notScripted(argv);
		const { exitCode, stdout = "", stderr = "", timedOut = false } = answer;
		if (
			!Number.isInteger(exitCode) ||
			typeof stdout !== "string" ||
			typeof stderr !== "string" ||
			typeof timedOut !== "boolean" ||
			(timedOut && exitCode === 0)
		) {
			throw scriptError();
		}
		return result(exitCode, stdout, stderr, timedOut);
	}

	const session: WorkspaceSession = {
		async exec(argv, options) {
			assertOpen();
			if (
				!Array.isArray(argv) ||
				argv.length === 0 ||
				!argv.every((arg) => typeof arg === "string" && !arg.includes("\0"))
			) {
				throw invalid("コマンドは空でない文字列の配列（argv）で指定してください。");
			}
			if (!isPositiveFinite(options.timeoutMs)) throw invalid("コマンドの上限時間が不正です。");
			const cwd = resolveInside(options.cwd, "");
			if (cwd === undefined || !dirs.has(cwd))
				throw invalid("コマンドの作業ディレクトリが不正です。");
			const frozenArgv = Object.freeze([...argv]);
			// `fromEntries` defines own properties, so a key such as `__proto__` stays data.
			const env =
				options.env === undefined
					? undefined
					: Object.freeze(Object.fromEntries(Object.entries(options.env)));
			const outcome = runCommand(frozenArgv, cwd, options, env);
			record({
				kind: "exec",
				argv: frozenArgv,
				cwd: options.cwd,
				timeoutMs: options.timeoutMs,
				env,
				result: outcome,
			});
			return outcome;
		},
		async writeFile(path, bytes) {
			assertOpen();
			const target = resolveFile(path, "");
			if (target === undefined || !(bytes instanceof Uint8Array)) throw pathError();
			if (!store(target, bytes)) {
				throw invalid("ワークスペースのファイルとディレクトリの名前がぶつかっています。");
			}
			const kept = files.get(target) as Uint8Array;
			record({
				kind: "write",
				path: target,
				get bytes() {
					return kept.slice();
				},
			});
		},
		async readFile(path) {
			assertOpen();
			const target = resolveFile(path, "");
			if (target === undefined) throw pathError();
			return copyOf(target);
		},
		async exportFile(path) {
			assertOpen();
			const target = resolveFile(path, "");
			if (target === undefined) throw pathError();
			const bytes = copyOf(target);
			record({ kind: "export", path: target });
			return bytes;
		},
		async close() {
			closeCalls += 1;
			closed = true;
			signal?.removeEventListener("abort", onAbort);
		},
	};

	const view: FakeWorkspaceRecord = {
		get files() {
			return new Map([...files].map(([path, bytes]) => [path, bytes.slice()]));
		},
		get history() {
			frozenHistory ??= Object.freeze(events.slice());
			return frozenHistory;
		},
		get commits() {
			return Object.freeze(git.commits.slice());
		},
		get closed() {
			return closed;
		},
		get closeCalls() {
			return closeCalls;
		},
	};
	return { session, record: view };
}
