// `context:compact`: replays a conversation log through an agent, compacts the history whenever it
// passes the threshold, and prints what each compaction saved and retained.
//
//   node --env-file-if-exists=.env.local scripts/context/compact-log.ts \
//     --log <file.json> --memory <short-term,semantic,state> [--model <id>] [--ratio <0..1>]
//
// The log is `{ "messages": ModelMessage[] }`. `semantic` and `state` memory need a database:
// `mock` uses an in-memory one that goes away with this process, `local` / `live` the Compose
// Postgres (`mise run services:up:db` first).
//
// Node strips the types and starts this file directly (no `tsx`). The package sources import each
// other without file extensions, which Node does not resolve, so a resolve hook that tries `.ts`
// and `/index.ts` is registered first and the sources are imported afterwards.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { parseArgs } from "node:util";
import type { PlatformConfig } from "../../packages/ai-core/src/config/index.ts";
import type {
	ConversationCompaction,
	ConversationResult,
} from "../../packages/ai-core/src/context/index.ts";
import type {
	GatewayDeps,
	LanguageModelV4,
	OllamaRuntimeOptions,
} from "../../packages/ai-core/src/models/index.ts";
import type { startTracing } from "../../packages/ai-core/src/observability/index.ts";
import type { RagDatabaseHandle } from "../../packages/ai-core/src/rag/db/index.ts";

export interface CompactLogIo {
	readonly argv: readonly string[];
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly stdout: (line: string) => void;
	readonly stderr: (line: string) => void;
}

/** What a test replaces: the model providers, the databases and the tracing start. */
export interface CompactLogDeps {
	readonly providers?: GatewayDeps["providers"];
	readonly fetcher?: GatewayDeps["fetcher"];
	readonly openPglite?: () => Promise<RagDatabaseHandle>;
	readonly openPostgres?: (config: PlatformConfig["database"]) => Promise<RagDatabaseHandle>;
	readonly startTracing?: typeof startTracing;
}

const USAGE =
	"使い方: --log <file.json> --memory <short-term,semantic,state> [--model <モデル ID>] [--ratio <0 より大きく 1 より小さい数>]";

/**
 * The namespace of a log's notes and memories. In `local` / `live` they outlive the run, so one
 * namespace for all logs would show the facts of one conversation as those of another. The same
 * conversation gets the same namespace again, whatever its file is called.
 */
function memoryScope(messages: readonly unknown[]): string {
	return `context-compact:${createHash("sha256").update(JSON.stringify(messages)).digest("hex")}`;
}

const ARGUMENT_REASONS: Readonly<Record<string, string>> = {
	log: "--log に会話ログの JSON ファイルを指定してください。",
	model: "--model にはモデルカタログの ID を指定してください。",
	ratio: "--ratio は 0 より大きく 1 より小さい数にしてください。",
	memory: "--memory には short-term, semantic, state をコンマで区切って 1 つ以上指定してください。",
};

// Fixed sentences: the parser's own messages repeat what was typed.
const PARSE_REASONS: Readonly<Record<string, string>> = {
	ERR_PARSE_ARGS_UNKNOWN_OPTION: "使えないオプションがあります。",
	ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL: "オプション以外の引数は指定できません。",
	ERR_PARSE_ARGS_INVALID_OPTION_VALUE:
		"オプションの値が指定されていないか、指定の形が正しくありません。",
};

/** The shipped `mock` scenarios cover no conversation, so these answer every call of this command. */
const MOCK_SCENARIOS = [
	{
		id: "context-compact-reply",
		turns: [{ match: { purpose: "chat" }, respond: { text: "（mock の固定の回答）" } }],
	},
	{
		id: "context-compact-summary",
		turns: [
			{
				match: { purpose: "structured" },
				respond: {
					object: {
						openIssues: ["mock の固定の未解決事項"],
						decisions: ["mock の固定の決定事項"],
						keyValues: [{ label: "mock", value: "固定の値" }],
						summary: "mock の固定の要約。",
					},
				},
			},
		],
	},
] as const;

const PHASE_NAMES = {
	"before-turn": "ターンの前",
	"in-turn": "ターンの中",
	"after-last-turn": "最後のターンの後",
} as const;

/** Problems of a log that are listed before the rest are only counted. */
const MAX_LISTED_PROBLEMS = 5;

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
 * Text from a model or a log can hold escape sequences and direction overrides, which a terminal
 * would act on. Line breaks go too, so one value stays one table row.
 */
function printable(text: string): string {
	return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, " ");
}

/** A server URL in an error message can carry a user name and password. */
function withoutUrlCredentials(text: string): string {
	return text.replace(/\/\/[^/\s]*@/gu, "//***@");
}

function table(headers: readonly string[], rows: readonly (readonly string[])[]): string[] {
	const line = (cells: readonly string[]) =>
		`| ${cells.map((cell) => printable(cell).replaceAll("|", "\\|")).join(" | ")} |`;
	return [line(headers), `|${"---|".repeat(headers.length)}`, ...rows.map(line)];
}

function recordRow(entry: ConversationCompaction, index: number): string[] {
	const at = [String(index + 1), String(entry.turn), PHASE_NAMES[entry.phase]];
	if (entry.status === "compacted") {
		const { beforeTokens, afterTokens, reductionRatio } = entry.record;
		const reduction = `${(reductionRatio * 100).toFixed(1)}%`;
		return [...at, "圧縮", String(beforeTokens), String(afterTokens), reduction];
	}
	if (entry.status === "skipped") return [...at, "対象なし", String(entry.tokens), "-", "-"];
	const { reason } = entry;
	const kind =
		reason.kind === "summarizer-failed" ? `${reason.kind}: ${reason.errorName}` : reason.kind;
	return [...at, `失敗（${kind}）`, "-", "-", "-"];
}

function retainedRows(entry: ConversationCompaction, index: number): string[][] {
	if (entry.status !== "compacted") return [];
	const number = String(index + 1);
	const { openIssues, decisions, keyValues } = entry.retained;
	return [
		...openIssues.map((item) => [number, "未解決事項", item]),
		...decisions.map((item) => [number, "決定事項", item]),
		...keyValues.map(({ label, value }) => [number, "重要な値", `${label}: ${value}`]),
	];
}

function report({ compactions, runs }: ConversationResult): string[] {
	const lines: string[] = [""];
	if (compactions.length === 0) {
		lines.push("閾値を超えなかったため、Compaction は実行されませんでした。");
	} else {
		lines.push(
			"Compaction の記録",
			...table(
				["#", "ターン", "段階", "結果", "前のトークン数", "後のトークン数", "削減率"],
				compactions.map(recordRow),
			),
		);
		const retained = compactions.flatMap(retainedRows);
		if (retained.length > 0) {
			lines.push("", "保持された内容", ...table(["#", "区分", "内容"], retained));
		}
	}
	const incomplete = runs.flatMap(({ stopReason }, index) =>
		stopReason === "completed" ? [] : [`${index + 1}（${stopReason}）`],
	);
	if (incomplete.length > 0) lines.push("", `完了しなかったターン: ${incomplete.join(", ")}`);
	return lines;
}

/**
 * Ollama cuts a prompt longer than its default context without saying so. The summarizer takes no
 * request options, so the context length is added to its model here.
 */
function withRuntimeOptions(
	model: LanguageModelV4,
	{ providerOptions }: OllamaRuntimeOptions,
): LanguageModelV4 {
	if (!providerOptions) return model;
	return {
		specificationVersion: model.specificationVersion,
		provider: model.provider,
		modelId: model.modelId,
		supportedUrls: model.supportedUrls,
		doGenerate: (options) =>
			model.doGenerate({
				...options,
				providerOptions: { ...options.providerOptions, ...providerOptions },
			}),
		doStream: (options) =>
			model.doStream({
				...options,
				providerOptions: { ...options.providerOptions, ...providerOptions },
			}),
	};
}

function readArguments(argv: readonly string[]): Record<string, string | undefined> {
	try {
		const { values } = parseArgs({
			args: [...argv],
			options: {
				log: { type: "string" },
				model: { type: "string" },
				ratio: { type: "string" },
				memory: { type: "string" },
			},
		});
		return { ...values };
	} catch (error) {
		const code = (error as { code?: string }).code ?? "";
		const reason = PARSE_REASONS[code];
		if (reason === undefined) throw error;
		throw new InputError([reason, USAGE]);
	}
}

/** The parsed content of the file; no message quotes the file, which may hold anything. */
async function readJson(file: string): Promise<unknown> {
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		const code = (error as { code?: string }).code ?? "UNKNOWN";
		throw new InputError([`--log のファイルを読めません（${code}）。`]);
	}
	try {
		return JSON.parse(text.replace(/^\uFEFF/u, ""));
	} catch {
		throw new InputError(["--log の内容が JSON ではありません。"]);
	}
}

interface LogIssue {
	readonly code: string;
	readonly path: readonly PropertyKey[];
	readonly message: string;
}

function logProblem({ code, path, message }: LogIssue): string {
	const where = path.reduce<string>((joined, key) => {
		if (typeof key === "number") return `${joined}[${key}]`;
		return joined === "" ? String(key) : `${joined}.${String(key)}`;
	}, "");
	// Only the schema's own checks have sentences of ours; the validator's can quote the log.
	const reason =
		code === "custom"
			? message
			: code === "too_small"
				? "1 件以上が必要です。"
				: code === "unrecognized_keys"
					? "messages 以外のキーがあります。"
					: "形が正しくありません。";
	return `  ${where === "" ? "（ルート）" : where}: ${reason}`;
}

function logError(issues: readonly LogIssue[]): InputError {
	const rest = issues.length - MAX_LISTED_PROBLEMS;
	return new InputError([
		"--log の内容が会話ログの形ではありません。",
		...issues.slice(0, MAX_LISTED_PROBLEMS).map(logProblem),
		...(rest > 0 ? [`  ほか ${rest} 件`] : []),
	]);
}

async function compact(
	io: CompactLogIo,
	deps: CompactLogDeps,
	config: PlatformConfig,
): Promise<void> {
	const { compactLogArgsSchema, conversationLogSchema, createModelSummarizer, runConversation } =
		await import("../../packages/ai-core/src/context/index.ts");

	const parsed = compactLogArgsSchema.safeParse(readArguments(io.argv));
	if (!parsed.success) {
		const fields = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));
		throw new InputError([...[...fields].map((field) => ARGUMENT_REASONS[field] ?? field), USAGE]);
	}
	const args = parsed.data;
	const log = conversationLogSchema.safeParse(await readJson(args.log));
	if (!log.success) throw logError(log.error.issues);

	const { createModelGateway, ollamaRuntimeOptions } = await import(
		"../../packages/ai-core/src/models/index.ts"
	);
	const { createPgliteDatabase, createPostgresDatabase } = await import(
		"../../packages/ai-core/src/rag/db/index.ts"
	);
	const { systemClock } = await import("../../packages/ai-core/src/ports/clock.ts");

	const needsDatabase = args.memory.some((kind) => kind !== "short-term");
	const mock = config.mode === "mock";
	let database: RagDatabaseHandle | undefined;
	if (needsDatabase) {
		database = mock
			? await (deps.openPglite ?? createPgliteDatabase)()
			: await (deps.openPostgres ?? createPostgresDatabase)(config.database);
	}
	try {
		const gateway = createModelGateway({
			config,
			clock: systemClock,
			mock: { scenarios: MOCK_SCENARIOS },
			...(deps.providers ? { providers: deps.providers } : {}),
			...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
		});
		const modelId = args.model ? { modelId: args.model } : {};
		const agent = await gateway.resolve({
			purpose: "chat",
			require: needsDatabase ? ["tools"] : [],
			...modelId,
		});
		const summarizing = await gateway.resolve({
			purpose: "structured",
			require: ["structuredOutput"],
			...modelId,
		});
		const embedding = args.memory.includes("semantic")
			? await gateway.resolveEmbedding()
			: undefined;

		const ratio = args.ratio ?? config.context.compactionRatio;
		const result = await runConversation({
			messages: log.data.messages,
			memory: { scope: memoryScope(log.data.messages), kinds: args.memory },
			model: agent.model,
			entry: agent.entry,
			summarizer: createModelSummarizer(
				withRuntimeOptions(summarizing.model, ollamaRuntimeOptions(summarizing.entry)),
			),
			db: database?.db,
			embedding,
			ratio,
			clock: systemClock,
			limits: config.agent,
			signal: new AbortController().signal,
		});

		const lines = [
			`モデル: ${agent.entry.id}（要約: ${summarizing.entry.id}）`,
			`閾値: ${result.thresholdTokens} トークン（コンテキスト上限の ${ratio} 倍）、メモリ: ${args.memory.join(", ")}`,
			"トークン数は推定値です。",
		];
		if (mock) {
			lines.push("mock モードです。要約と回答は固定の応答で、会話ログの内容は反映しません。");
			if (database) {
				lines.push("データベースはこのプロセスの中だけにあり、終了すると消えます。");
			}
		} else if (database) {
			lines.push(
				"メモリは会話ログごとに Postgres に残り、同じ内容の会話ログを次に実行したときに読まれます。",
			);
		}
		for (const line of [...lines, ...report(result)]) io.stdout(line);
	} finally {
		await database?.close();
	}
}

/** Runs the command and returns its exit code. Nothing is thrown: every failure is printed. */
export async function main(io: CompactLogIo, deps: CompactLogDeps = {}): Promise<number> {
	try {
		const { loadPlatformConfig } = await import("../../packages/ai-core/src/config/index.ts");
		const observability = await import("../../packages/ai-core/src/observability/index.ts");
		const config = loadPlatformConfig(io.env);
		const tracing = (deps.startTracing ?? observability.startTracing)(config.tracing);
		try {
			await compact(io, deps, config);
		} finally {
			await tracing.shutdown();
		}
		return 0;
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
	const reason =
		error instanceof PlatformError
			? error.message
			: `予期しないエラーが起きました（${error instanceof Error ? error.name : typeof error}）。`;
	return [`context:compact に失敗しました。${reason}`];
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
