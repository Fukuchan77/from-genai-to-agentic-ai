// `harness:run`: has agents build what a requirements file describes inside a Docker container, one
// feature per session, and writes the resulting git repository to one bundle in the export
// directory. Ctrl-C stops the run and removes the container.
//
//   node --env-file-if-exists=.env.local scripts/harness/run.ts \
//     --requirements <file> --export <absolute dir> [--max-sessions <n>]
//
// It needs a running Docker and the harness image (`mise run harness:build`).
//
// Node strips the types and starts this file directly (no `tsx`). The package sources import each
// other without file extensions, which Node does not resolve, so a resolve hook that tries `.ts`
// and `/index.ts` is registered first and the sources are imported afterwards. They are imported by
// file where an `index.ts` also loads a source that bare Node cannot.
import { readFile, stat } from "node:fs/promises";
import { registerHooks } from "node:module";
import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import type { PlatformConfig } from "../../packages/ai-core/src/config/index.ts";
import type {
	ExportRefusal,
	HarnessEvent,
	HarnessReport,
	runHarness,
} from "../../packages/ai-core/src/harness/index.ts";
import type { GatewayDeps } from "../../packages/ai-core/src/models/index.ts";
import type { startTracing } from "../../packages/ai-core/src/observability/index.ts";
import type { Clock } from "../../packages/ai-core/src/ports/clock.ts";
import type { WorkspaceSandboxProvider } from "../../packages/ai-core/src/ports/workspace-sandbox.ts";
import type {
	DockerEnvironment,
	probeDockerEnvironment,
} from "../../packages/ai-core/src/sandbox/docker/probe.ts";

export interface HarnessRunIo {
	readonly argv: readonly string[];
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly stdout: (line: string) => void;
	readonly stderr: (line: string) => void;
}

/** Where Ctrl-C arrives: `process` in a real run. */
export interface InterruptSource {
	once(event: "SIGINT", listener: () => void): unknown;
	removeListener(event: "SIGINT", listener: () => void): unknown;
}

export interface WorkspaceProviderRequest {
	/** What the probe found; it says where the engine is. */
	readonly environment: DockerEnvironment;
	readonly image: string;
	readonly clock: Clock;
	readonly onWarning: (message: string) => void;
}

/** What a test replaces: the model providers, Docker, the harness run, Ctrl-C and the tracing. */
export interface HarnessRunDeps {
	readonly providers?: GatewayDeps["providers"];
	readonly fetcher?: GatewayDeps["fetcher"];
	readonly probeDocker?: typeof probeDockerEnvironment;
	readonly createProvider?: (request: WorkspaceProviderRequest) => WorkspaceSandboxProvider;
	readonly runHarness?: typeof runHarness;
	readonly interrupts?: InterruptSource;
	readonly startTracing?: typeof startTracing;
}

const USAGE =
	"使い方: --requirements <ファイル> --export <ディレクトリの絶対パス> [--max-sessions <1 以上の整数>]";

const ARGUMENT_REASONS = {
	requirements: "--requirements に要件を書いたファイルを指定してください。",
	export: "--export には既にあるディレクトリを絶対パスで指定してください。",
	maxSessions: "--max-sessions は 1 以上の整数にしてください。",
} as const;

// Fixed sentences: the parser's own messages repeat what was typed.
const PARSE_REASONS: Readonly<Record<string, string>> = {
	ERR_PARSE_ARGS_UNKNOWN_OPTION: "使えないオプションがあります。",
	ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL: "オプション以外の引数は指定できません。",
	ERR_PARSE_ARGS_INVALID_OPTION_VALUE:
		"オプションの値が指定されていないか、指定の形が正しくありません。",
};

const EXPORT_REASONS: Readonly<Record<ExportRefusal, string>> = {
	relative: "エクスポート先は絶対パスで指定してください。",
	"invalid-directory": "エクスポート先のパスが正しくありません（`.` と `..` は使えません）。",
	"not-found": "エクスポート先のディレクトリがありません。",
	"not-directory": "エクスポート先がディレクトリではありません。",
	symlink: "エクスポート先のパスにシンボリックリンクがあります。実体のパスを指定してください。",
	"inside-repository": "エクスポート先には、このリポジトリの外を指定してください。",
	"invalid-name": "書き出すファイルの名前が正しくありません。",
	exists: "書き出すファイルと同じ名前のファイルがあります。",
	"write-failed": "エクスポート先に書き込めません。",
};

const STATUS_TEXT: Readonly<Record<HarnessReport["status"], string>> = {
	"all-passed": "すべての機能が合格しました",
	"max-sessions": "最大セッション数に達しました",
	aborted: "中断しました",
	"sandbox-unavailable": "実行環境が使えません",
	"initializer-failed": "Initializer が成果物を作れませんでした",
};

// Reaching the session limit is a normal end with an export; 130 is the shell's code for Ctrl-C.
const EXIT_CODES: Readonly<Record<HarnessReport["status"], number>> = {
	"all-passed": 0,
	"max-sessions": 0,
	aborted: 130,
	"sandbox-unavailable": 1,
	"initializer-failed": 1,
};

const RECORDING_REASON =
	"録画（AI_RECORD）が有効なため実行できません。モデルの応答がこのリポジトリの中に書き込まれます。AI_RECORD を外してから、もう一度実行してください。";

const CLEAN_HINT = "残ったコンテナは `mise run sandbox:clean` で削除してください。";

// The probe does not find every engine's socket by itself (Rancher Desktop's, for one).
const DOCKER_HOST_HINT =
	"Docker が動いていても接続できない場合は、DOCKER_HOST に unix:// で始まるソケットの場所を指定してください。";

/** A mistake of the caller, reported with these sentences and exit code 1. */
class InputError extends Error {
	readonly lines: readonly string[];

	constructor(lines: readonly string[]) {
		super(lines.join("\n"));
		this.name = "InputError";
		this.lines = lines;
	}
}

/**
 * Text that came from a model or the container can hold escape sequences and direction overrides,
 * which a terminal would act on. Line breaks go too, so one value stays on its line.
 */
function printable(text: string): string {
	return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, " ");
}

/** A server URL in an error message can carry a user name and password. */
function withoutUrlCredentials(text: string): string {
	return text.replace(/\/\/[^/\s]*@/gu, "//***@");
}

function readArguments(argv: readonly string[]): Record<string, string | undefined> {
	try {
		const { values } = parseArgs({
			args: [...argv],
			options: {
				requirements: { type: "string" },
				export: { type: "string" },
				"max-sessions": { type: "string" },
			},
		});
		const { "max-sessions": maxSessions, ...rest } = values;
		return { ...rest, ...(maxSessions === undefined ? {} : { maxSessions }) };
	} catch (error) {
		const code = (error as { code?: string }).code ?? "";
		const reason = PARSE_REASONS[code];
		if (reason === undefined) throw error;
		throw new InputError([reason, USAGE]);
	}
}

/** The text of the file, refused before a container exists; no message quotes it. */
async function readRequirements(file: string, maxChars: number): Promise<string> {
	const wrongLength = () =>
		new InputError([`要件は 1 文字以上 ${maxChars} 文字以内にしてください。`]);
	const unreadable = (error: unknown) => {
		const code = (error as { code?: string }).code ?? "UNKNOWN";
		return new InputError([`--requirements のファイルを読めません（${code}）。`]);
	};
	const info = await stat(file).catch((error: unknown) => {
		throw unreadable(error);
	});
	// A pipe or a device could be read without end.
	if (!info.isFile()) throw new InputError(["--requirements にはファイルを指定してください。"]);
	// No character takes more than three bytes of UTF-8, and a byte order mark takes three.
	if (info.size > maxChars * 3 + 3) throw wrongLength();
	const bytes = await readFile(file).catch((error: unknown) => {
		throw unreadable(error);
	});
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		throw new InputError(["--requirements のファイルが UTF-8 のテキストではありません。"]);
	}
	if (text.trim() === "" || text.length > maxChars) throw wrongLength();
	return text;
}

const list = (items: readonly string[]) => (items.length === 0 ? "なし" : items.join(", "));

function printEvent(io: HarnessRunIo, event: HarnessEvent): void {
	const out = (line: string) => io.stdout(printable(line));
	switch (event.type) {
		case "initialized":
			out(`機能リストを作りました（${event.features} 機能）。`);
			return;
		case "session-started":
			out(`セッション ${event.session} を開始します（未合格 ${event.remaining} 件）。`);
			return;
		case "session-finished": {
			const stopped = event.stopReason === undefined ? "" : `（停止理由 ${event.stopReason}）`;
			out(
				`セッション ${event.session} が終了しました${stopped}。合格にした機能: ${event.completed ?? "なし"}`,
			);
			if (event.regressed.length > 0) out(`退行した機能: ${list(event.regressed)}`);
			return;
		}
		case "final-regression":
			out(`終了前の検証で退行した機能を未合格に戻しました: ${list(event.regressed)}`);
			return;
		case "commit-failed":
			io.stderr("最後のコミットに失敗しました。");
			return;
		case "exported":
			out(`書き出しました: ${event.path}`);
			return;
		case "close-failed":
			io.stderr(`コンテナを削除できなかった可能性があります。${CLEAN_HINT}`);
	}
}

function reportLines(report: HarnessReport): string[] {
	const { status, autoDenied, unrecorded, reason, guidance, problems } = report;
	const denied = autoDenied.count === 0 ? "" : `（${list(autoDenied.toolNames)}）`;
	return [
		"",
		`結果: ${STATUS_TEXT[status]}（${status}）`,
		...(reason === undefined ? [] : [reason]),
		...(guidance === undefined ? [] : [guidance]),
		`セッション数: ${report.sessions}`,
		`合格した機能: ${report.passed}、未合格の機能: ${report.remaining}`,
		`書き出し先: ${report.exportedTo ?? "なし"}`,
		`承認が必要で自動拒否した呼び出し: ${autoDenied.count} 件${denied}`,
		...(unrecorded === undefined
			? []
			: [`ホストの記録どおりに書き出せなかったファイル: ${list(unrecorded)}`]),
		...(problems ?? []).map((problem) => {
			const issues =
				problem.kind === "schema"
					? `（${problem.issues.map(({ path, code }) => `${path || "(全体)"}: ${code}`).join(", ")}）`
					: "";
			return `${problem.file}: ${problem.kind}${issues}`;
		}),
	].map(printable);
}

async function run(
	io: HarnessRunIo,
	deps: HarnessRunDeps,
	config: PlatformConfig,
): Promise<number> {
	const harness = await import("../../packages/ai-core/src/harness/index.ts");

	const parsed = harness.harnessRunArgsSchema.safeParse(readArguments(io.argv));
	if (!parsed.success) {
		const fields = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));
		throw new InputError([
			...[...fields].map((field) => ARGUMENT_REASONS[field as keyof typeof ARGUMENT_REASONS]),
			USAGE,
		]);
	}
	const args = parsed.data;
	// The harness checks the directory fully; this only reports the plain mistake without Docker.
	if (!isAbsolute(args.export)) throw new InputError([ARGUMENT_REASONS.export, USAGE]);
	// Recorded answers go into this repository; the export directory is all a run may write to.
	if (config.recording) throw new InputError([RECORDING_REASON]);
	const requirements = await readRequirements(
		args.requirements,
		harness.HARNESS_REQUIREMENTS_MAX_CHARS,
	);

	const { selectWorkspaceSandbox } = await import(
		"../../packages/ai-core/src/sandbox/select-workspace.ts"
	);
	const probeDocker =
		deps.probeDocker ??
		(await import("../../packages/ai-core/src/sandbox/docker/probe.ts")).probeDockerEnvironment;
	const { image } = config.harness;
	const environment = await probeDocker({ env: { DOCKER_HOST: config.docker.host }, image });
	const selection = selectWorkspaceSandbox(environment);
	if (selection.kind === "disabled") {
		io.stderr(selection.reason);
		io.stderr(selection.guidance);
		if (!environment.reachable) io.stderr(DOCKER_HOST_HINT);
		return 1;
	}

	const { createModelGateway } = await import("../../packages/ai-core/src/models/index.ts");
	const { systemClock } = await import("../../packages/ai-core/src/ports/clock.ts");
	const gateway = createModelGateway({
		config,
		clock: systemClock,
		...(deps.providers ? { providers: deps.providers } : {}),
		...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
	});
	const { model, entry } = await gateway.resolve({ purpose: "chat", require: ["tools"] });
	const createProvider =
		deps.createProvider ??
		(await import("../../packages/ai-core/src/sandbox/docker/local.ts"))
			.createLocalDockerWorkspaceProvider;
	const provider = createProvider({
		environment,
		image,
		clock: systemClock,
		onWarning: (message) => io.stderr(printable(message)),
	});

	const controller = new AbortController();
	const interrupts: InterruptSource = deps.interrupts ?? process;
	// Once: with no listener left, a second Ctrl-C ends the process as Node does by default, which
	// is the way out of a cleanup that hangs.
	const interrupt = () => {
		io.stderr("中断しています。コンテナを破棄してから終了します。");
		io.stderr(`もう一度 Ctrl-C を押すと、後片付けを待たずに終了します。${CLEAN_HINT}`);
		controller.abort();
	};
	interrupts.once("SIGINT", interrupt);
	try {
		const report = await (deps.runHarness ?? harness.runHarness)({
			requirements,
			exportDir: args.export,
			selection,
			provider,
			models: { initializer: model, worker: model },
			entry,
			limits: {
				session: config.agent,
				maxSessions: args.maxSessions ?? config.harness.maxSessions,
				verifyTimeoutMs: config.harness.verifyTimeoutMs,
			},
			clock: systemClock,
			signal: controller.signal,
			onEvent: (event) => printEvent(io, event),
		});
		for (const line of reportLines(report)) io.stdout(line);
		// An export without the host's record cannot be trusted, however the run ended.
		return report.unrecorded === undefined ? EXIT_CODES[report.status] : 1;
	} finally {
		interrupts.removeListener("SIGINT", interrupt);
	}
}

/** Runs the command and returns its exit code. Nothing is thrown: every failure is printed. */
export async function main(io: HarnessRunIo, deps: HarnessRunDeps = {}): Promise<number> {
	try {
		const { loadPlatformConfig } = await import("../../packages/ai-core/src/config/index.ts");
		const observability = await import("../../packages/ai-core/src/observability/index.ts");
		const config = loadPlatformConfig(io.env);
		const tracing = (deps.startTracing ?? observability.startTracing)(config.tracing);
		try {
			return await run(io, deps, config);
		} finally {
			await tracing.shutdown();
		}
	} catch (error) {
		for (const line of await describe(error)) {
			io.stderr(printable(withoutUrlCredentials(line)));
		}
		return 1;
	}
}

/** A setup mistake is reported with its own sentence; anything else only by its name (no secrets). */
async function describe(error: unknown): Promise<readonly string[]> {
	if (error instanceof InputError) return error.lines;
	const { PlatformError } = await import("../../packages/ai-core/src/errors.ts");
	if (!(error instanceof PlatformError)) {
		const name = error instanceof Error ? error.name : typeof error;
		return [`harness:run に失敗しました。予期しないエラーが起きました（${name}）。`];
	}
	// The export refusals are written for code, in English; their reason has a sentence here.
	const refusal = error.message.startsWith("Export refused:")
		? EXPORT_REASONS[error.details.reason as ExportRefusal]
		: undefined;
	return [`harness:run に失敗しました。${refusal ?? error.message}`];
}

function resolveExtensionlessImports(): void {
	registerHooks({
		resolve(specifier, context, nextResolve) {
			try {
				return nextResolve(specifier, context);
			} catch (error) {
				const code = (error as { code?: string }).code;
				if (code !== "ERR_MODULE_NOT_FOUND" && code !== "ERR_UNSUPPORTED_DIR_IMPORT") throw error;
				if (!specifier.startsWith(".")) throw error;
				for (const suffix of [".ts", "/index.ts"]) {
					try {
						return nextResolve(`${specifier}${suffix}`, context);
					} catch {
						// Try the next candidate; the original error is rethrown below.
					}
				}
				throw error;
			}
		},
	});
}

if (import.meta.main) {
	resolveExtensionlessImports();
	process.exitCode = await main({
		argv: process.argv.slice(2),
		env: process.env,
		stdout: (line) => console.log(line),
		stderr: (line) => console.error(line),
	});
}
