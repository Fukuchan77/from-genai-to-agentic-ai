// `eval:capability`: runs the capability tasks, writes the report and records the run in the
// versioned history, which says when the set is saturated and which tasks may graduate.
//
//   node --env-file-if-exists=.env.local packages/eval-suite/src/cli/capability.ts \
//     [--trials <n>] [--task <id>]
//
// `local` / `live` run the tasks with the configured model. `mock` replays each task's script, which
// checks the plumbing only, so such a run is not recorded. Neither is a run that says less than a
// full one: one task picked with `--task`, fewer trials than `EVAL_TRIALS`, a used-up token budget,
// an interrupted run, one in which the model server failed every trial, or one in which it turned a
// trial away with 401 or 403 (the last two end with exit code 1).
//
// The other evaluation commands take their argument, file and process handling from this file.
// Node strips the types and starts these files directly (no `tsx`). The package sources import each
// other without file extensions, which Node does not resolve, so a resolve hook that tries `.ts`
// and `/index.ts` is registered first and the sources are imported afterwards: only `node:` modules
// and types are imported statically here.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { PlatformConfig } from "@platform/ai-core/config";
import type { ParsedHistory, Trial, TrialResult } from "@platform/ai-core/evals";
import type { GatewayDeps, LanguageModelV4 } from "@platform/ai-core/models";
import type { startTracing } from "@platform/ai-core/observability";
import type { Clock } from "@platform/ai-core/ports";
import type { SuiteModel, SuiteTask, SuiteTaskDefinition } from "../tasks/index.ts";

export interface CliIo {
	readonly argv: readonly string[];
	readonly env: Readonly<Record<string, string | undefined>>;
	/** The directory relative paths of the arguments are read from. */
	readonly cwd: string;
	readonly stdout: (line: string) => void;
	readonly stderr: (line: string) => void;
}

/** Where the Ctrl-C of the terminal arrives: the process itself, or a test's stand-in. */
export interface InterruptSource {
	once(event: "SIGINT", listener: () => void): unknown;
	removeListener(event: "SIGINT", listener: () => void): unknown;
}

/** What a test replaces: the package directory, the tasks, the model providers and the process. */
export interface CliDeps {
	/** The directory that holds `tasks/`, `baselines/`, `tests/`, `reports/` and `candidates/`. */
	readonly root?: string;
	readonly definitions?: readonly SuiteTaskDefinition[];
	readonly providers?: GatewayDeps["providers"];
	readonly fetcher?: GatewayDeps["fetcher"];
	readonly clock?: Clock;
	readonly startTracing?: typeof startTracing;
	readonly interrupts?: InterruptSource;
}

const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

export const MAX_SOURCE_BYTES = 4 * 1024 * 1024;

/** A mistake of the caller or of a file, reported with these sentences and exit code 1. */
export class CliError extends Error {
	readonly lines: readonly string[];

	constructor(lines: readonly string[]) {
		super(lines.join("\n"));
		this.name = "CliError";
		this.lines = lines;
	}
}

/**
 * Text from a model or a file can hold escape sequences and direction overrides, which a terminal
 * would act on. Line breaks and tabs stay, so a Markdown page keeps its shape.
 */
export function printable(text: string): string {
	return text.replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, " ");
}

/** For a value that has to stay on its line. */
export function oneLine(text: string): string {
	return printable(text).replace(/[\n\t]+/gu, " ");
}

/** A server URL in an error message can carry a user name and password. */
function withoutUrlCredentials(text: string): string {
	return text.replace(/\/\/[^/\s]*@/gu, "//***@");
}

/** The code or the name of an error: enough to look it up, without a message that may quote data. */
function errorCode(error: unknown): string {
	// Only the shapes Node (`ERR_…`) and the platform (`provider-unavailable`) use: another string
	// in `code` could be anything, a key included.
	const code = (error as { code?: unknown } | null | undefined)?.code;
	if (typeof code === "string" && /^(?:[A-Z][A-Z0-9_]{0,63}|[a-z]+(?:-[a-z]+){0,8})$/u.test(code)) {
		return code;
	}
	return error instanceof Error ? error.name : typeof error;
}

// Fixed sentences: the parser's own messages repeat what was typed.
const PARSE_REASONS: Readonly<Record<string, string>> = {
	ERR_PARSE_ARGS_UNKNOWN_OPTION: "使えないオプションがあります。",
	ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL: "オプション以外の引数は指定できません。",
	ERR_PARSE_ARGS_INVALID_OPTION_VALUE:
		"オプションの値が指定されていないか、指定の形が正しくありません。",
};

interface ArgumentSchema<T> {
	safeParse(value: unknown):
		| { readonly success: true; readonly data: T }
		| {
				readonly success: false;
				readonly error: { readonly issues: readonly { readonly path: readonly PropertyKey[] }[] };
		  };
}

/** Reads the options named in `reasons` and checks them with the command's schema. */
export function readArguments<T>(
	argv: readonly string[],
	schema: ArgumentSchema<T>,
	reasons: Readonly<Record<string, string>>,
	usage: string,
): T {
	const options = Object.fromEntries(
		Object.keys(reasons).map((name) => [name, { type: "string" as const }]),
	);
	let values: Record<string, unknown>;
	try {
		values = { ...parseArgs({ args: [...argv], options }).values };
	} catch (error) {
		const reason = PARSE_REASONS[errorCode(error)];
		if (reason === undefined) throw error;
		throw new CliError([reason, usage]);
	}
	const parsed = schema.safeParse(values);
	if (parsed.success) return parsed.data;
	const fields = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));
	throw new CliError([...[...fields].map((field) => reasons[field] ?? field), usage]);
}

/** A path named in the arguments. */
export function inputPath(io: CliIo, file: string): string {
	const cwd = path.resolve(io.cwd);
	// `pnpm --filter … exec` runs in the package and leaves the caller's directory in `INIT_CWD`.
	const base = cwd === PACKAGE_ROOT && io.env.INIT_CWD ? io.env.INIT_CWD : cwd;
	return path.resolve(base, file);
}

/** The text of a file, or `undefined` when there is none. Its size is checked before it is read. */
export async function readTextIfPresent(
	file: string,
	maxBytes: number,
): Promise<string | undefined> {
	try {
		const info = await stat(file);
		if (!info.isFile()) throw new CliError([`通常のファイルではありません: ${file}`]);
		if (info.size > maxBytes) throw new CliError([`ファイルが大きすぎます: ${file}`]);
		return (await readFile(file, "utf8")).replace(/^\uFEFF/u, "");
	} catch (error) {
		if (error instanceof CliError) throw error;
		if (errorCode(error) === "ENOENT") return undefined;
		throw new CliError([`ファイルを読めません（${errorCode(error)}）: ${file}`]);
	}
}

export async function readText(file: string, maxBytes: number): Promise<string> {
	const text = await readTextIfPresent(file, maxBytes);
	if (text === undefined) throw new CliError([`ファイルを読めません（ENOENT）: ${file}`]);
	return text;
}

/** Indented as the formatter writes JSON, so a written file passes the gate's format check. */
export function asJson(value: unknown): string {
	return `${JSON.stringify(value, null, "\t")}\n`;
}

/** A start time as a file name: a colon is not allowed in one everywhere. */
export function fileStamp(time: string): string {
	return time.replace(/[:.]/gu, "-");
}

/** Replaces a versioned file in one step, so an interrupted write cannot leave half of it. */
export async function replaceFile(file: string, text: string): Promise<void> {
	const temporary = `${file}.${randomUUID()}.tmp`;
	try {
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(temporary, text, { flag: "wx" });
		await rename(temporary, file);
	} finally {
		await rm(temporary, { force: true });
	}
}

export function historyFile(root: string): string {
	return path.join(root, "baselines", "capability-history.json");
}

export function manifestFile(root: string): string {
	return path.join(root, "tasks", "manifest.json");
}

/** An absent file is an empty history; an unusable one comes back empty with a warning. */
export async function loadHistory(root: string): Promise<ParsedHistory> {
	const { EMPTY_HISTORY, parseHistory } = await import("@platform/ai-core/evals");
	const text = await readTextIfPresent(historyFile(root), MAX_SOURCE_BYTES);
	return text === undefined ? { history: EMPTY_HISTORY } : parseHistory(text);
}

/** The tasks of this package with the categories the manifest holds now. */
export async function loadTasks(root: string, definitions: CliDeps["definitions"]) {
	const { parseManifest } = await import("@platform/ai-core/evals");
	const suite = await import("../tasks/index.ts");
	const manifest = parseManifest(await readText(manifestFile(root), MAX_SOURCE_BYTES));
	const all = definitions ?? suite.SUITE_TASK_DEFINITIONS;
	return { manifest, tasks: suite.resolveSuiteTasks(all, manifest) };
}

/** Runs `body` with a signal that the first Ctrl-C aborts. */
export async function interruptible<T>(
	io: CliIo,
	deps: CliDeps,
	body: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const controller = new AbortController();
	const interrupts: InterruptSource = deps.interrupts ?? process;
	// Once: with no listener left, a second Ctrl-C ends the process as Node does by default, which
	// is the way out of a run that hangs.
	const interrupt = () => {
		io.stderr("中断しています。実行中の処理の後片付けを待って終了します。");
		controller.abort();
	};
	interrupts.once("SIGINT", interrupt);
	try {
		return await body(controller.signal);
	} finally {
		interrupts.removeListener("SIGINT", interrupt);
	}
}

export const EXIT_INTERRUPTED = 130;

/**
 * Runs a command with the configuration loaded and tracing started, and returns its exit code.
 * Nothing is thrown: every failure is printed.
 */
export async function runCommand(
	command: string,
	io: CliIo,
	deps: CliDeps,
	body: (context: { readonly config: PlatformConfig; readonly root: string }) => Promise<number>,
): Promise<number> {
	try {
		const { loadPlatformConfig } = await import("@platform/ai-core/config");
		const observability = await import("@platform/ai-core/observability");
		const config = loadPlatformConfig(io.env);
		const tracing = (deps.startTracing ?? observability.startTracing)(config.tracing);
		try {
			return await body({ config, root: path.resolve(deps.root ?? PACKAGE_ROOT) });
		} finally {
			await tracing.shutdown();
		}
	} catch (error) {
		for (const line of await describe(command, error)) {
			io.stderr(oneLine(withoutUrlCredentials(line)));
		}
		return 1;
	}
}

/** A setup mistake is reported with its own sentence; anything else only by its code or name. */
async function describe(command: string, error: unknown): Promise<readonly string[]> {
	if (error instanceof CliError) return error.lines;
	const { PlatformError } = await import("@platform/ai-core/errors");
	const reason =
		error instanceof PlatformError
			? error.message
			: `予期しないエラーが起きました（${errorCode(error)}）。`;
	return [`${command} に失敗しました。${reason}`];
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

/**
 * The entry point of a command file. The exit code is set and the process left to drain: a trial
 * that was abandoned by an interrupt still has to remove its temporary directory.
 */
export async function runAsScript(main: (io: CliIo) => Promise<number>): Promise<void> {
	resolveExtensionlessImports();
	process.exitCode = await main({
		argv: process.argv.slice(2),
		env: process.env,
		cwd: process.cwd(),
		stdout: (line) => console.log(line),
		stderr: (line) => console.error(line),
	});
}

// ---- eval:capability ----

const USAGE = "使い方: [--trials <1〜100>] [--task <課題 ID>]";

const ARGUMENT_REASONS = {
	trials: "--trials には 1 から 100 までの整数を指定してください。",
	task: "--task には課題の ID を指定してください。",
};

const WITHHELD = "（認証情報の形を含むため省略しました）";

interface TrialNotRun {
	readonly taskId: string;
	readonly index: number;
	readonly code: string;
}

/**
 * A trial as it goes into the report file. Tool inputs and the outcome state can hold credentials
 * and the data the agent read, so neither is written; a reply that shows the shape of a credential
 * is withheld as a whole.
 */
async function reportTrials() {
	const { detectCredentialShapes } = await import("@platform/ai-core/helpdesk");
	const shareable = (text: string) => (detectCredentialShapes(text).length === 0 ? text : WITHHELD);
	return (taskId: string, index: number, result: TrialResult<unknown>): Trial<unknown> => ({
		taskId,
		index,
		transcript: {
			steps: result.transcript.steps.map(({ toolCalls, text }) => ({
				toolCalls: toolCalls.map(({ name, risk }) => ({ name, input: undefined, risk })),
				text: shareable(text),
			})),
		},
		outcome: { state: undefined, finalText: shareable(result.outcome.finalText) },
		durationMs: result.durationMs,
		usage: result.usage,
		stopReason: result.stopReason,
	});
}

/** The model is resolved once, before the first trial: a setup fault must not count as a failure. */
async function configuredModel(
	config: PlatformConfig,
	deps: CliDeps,
): Promise<SuiteModel | undefined> {
	if (config.mode === "mock") return undefined;
	const { createModelGateway } = await import("@platform/ai-core/models");
	const { systemClock } = await import("@platform/ai-core/ports");
	const gateway = createModelGateway({
		config,
		clock: deps.clock ?? systemClock,
		...(deps.providers ? { providers: deps.providers } : {}),
		...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
	});
	const { model, entry } = await gateway.resolve({
		purpose: "chat",
		require: ["tools", "structuredOutput"],
	});
	return { model, entry };
}

/** A failed model call that says something about the server or its set-up, not about the model. */
interface ServerFault {
	/** `HTTP <status>`, or the code of the error when no status says more. */
	readonly code: string;
	/** The server turned the caller away (401, 403). */
	readonly setup: boolean;
}

/** What the model calls of one trial came to. */
interface ServerHealth {
	/** The fault of the last call; unset when the server answered it. */
	fault: ServerFault | undefined;
	/** `HTTP <status>` of a request the server refused as wrong. */
	refused: string | undefined;
	/** Any call brought a part of an answer. */
	answered: boolean;
}

// The SDK's names for a reply, or a request built from one, that it cannot work with.
const MODEL_ERRORS: ReadonlySet<string> = new Set([
	"AI_InvalidArgumentError",
	"AI_InvalidPromptError",
	"AI_InvalidResponseDataError",
	"AI_UnsupportedFunctionalityError",
]);

/**
 * Unset for a failure that the model or the agent caused, such as a context that is too long: the
 * trial failed fairly. Connection errors, 408, 429 and 5xx are the server's.
 */
function serverFault(error: unknown): ServerFault | undefined {
	const status = (error as { statusCode?: unknown } | null | undefined)?.statusCode;
	if (typeof status === "number") {
		const setup = status === 401 || status === 403;
		const refused = status >= 400 && status < 500 && status !== 408 && status !== 429;
		return refused && !setup ? undefined : { code: `HTTP ${status}`, setup };
	}
	if (error instanceof Error && MODEL_ERRORS.has(error.name)) return undefined;
	return { code: errorCode(error), setup: false };
}

/**
 * Ollama answers 500, or breaks the reply off, for output of the model that it cannot read, such as
 * a tool call. Only free text tells that from a fault of the server, so it stays the server's.
 */
function outputNote({ code }: ServerFault): string {
	return code === "HTTP 500" || code === "stream-cut-short"
		? "サーバーが読めないツール呼び出しなど、モデルの出力が原因のこともあります。"
		: "";
}

/** Parts that come before the server has said anything of its own. */
const OPENING_PARTS: ReadonlySet<string> = new Set(["stream-start", "response-metadata", "raw"]);

type ModelStream = Awaited<ReturnType<LanguageModelV4["doStream"]>>["stream"];
type StreamPart = ModelStream extends ReadableStream<infer Part> ? Part : never;

/**
 * Whether a closing part says that the reply broke off. The Ollama provider drops a line it cannot
 * read, an `{"error": …}` line among them, and closes the stream all the same: what is left is a
 * finish with no reason from the server and no token counts at all. A finished answer without counts
 * says 0 there, and another provider names its reason.
 */
function cutShort(part: StreamPart): boolean {
	if (part.type !== "finish") return false;
	const { unified } = part.finishReason;
	if (unified === "error") return true;
	if (unified !== "other" && unified !== "tool-calls") return false;
	return part.usage.inputTokens.total === undefined && part.usage.outputTokens.total === undefined;
}

/** Passes a model stream on, reporting an error part, a reply cut short or a break to `failed`. */
function watchStream(
	stream: ModelStream,
	failed: (error: unknown) => void,
	answered: () => void,
): ModelStream {
	const reader = stream.getReader();
	// An error part says more than the closing part that follows it.
	let reported = false;
	return new ReadableStream<StreamPart>({
		async pull(controller) {
			try {
				const next = await reader.read();
				if (next.done) return controller.close();
				if (next.value.type === "error") {
					reported = true;
					failed(next.value.error);
				} else if (!reported && cutShort(next.value)) {
					failed({ code: "stream-cut-short" });
				} else if (!reported && !OPENING_PARTS.has(next.value.type)) answered();
				controller.enqueue(next.value);
			} catch (error) {
				failed(error);
				controller.error(error);
			}
		},
		cancel: (reason) => reader.cancel(reason),
	});
}

/**
 * The model, noting in `health` whether its last call failed at the server. The agents turn such a
 * failure into a run that ends as `error`, which the report cannot tell from a fault of the agent. A
 * call the run gave up on itself (its time limit, an interrupt) says nothing about the server.
 */
function watchServer(model: LanguageModelV4, health: ServerHealth): LanguageModelV4 {
	type Options = Parameters<LanguageModelV4["doStream"]>[0];
	const failedIn = (options: Options) => (error: unknown) => {
		if (options.abortSignal?.aborted) return;
		health.fault = serverFault(error);
		const status = (error as { statusCode?: unknown } | null | undefined)?.statusCode;
		if (health.fault === undefined && typeof status === "number") health.refused = `HTTP ${status}`;
	};
	const answered = () => {
		health.answered = true;
	};
	const call = async <T>(options: Options, run: () => PromiseLike<T>): Promise<T> => {
		try {
			const result = await run();
			health.fault = undefined;
			return result;
		} catch (error) {
			failedIn(options)(error);
			throw error;
		}
	};
	return {
		specificationVersion: "v4",
		provider: model.provider,
		modelId: model.modelId,
		supportedUrls: model.supportedUrls,
		doGenerate: async (options) => {
			const result = await call(options, () => model.doGenerate(options));
			answered();
			return result;
		},
		doStream: async (options) => {
			const result = await call(options, () => model.doStream(options));
			return { ...result, stream: watchStream(result.stream, failedIn(options), answered) };
		},
	};
}

function selectTasks(tasks: readonly SuiteTask[], only: string | undefined): readonly SuiteTask[] {
	const capability = tasks.filter((task) => task.category === "capability");
	if (only === undefined) return capability;
	const chosen = capability.filter((task) => task.id === only);
	if (chosen.length > 0) return chosen;
	if (tasks.some((task) => task.id === only)) {
		throw new CliError([
			`--task ${only} は Regression の課題です。品質ゲート（mise run gate）で実行されます。`,
		]);
	}
	const known = capability.map((task) => task.id).join(", ");
	throw new CliError([`--task ${only} という課題はありません。Capability の課題: ${known}`]);
}

async function evaluate(
	io: CliIo,
	deps: CliDeps,
	config: PlatformConfig,
	root: string,
): Promise<number> {
	const evals = await import("@platform/ai-core/evals");
	const args = readArguments(io.argv, evals.capabilityArgsSchema, ARGUMENT_REASONS, USAGE);
	const { saturationRuns, budgetTokens } = config.evals;
	const trials = args.trials ?? config.evals.trials;
	// Both are checked now: found after the run, the tokens would already be spent.
	if (trials > evals.MAX_TRIALS) {
		throw new CliError([`EVAL_TRIALS は ${evals.MAX_TRIALS} 以下にしてください。`]);
	}
	if (saturationRuns > evals.MAX_HISTORY_RUNS) {
		throw new CliError([`EVAL_SATURATION_RUNS は ${evals.MAX_HISTORY_RUNS} 以下にしてください。`]);
	}

	const { tasks } = await loadTasks(root, deps.definitions);
	const selected = selectTasks(tasks, args.task);
	if (selected.length === 0) {
		io.stdout("Capability の課題がありません。何も実行していません。");
		return 0;
	}

	const chosen = await configuredModel(config, deps);
	const { createTaskExecutor } = await import("../tasks/index.ts");
	const { systemClock } = await import("@platform/ai-core/ports");
	const clock = deps.clock ?? systemClock;
	const record = await reportTrials();
	const ran: Trial<unknown>[] = [];
	const notRun: TrialNotRun[] = [];
	// One entry per trial that was run: the server's fault it ended on, if it did.
	const faults: (ServerFault | undefined)[] = [];
	io.stdout(
		chosen
			? `モデル: ${chosen.entry.id}`
			: "mock モードです。課題ごとの固定の応答で実行するため、モデルの能力は測りません。",
	);

	let refused: string | undefined;
	let answered = false;

	const report = await interruptible(io, deps, (signal) =>
		evals.runEvalSuite({
			// An explicit --trials also replaces the number a task sets for itself.
			tasks: args.trials === undefined ? selected : selected.map((task) => ({ ...task, trials })),
			category: "capability",
			execute: async (task, index, trialSignal) => {
				const health: ServerHealth = { fault: undefined, refused: undefined, answered: false };
				const execute = createTaskExecutor({
					clock,
					modelFor:
						chosen && (() => ({ entry: chosen.entry, model: watchServer(chosen.model, health) })),
				});
				try {
					const result = await execute(task, index, trialSignal);
					ran.push(record(task.id, index, result));
					return result;
				} catch (error) {
					if (!trialSignal.aborted) {
						notRun.push({ taskId: task.id, index, code: errorCode(error) });
					}
					throw error;
				} finally {
					faults.push(health.fault);
					refused ??= health.refused;
					answered ||= health.answered;
				}
			},
			trials,
			budgetTokens,
			clock,
			signal,
		}),
	);

	// Neither a wrong set-up nor an outage is a result: recorded as failed tasks, it would end every
	// streak.
	const finished = report.status !== "aborted";
	const turnedAway = finished ? faults.find((fault) => fault?.setup) : undefined;
	const outage =
		finished && faults.every((fault) => fault !== undefined) ? faults.at(-1) : undefined;
	// One refusal among answers is the agent's or the model's, such as a context that grew too long.
	// Refusals alone are a wrong key, a used-up account or a model that is gone.
	const allRefused = finished && !answered ? refused : undefined;
	const fewerTrials = selected.some(
		(task) => (args.trials ?? task.trials ?? config.evals.trials) < config.evals.trials,
	);

	// Only a full run over the whole set says something about saturation: one task, scripted
	// replies, fewer trials, a used-up budget, a failing server and an interrupted run do not.
	let unrecorded: string | undefined;
	if (turnedAway !== undefined) unrecorded = "モデルのサーバーが認証を拒否した";
	else if (outage !== undefined) unrecorded = "モデルのサーバーの失敗で全試行が終わった";
	else if (allRefused !== undefined) unrecorded = "モデルのサーバーが 1 回も答えを返さなかった";
	else if (args.task !== undefined) unrecorded = "--task で一部の課題だけを実行した";
	else if (chosen === undefined) unrecorded = "mock モードで実行した";
	else if (report.status === "aborted") unrecorded = "中断した";
	else if (report.status === "budget-exhausted") {
		unrecorded = `トークン上限（EVAL_BUDGET_TOKENS=${budgetTokens}）を使い切って途中で終わった`;
	} else if (fewerTrials) {
		unrecorded = `設定（EVAL_TRIALS=${config.evals.trials}）より少ない試行回数で実行した`;
	}

	let history: ParsedHistory["history"] | undefined;
	let saturated = false;
	if (unrecorded === undefined) {
		// The report is still to be written: a baseline that cannot be used costs the record and the
		// saturation check, never the result of the run.
		try {
			const loaded = await loadHistory(root);
			if (loaded.warning) throw new CliError([loaded.warning]);
			history = evals.appendHistory(loaded.history, report);
			saturated = evals.detectSaturation(history, saturationRuns);
		} catch (error) {
			const { PlatformError } = await import("@platform/ai-core/errors");
			const reason =
				error instanceof CliError || error instanceof PlatformError
					? error.message
					: errorCode(error);
			io.stderr(oneLine(`警告: ベースラインを使えないため、追記も飽和の判定もしません。${reason}`));
		}
	}

	const final = { ...report, saturated };
	const markdown = evals.renderReportMarkdown(final);
	const reports = path.join(root, "reports");
	const base = path.join(reports, fileStamp(final.startedAt));
	await mkdir(reports, { recursive: true });
	await writeFile(`${base}.json`, asJson({ report: final, trials: ran }), { flag: "wx" });
	await writeFile(`${base}.md`, markdown, { flag: "wx" });

	io.stdout(printable(markdown));
	for (const task of final.tasks) {
		for (const { trial, reason } of task.failures) {
			io.stdout(`${task.taskId} の試行 ${trial + 1}: ${reason}`);
		}
	}
	for (const { taskId, index, code } of notRun) {
		io.stdout(`${taskId} の試行 ${index + 1} は実行できませんでした（${code}）。`);
	}
	io.stdout(`レポート: ${base}.json`);
	io.stdout(`レポート: ${base}.md`);

	if (history) {
		await replaceFile(historyFile(root), evals.serializeHistory(history));
		io.stdout(`ベースラインに追記しました: ${historyFile(root)}`);
	} else if (unrecorded !== undefined) {
		io.stdout(`${unrecorded}ため、ベースラインには追記していません。飽和も判定していません。`);
	}
	if (report.status === "budget-exhausted") {
		io.stdout("全試行を実行するには、EVAL_BUDGET_TOKENS を上げて、もう一度実行してください。");
	}
	if (saturated) {
		io.stderr(
			`警告: Capability の課題が飽和しています（直近 ${saturationRuns} 回のすべてで全課題が合格）。eval:graduate で回帰評価に移し、より難しい課題を足してください。`,
		);
	}
	if (turnedAway !== undefined) {
		io.stderr(
			`モデルのサーバーが認証を拒否しました（${turnedAway.code}）。設定の誤りです。API キーと接続先を確かめて、もう一度実行してください。`,
		);
		return 1;
	}
	if (outage !== undefined) {
		io.stderr(
			`モデルのサーバーの失敗で、すべての試行が終わりました（${outage.code}）。サーバーの状態を確かめて、もう一度実行してください。${outputNote(outage)}`,
		);
		return 1;
	}
	if (allRefused !== undefined) {
		io.stderr(
			`モデルのサーバーが要求を拒否し（${allRefused}）、1 回も答えを返しませんでした。API キー、利用枠、モデル ID、要求の内容（ツールの定義など）を確かめて、もう一度実行してください。`,
		);
		return 1;
	}
	return report.status === "aborted" ? EXIT_INTERRUPTED : 0;
}

export async function main(io: CliIo, deps: CliDeps = {}): Promise<number> {
	return runCommand("eval:capability", io, deps, ({ config, root }) =>
		evaluate(io, deps, config, root),
	);
}

if (import.meta.main) await runAsScript(main);
