import { DEFAULT_SANDBOX } from "../../config/defaults";
import { PlatformError } from "../../errors";
import { type Clock, systemClock } from "../../ports/clock";
import type {
	ExecResult,
	WorkspaceExecOptions,
	WorkspaceSandboxProvider,
	WorkspaceSession,
} from "../../ports/workspace-sandbox";
import { assertSandboxFileName } from "../file-name";
import type { DockerContainerSpec, DockerExecEngine } from "./engine";
import { SANDBOX_LABEL, SANDBOX_USER } from "./provider";
import { extractSingleFileFromTar, type TarOwner } from "./tar";

/** Where the workspace volume is mounted. Files can be written, read and exported only below it. */
export const WORKSPACE_ROOT = "/work";
/**
 * `HOME` of every command: inside the volume, because the root file system is read-only. The dot
 * keeps it apart from a `home` directory of the project itself.
 */
export const WORKSPACE_HOME = `${WORKSPACE_ROOT}/.home`;

// A read-only root accepts files only in a volume (the same finding as the one-shot sandbox), so
// `/work` is an anonymous volume and the only other writable place is a small tmpfs without the
// execute bit.
const TMP_OPTIONS = "rw,noexec,nosuid,size=64m";
const LOG_CONFIG = { Type: "json-file", Config: { "max-size": "16m", "max-file": "1" } } as const;
const REMOVE_ATTEMPTS = 2;
// Files the caller writes belong to the user the commands run as: a program must be able to update
// a data file that was written for it.
const [USER_ID, GROUP_ID] = SANDBOX_USER.split(":").map(Number) as [number, number];
const FILE_OWNER: TarOwner = { uid: USER_ID, gid: GROUP_ID };

// Docker has no call to stop one exec, and abandoning the HTTP request leaves the command
// running. So the limit is enforced inside the container: `timeout` signals the whole process
// group at the limit and kills it KILL_GRACE_SECONDS later. The host also stops waiting after
// HARD_GRACE_MS more; at that point nothing short of removing the container is certain to work.
const KILL_GRACE_SECONDS = 2;
const HARD_GRACE_MS = 10_000;
// `timeout` exits with 124 after the signal and with 137 after the kill.
const TIMEOUT_EXIT_CODES: ReadonlySet<number> = new Set([124, 137]);
const HARD_TIMEOUT_EXIT_CODE = 137;
const EXIT_POLL_INTERVAL_MS = 50;
const SETUP_TIMEOUT_MS = 30_000;

const MAX_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ARGV_ITEMS = 1024;
const MAX_ARG_CHARS = 128 * 1024;
const MAX_ENV_ITEMS = 256;
const MAX_PATH_CHARS = 4096;
const MAX_EXEC_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_WRITE_BYTES = 32 * 1024 * 1024;
const MAX_READ_BYTES = 16 * 1024 * 1024;
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
// A tar holds the file plus a header, the padding of the last block and the end marker.
const TAR_OVERHEAD_BYTES = 4096;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const CLOSED = "ワークスペースは終了しています。";
const EXPIRED = "ワークスペースの有効期限が切れました。";
const CLEAN_HINT = "`mise run sandbox:clean` で削除してください。";

export interface DockerWorkspaceLimits {
	readonly memoryBytes: number;
	readonly cpus: number;
	readonly pidsLimit: number;
}

export interface DockerWorkspaceProviderParams {
	readonly engine: DockerExecEngine;
	/** The harness image. There is no default: the caller names the image it checked for. */
	readonly image: string;
	readonly limits?: Partial<DockerWorkspaceLimits>;
	/** Time source for the session lifetime and the command limits. */
	readonly clock?: Clock;
	/** Told about a container that could not be removed. Receives text with no secrets in it. */
	readonly onWarning?: (message: string) => void;
}

function unavailable(message: string): PlatformError {
	return new PlatformError("provider-unavailable", message);
}

function invalid(message: string): PlatformError {
	return new PlatformError("invalid-request", message);
}

function assertTimeout(value: number, what: string): void {
	if (!Number.isInteger(value) || value < 1 || value > MAX_TIMEOUT_MS) {
		throw invalid(`${what}の制限時間が不正です（1 ミリ秒以上、7 日以内の整数にしてください）。`);
	}
}

function buildSpec(image: string, limits: DockerWorkspaceLimits): DockerContainerSpec {
	return {
		Image: image,
		// Stays alive with nothing to do; every real command arrives through exec.
		Cmd: ["sleep", "infinity"],
		User: SANDBOX_USER,
		WorkingDir: WORKSPACE_ROOT,
		Env: [`HOME=${WORKSPACE_HOME}`, "GIT_CONFIG_NOSYSTEM=1"],
		NetworkDisabled: true,
		Labels: { [SANDBOX_LABEL]: "1" },
		HostConfig: {
			NetworkMode: "none",
			ReadonlyRootfs: true,
			Memory: limits.memoryBytes,
			MemorySwap: limits.memoryBytes,
			NanoCpus: Math.round(limits.cpus * 1_000_000_000),
			PidsLimit: limits.pidsLimit,
			LogConfig: LOG_CONFIG,
			CapDrop: ["ALL"],
			SecurityOpt: ["no-new-privileges"],
			Tmpfs: { "/tmp": TMP_OPTIONS },
			Mounts: [{ Type: "volume", Target: WORKSPACE_ROOT }],
		},
	};
}

/** Splits a path below the workspace root into its directory and file name; anything else is refused. */
function workspaceFile(path: string): { directory: string; name: string } {
	const refusal = invalid("ワークスペースのパスは /work の下の絶対パスで指定してください。");
	if (typeof path !== "string" || path.length > MAX_PATH_CHARS || path.includes("\0"))
		throw refusal;
	if (!path.startsWith(`${WORKSPACE_ROOT}/`)) throw refusal;
	const segments = path.slice(1).split("/");
	if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
		throw refusal;
	}
	const name = segments[segments.length - 1] as string;
	return { directory: `/${segments.slice(0, -1).join("/")}`, name };
}

function assertExecInput(argv: readonly string[], options: WorkspaceExecOptions): void {
	if (!Array.isArray(argv) || argv.length === 0 || argv.length > MAX_ARGV_ITEMS) {
		throw invalid("コマンドは 1 個以上の引数の配列で指定してください。");
	}
	for (const item of argv) {
		if (typeof item !== "string" || item.length > MAX_ARG_CHARS || item.includes("\0")) {
			throw invalid("コマンドの引数が不正です。");
		}
	}
	if (argv[0] === "") throw invalid("コマンドの名前が空です。");
	if (
		typeof options.cwd !== "string" ||
		!options.cwd.startsWith("/") ||
		options.cwd.length > MAX_PATH_CHARS ||
		options.cwd.includes("\0")
	) {
		throw invalid("コマンドの作業ディレクトリは絶対パスで指定してください。");
	}
	assertTimeout(options.timeoutMs, "コマンド");
}

function envList(env: Readonly<Record<string, string>> | undefined): string[] | undefined {
	if (env === undefined) return undefined;
	const entries = Object.entries(env);
	if (entries.length > MAX_ENV_ITEMS) throw invalid("環境変数が多すぎます。");
	return entries.map(([name, value]) => {
		if (!ENV_NAME.test(name) || typeof value !== "string" || value.includes("\0")) {
			throw invalid("環境変数の名前か値が不正です。");
		}
		return `${name}=${value}`;
	});
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(signal.reason);
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal.reason);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

/**
 * Provides a long-lived container per workspace: the harness's working directory lives in a
 * volume that outlives each command. The container has no network, a read-only root, no
 * capabilities, a non-root user and memory, CPU and process limits, and is always removed by
 * `close`, by the caller's abort signal, or when the lifetime ends.
 */
export function createDockerWorkspaceProvider(
	params: DockerWorkspaceProviderParams,
): WorkspaceSandboxProvider {
	const { engine, image, onWarning } = params;
	if (typeof image !== "string" || image.trim() === "") {
		throw invalid("ワークスペースのイメージ名が指定されていません。");
	}
	const clock = params.clock ?? systemClock;
	const limits: DockerWorkspaceLimits = {
		memoryBytes: params.limits?.memoryBytes ?? DEFAULT_SANDBOX.memoryBytes,
		cpus: params.limits?.cpus ?? DEFAULT_SANDBOX.cpus,
		pidsLimit: params.limits?.pidsLimit ?? DEFAULT_SANDBOX.pidsLimit,
	};

	return {
		async create({ timeoutMs, signal }): Promise<WorkspaceSession> {
			assertTimeout(timeoutMs, "ワークスペース");
			signal?.throwIfAborted();

			const id = await engine.createContainer(buildSpec(image, limits));
			// Ends every call in progress when the workspace is closed.
			const closing = new AbortController();
			const lifetime = clock.timeoutSignal(timeoutMs);
			let expired = false;
			let closePromise: Promise<void> | undefined;

			async function removeContainer(): Promise<void> {
				for (let attempt = 0; attempt < REMOVE_ATTEMPTS; attempt += 1) {
					try {
						await engine.remove(id);
						return;
					} catch {
						// Try again, then give up and report it.
					}
				}
				onWarning?.(`Docker のコンテナ ${id} を削除できませんでした。${CLEAN_HINT}`);
			}

			function close(): Promise<void> {
				if (closePromise === undefined) {
					closing.abort();
					signal?.removeEventListener("abort", onCallerAbort);
					lifetime.removeEventListener("abort", onExpiry);
					closePromise = removeContainer();
				}
				return closePromise;
			}

			function onCallerAbort(): void {
				void close();
			}

			function onExpiry(): void {
				expired = true;
				void close();
			}

			function closedError(): PlatformError {
				return unavailable(expired ? EXPIRED : CLOSED);
			}

			function assertUsable(): void {
				if (closing.signal.aborted) throw closedError();
			}

			// A call that fails because the workspace was closed under it says so, not "aborted".
			async function whileOpen<T>(work: () => Promise<T>): Promise<T> {
				try {
					return await work();
				} catch (error) {
					if (closing.signal.aborted) throw closedError();
					throw error;
				}
			}

			async function runToEnd(
				argv: readonly string[],
				cwd: string,
				timeoutMs: number,
				env: readonly string[] | undefined,
			): Promise<ExecResult> {
				const started = clock.now();
				const wrapped = [
					"timeout",
					`--kill-after=${KILL_GRACE_SECONDS}s`,
					`${(timeoutMs / 1000).toFixed(3)}s`,
					...argv,
				];
				const execId = await engine.execCreate(id, {
					Cmd: wrapped,
					WorkingDir: cwd,
					User: SANDBOX_USER,
					...(env === undefined ? {} : { Env: env }),
				});
				const hardDeadline = clock.timeoutSignal(
					timeoutMs + KILL_GRACE_SECONDS * 1000 + HARD_GRACE_MS,
				);
				const stop = AbortSignal.any([hardDeadline, closing.signal]);
				try {
					const output = await engine.execStart(execId, {
						signal: stop,
						maxBytes: MAX_EXEC_OUTPUT_BYTES,
					});
					// A stream cut at the output limit ends before the command does; wait for its exit.
					let exitCode: number | undefined;
					while (exitCode === undefined) {
						const state = await engine.execInspect(execId);
						if (!state.running && state.exitCode !== undefined) exitCode = state.exitCode;
						else await pause(EXIT_POLL_INTERVAL_MS, stop);
					}
					const note = output.warnings.length > 0 ? `\n[注意] ${output.warnings.join(" ")}\n` : "";
					// 124 and 137 are also ordinary exit codes, so the clock decides whether the limit hit.
					const timedOut = TIMEOUT_EXIT_CODES.has(exitCode) && clock.now() - started >= timeoutMs;
					return { exitCode, stdout: output.stdout, stderr: output.stderr + note, timedOut };
				} catch (error) {
					if (closing.signal.aborted) throw closedError();
					if (!hardDeadline.aborted) throw error;
					// The limit inside the container did not stop the command. Nothing else can, so the
					// workspace goes with it.
					await close();
					return {
						exitCode: HARD_TIMEOUT_EXIT_CODE,
						stdout: "",
						stderr: "コマンドを止められなかったため、ワークスペースを破棄しました。\n",
						timedOut: true,
					};
				}
			}

			async function fetchSingleFile(path: string, limit: number): Promise<Uint8Array> {
				assertUsable();
				const { name } = workspaceFile(path);
				return whileOpen(async () => {
					const archive = await engine.getArchive(id, path, {
						signal: closing.signal,
						maxBytes: limit + TAR_OVERHEAD_BYTES,
					});
					return extractSingleFileFromTar(archive, name, { maxBytes: limit });
				});
			}

			const session: WorkspaceSession = {
				async exec(argv, options) {
					assertUsable();
					assertExecInput(argv, options);
					const env = envList(options.env);
					return whileOpen(() => runToEnd(argv, options.cwd, options.timeoutMs, env));
				},

				async writeFile(path, bytes) {
					assertUsable();
					const { directory, name } = workspaceFile(path);
					assertSandboxFileName(name);
					if (bytes.length > MAX_WRITE_BYTES) throw invalid("ファイルが大きすぎます。");
					await whileOpen(() => engine.putFile(id, directory, name, bytes, FILE_OWNER));
				},

				readFile: (path) => fetchSingleFile(path, MAX_READ_BYTES),

				exportFile: (path) => fetchSingleFile(path, MAX_EXPORT_BYTES),

				close,
			};

			// Listening starts as soon as the container exists, so an abort during setup removes it too.
			signal?.addEventListener("abort", onCallerAbort, { once: true });
			lifetime.addEventListener("abort", onExpiry, { once: true });
			try {
				// An abort or expiry during `createContainer` fired before the listeners were attached.
				signal?.throwIfAborted();
				if (lifetime.aborted) onExpiry();
				assertUsable();
				await engine.start(id);
				// `HOME` must exist for git to find its config; the image cannot hold it because the volume
				// is mounted over `/work`.
				const home = await session.exec(["mkdir", "-p", WORKSPACE_HOME], {
					cwd: WORKSPACE_ROOT,
					timeoutMs: SETUP_TIMEOUT_MS,
				});
				if (home.exitCode !== 0) throw unavailable("ワークスペースを準備できませんでした。");
			} catch (error) {
				await close();
				// The caller's own abort is reported as that, not as a closed workspace.
				if (signal?.aborted) throw signal.reason;
				throw error;
			}
			if (signal?.aborted) {
				await close();
				throw signal.reason;
			}
			return session;
		},
	};
}
