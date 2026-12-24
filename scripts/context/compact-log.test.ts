import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	defaultModelFor,
	getModelEntry,
	type LanguageModelV4,
	type ProviderFactories,
} from "../../packages/ai-core/src/models/index.ts";
import type { TracingConfig } from "../../packages/ai-core/src/observability/index.ts";
import type { HttpFetcher } from "../../packages/ai-core/src/ports/http.ts";
import {
	createPgliteDatabase,
	KnowledgeBaseUnavailableError,
	type RagDatabaseHandle,
} from "../../packages/ai-core/src/rag/db/index.ts";
import { type CompactLogDeps, main } from "./compact-log.ts";

const DB_TIMEOUT_MS = 30_000;

const LOCAL_CHAT = defaultModelFor("local", "ollama", "chat");
const LOCAL_EMBEDDING = defaultModelFor("local", "ollama", "embedding");
const LIVE_CHAT = defaultModelFor("live", "openai", "chat");

let directory: string;
let logCount = 0;

beforeAll(async () => {
	directory = await mkdtemp(path.join(tmpdir(), "compact-log-"));
});

afterAll(async () => {
	await rm(directory, { recursive: true, force: true });
});

async function writeRaw(content: string): Promise<string> {
	logCount += 1;
	const file = path.join(directory, `log-${logCount}.json`);
	await writeFile(file, content, "utf8");
	return file;
}

const writeLog = (value: unknown) => writeRaw(JSON.stringify(value));

const PADDING = "the migration lock stayed held while the deploy waited. ".repeat(12);

function longLog() {
	return {
		messages: [1, 2, 3, 4, 5, 6].flatMap((turn) => [
			{ role: "user", content: `question ${turn}` },
			{ role: "assistant", content: `answer ${turn}: ${PADDING}` },
		]),
	};
}

const SHORT_LOG = {
	messages: [
		{ role: "user", content: "hello" },
		{ role: "assistant", content: "hi" },
	],
};

async function run(
	argv: readonly string[],
	options: { env?: Record<string, string>; deps?: CompactLogDeps } = {},
) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await main(
		{
			argv,
			env: { AI_RUN_MODE: "mock", ...options.env },
			stdout: (line) => out.push(line),
			stderr: (line) => err.push(line),
		},
		options.deps,
	);
	return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

/** Data rows of the table under `title`, as trimmed cells. */
function tableRows(output: string, title: string): string[][] {
	const lines = output.split("\n");
	const start = lines.indexOf(title);
	if (start < 0) return [];
	const rows: string[][] = [];
	// Title, header and separator come first.
	for (const line of lines.slice(start + 3)) {
		if (!line.startsWith("| ")) break;
		rows.push(
			line
				.slice(2, -2)
				.split(" | ")
				.map((cell) => cell.trim()),
		);
	}
	return rows;
}

/** The retained rows of the first compaction that produced a summary. */
function firstRetained(output: string): string[][] {
	const rows = tableRows(output, RETAINED);
	return rows.filter((row) => row[0] === rows[0]?.[0]).map((row) => row.slice(1));
}

const RECORDS = "Compaction の記録";
const RETAINED = "保持された内容";

type GenerateOptions = Parameters<LanguageModelV4["doGenerate"]>[0];
type GenerateResult = Awaited<ReturnType<LanguageModelV4["doGenerate"]>>;

const USAGE: GenerateResult["usage"] = {
	inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function say(text: string): GenerateResult {
	return {
		content: [{ type: "text", text }],
		finishReason: { unified: "stop", raw: undefined },
		usage: USAGE,
		warnings: [],
	};
}

interface Summary {
	openIssues: string[];
	decisions: string[];
	keyValues: { label: string; value: string }[];
	summary: string;
}

const SUMMARY: Summary = {
	openIssues: ["confirm the rollback plan"],
	decisions: ["retry the deploy"],
	keyValues: [{ label: "ticket", value: "OPS-4821" }],
	summary: "A stalled deploy was investigated.",
};

const isSummarizing = (options: GenerateOptions) => options.responseFormat?.type === "json";

/** A stand-in for Ollama: `local` mode with its provider and preflight replaced. */
function localProvider(
	respond: (options: GenerateOptions) => GenerateResult = (options) =>
		say(isSummarizing(options) ? JSON.stringify(SUMMARY) : "noted"),
) {
	const calls: GenerateOptions[] = [];
	const embeddings: string[] = [];
	const providers = {
		ollama: () => ({
			languageModel: (modelId: string): LanguageModelV4 => ({
				specificationVersion: "v4",
				provider: "fake",
				modelId,
				supportedUrls: {},
				doGenerate: async (options) => {
					calls.push(options);
					return respond(options);
				},
				doStream: async () => {
					throw new Error("not used");
				},
			}),
			embeddingModel: (modelId: string) => {
				embeddings.push(modelId);
				return {
					specificationVersion: "v4" as const,
					provider: "fake",
					modelId,
					maxEmbeddingsPerCall: 1,
					supportsParallelCalls: false,
					doEmbed: async () => {
						throw new Error("not used");
					},
				};
			},
		}),
	} as unknown as ProviderFactories;
	const fetcher: HttpFetcher = {
		fetch: async () => ({
			status: 200,
			headers: {},
			body: JSON.stringify({
				models: [{ name: LOCAL_CHAT }, { name: LOCAL_EMBEDDING }],
			}),
		}),
	};
	return { providers, fetcher, calls, embeddings };
}

const LOCAL = { AI_RUN_MODE: "local" };
/** Small enough that every log here is over the threshold. */
const TINY = "0.001";

function toolNames(calls: readonly GenerateOptions[]): string[] {
	const agentCall = calls.find((options) => !isSummarizing(options));
	return (agentCall?.tools ?? []).map(({ name }) => name).sort();
}

/** A real in-memory database whose use and closing can be observed. */
function observedDatabase() {
	const closed = vi.fn();
	const open = vi.fn(async (): Promise<RagDatabaseHandle> => {
		const handle = await createPgliteDatabase();
		return {
			...handle,
			close: async () => {
				closed();
				await handle.close();
			},
		};
	});
	return { open, closed };
}

describe("context:compact: the records", () => {
	it("prints each compaction of a long log with its tokens and reduction ratio", async () => {
		const log = await writeLog(longLog());
		const result = await run(["--log", log, "--memory", "short-term", "--ratio", TINY]);

		expect(result.stderr).toBe("");
		expect(result.code).toBe(0);
		expect(result.stdout).toContain(
			"| # | ターン | 段階 | 結果 | 前のトークン数 | 後のトークン数 | 削減率 |",
		);
		const compacted = tableRows(result.stdout, RECORDS).filter((row) => row[3] === "圧縮");
		expect(compacted.length).toBeGreaterThan(0);
		for (const row of compacted) {
			const [before, after] = [Number(row[4]), Number(row[5])];
			expect(before).toBeGreaterThan(131);
			expect(after).toBeGreaterThan(0);
			expect(row[6]).toBe(`${((1 - after / before) * 100).toFixed(1)}%`);
		}
		expect(result.stdout).toContain("閾値: 131 トークン");
	});

	it("says that the mock replies are fixed, and lists what the fixed summary holds", async () => {
		const log = await writeLog(longLog());
		const result = await run(["--log", log, "--memory", "short-term", "--ratio", TINY]);

		expect(result.stdout).toContain("mock モードです。要約と回答は固定の応答");
		const kinds = new Set(tableRows(result.stdout, RETAINED).map((row) => row[1]));
		expect([...kinds]).toEqual(["未解決事項", "決定事項", "重要な値"]);
	});

	it("prints the open issues, decisions and key values each compaction retained", async () => {
		const provider = localProvider();
		const log = await writeLog(longLog());
		const result = await run(["--log", log, "--memory", "short-term", "--ratio", TINY], {
			env: LOCAL,
			deps: provider,
		});

		expect(result.code).toBe(0);
		expect(result.stdout).not.toContain("mock モードです");
		expect(firstRetained(result.stdout)).toEqual([
			["未解決事項", "confirm the rollback plan"],
			["決定事項", "retry the deploy"],
			["重要な値", "ticket: OPS-4821"],
		]);
		const rows = tableRows(result.stdout, RETAINED);
		const numbers = tableRows(result.stdout, RECORDS)
			.filter((row) => row[3] === "圧縮")
			.map((row) => row[0]);
		expect([...new Set(rows.map((row) => row[0]))]).toEqual(numbers);
	});

	it("says so when the log stays under the threshold", async () => {
		const log = await writeLog(SHORT_LOG);
		const result = await run(["--log", log, "--memory", "short-term"]);

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("閾値を超えなかったため、Compaction は実行されませんでした。");
		expect(result.stdout).not.toContain(RETAINED);
	});

	it("takes the ratio from CONTEXT_COMPACTION_RATIO when --ratio is not given", async () => {
		const log = await writeLog(longLog());
		const result = await run(["--log", log, "--memory", "short-term"], {
			env: { CONTEXT_COMPACTION_RATIO: TINY },
		});

		expect(result.stdout).toContain("閾値: 131 トークン");
		expect(tableRows(result.stdout, RECORDS).length).toBeGreaterThan(0);
	});

	it("shows a failed compaction by its kind, without the provider's message", async () => {
		const provider = localProvider((options) => {
			if (isSummarizing(options)) throw new TypeError("provider-secret-detail");
			return say("noted");
		});
		const log = await writeLog(longLog());
		const result = await run(["--log", log, "--memory", "short-term", "--ratio", TINY], {
			env: LOCAL,
			deps: provider,
		});

		expect(result.code).toBe(0);
		const failed = tableRows(result.stdout, RECORDS).find((row) => row[3]?.startsWith("失敗"));
		expect(failed?.slice(3)).toEqual(["失敗（summarizer-failed: TypeError）", "-", "-", "-"]);
		expect(result.stdout + result.stderr).not.toContain("provider-secret-detail");
	});

	it("shows a history over the threshold that has nothing to summarize", async () => {
		const log = await writeLog({ messages: [{ role: "user", content: PADDING.repeat(3) }] });
		const result = await run(["--log", log, "--memory", "short-term", "--ratio", TINY]);

		const [first] = tableRows(result.stdout, RECORDS);
		expect(first?.[3]).toBe("対象なし");
		expect(Number(first?.[4])).toBeGreaterThan(131);
		expect(first?.slice(5)).toEqual(["-", "-"]);
	});

	it("reports the turns that stopped before completing", { timeout: DB_TIMEOUT_MS }, async () => {
		const provider = localProvider(() => ({
			content: [{ type: "tool-call", toolCallId: "c", toolName: "readNotes", input: "{}" }],
			finishReason: { unified: "tool-calls", raw: undefined },
			usage: USAGE,
			warnings: [],
		}));
		const database = observedDatabase();
		const log = await writeLog({ messages: [{ role: "user", content: "loop" }] });
		const result = await run(["--log", log, "--memory", "state"], {
			env: { ...LOCAL, AGENT_MAX_STEPS: "2" },
			deps: { ...provider, openPostgres: database.open },
		});

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("完了しなかったターン: 1（step-limit）");
	});

	it("never sends a control or bidirectional character to the terminal", async () => {
		const provider = localProvider((options) =>
			say(
				isSummarizing(options)
					? JSON.stringify({
							...SUMMARY,
							openIssues: ["a\u001b]0;title\u0007b\u009bc"],
							decisions: ["one\r\ntwo\u2028three\u202eevil"],
							keyValues: [{ label: "pi|pe", value: "lone\ud800end 日本語" }],
						})
					: "noted",
			),
		);
		const log = await writeLog(longLog());
		const result = await run(["--log", log, "--memory", "short-term", "--ratio", TINY], {
			env: LOCAL,
			deps: provider,
		});

		expect(result.stdout.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u);
		expect(firstRetained(result.stdout).map((row) => row[1])).toEqual([
			"a ]0;title b c",
			"one  two three evil",
			"pi\\|pe: lone end 日本語",
		]);
	});
});

describe("context:compact: arguments", () => {
	const RATIO = "--ratio は 0 より大きく 1 より小さい数にしてください。";
	const MEMORY = "--memory には short-term, semantic, state";

	it.each([
		{ name: "a ratio of 0", args: ["--ratio", "0"], reason: RATIO },
		{ name: "a ratio of 1", args: ["--ratio", "1"], reason: RATIO },
		{ name: "a ratio above 1", args: ["--ratio", "1.5"], reason: RATIO },
		{ name: "a negative ratio", args: ["--ratio=-0.5"], reason: RATIO },
		{ name: "a ratio that is not a number", args: ["--ratio", "half"], reason: RATIO },
		{ name: "an empty ratio", args: ["--ratio", ""], reason: RATIO },
		{
			name: "an unknown model",
			args: ["--model", "not-a-model"],
			reason: "--model にはモデルカタログ",
		},
		{ name: "an unknown option", args: ["--verbose"], reason: "使えないオプションがあります。" },
		{
			name: "a positional argument",
			args: ["extra"],
			reason: "オプション以外の引数は指定できません。",
		},
		{
			name: "an option without its value",
			args: ["--ratio"],
			reason: "オプションの値が指定されていない",
		},
	])("refuses $name before anything runs", async ({ args, reason }) => {
		const database = observedDatabase();
		const log = await writeLog(longLog());
		const result = await run(["--log", log, "--memory", "state", ...args], {
			deps: { openPglite: database.open },
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(reason);
		expect(result.stderr).toContain("使い方:");
		expect(result.stdout).toBe("");
		expect(database.open).not.toHaveBeenCalled();
	});

	it.each([
		{
			name: "an unknown memory kind",
			argv: ["--log", "x.json", "--memory", "long"],
			reason: MEMORY,
		},
		{ name: "an empty memory list", argv: ["--log", "x.json", "--memory", ""], reason: MEMORY },
		{ name: "no --memory", argv: ["--log", "x.json"], reason: MEMORY },
		{ name: "no --log", argv: ["--memory", "state"], reason: "--log に会話ログの JSON ファイル" },
		{ name: "nothing at all", argv: [], reason: "--log に会話ログの JSON ファイル" },
	])("refuses $name", async ({ argv, reason }) => {
		const result = await run(argv);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(reason);
		expect(result.stdout).toBe("");
	});

	it("does not read the log when an argument is refused", async () => {
		const result = await run([
			"--log",
			path.join(directory, "missing.json"),
			"--memory",
			"short-term",
			"--ratio",
			"2",
		]);

		expect(result.stderr).toContain(RATIO);
		expect(result.stderr).not.toContain("読めません");
	});

	it("reports a model of another run mode by its reason", async () => {
		const log = await writeLog(SHORT_LOG);
		const result = await run(["--log", log, "--memory", "short-term", "--model", LIVE_CHAT]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(`モデル ${LIVE_CHAT} は実行モード mock では使えません`);
	});

	it("runs both the agent and the summarizer on the model named by --model", async () => {
		const log = await writeLog(SHORT_LOG);
		const result = await run(["--log", log, "--memory", "short-term", "--model", "mock:judge-v1"]);

		expect(result.stdout).toContain("モデル: mock:judge-v1（要約: mock:judge-v1）");
	});
});

describe("context:compact: the log file", () => {
	const SENTINEL = "SECRET-IN-LOG";

	async function refuse(content: string) {
		const log = await writeRaw(content);
		const result = await run(["--log", log, "--memory", "short-term"]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).not.toContain(SENTINEL);
		return result.stderr;
	}

	it("refuses a file that is not there", async () => {
		const result = await run([
			"--log",
			path.join(directory, "missing.json"),
			"--memory",
			"short-term",
		]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("--log のファイルを読めません（ENOENT）。");
	});

	it("refuses text that is not JSON without quoting it", async () => {
		expect(await refuse(`${SENTINEL} is not json`)).toContain(
			"--log の内容が JSON ではありません。",
		);
		expect(await refuse("")).toContain("--log の内容が JSON ではありません。");
	});

	it.each([
		{ name: "not an object", log: [SENTINEL], reason: "（ルート）: 形が正しくありません。" },
		{ name: "empty of messages", log: { messages: [] }, reason: "messages: 1 件以上" },
		{
			name: "carrying another key at the root",
			log: { messages: SHORT_LOG.messages, [SENTINEL]: 1 },
			reason: "messages 以外のキーがあります。",
		},
		{
			name: "holding a system message",
			log: { messages: [{ role: "system", content: SENTINEL }, ...SHORT_LOG.messages] },
			reason: "messages[0]: 会話ログに system メッセージは書けません。",
		},
		{
			name: "holding something that is not a message",
			log: { messages: [...SHORT_LOG.messages, { text: SENTINEL }] },
			reason: "messages[2]: AI SDK のモデルメッセージの形ではありません。",
		},
		{
			name: "holding a tool result without its call",
			log: {
				messages: [
					{ role: "user", content: "q" },
					{
						role: "tool",
						content: [
							{
								type: "tool-result",
								toolCallId: SENTINEL,
								toolName: "t",
								output: { type: "text", value: "r" },
							},
						],
					},
				],
			},
			reason: "組がそろっていません。",
		},
		{
			name: "without a question",
			log: { messages: [{ role: "assistant", content: SENTINEL }] },
			reason: "messages: 会話ログにはユーザーの発言が 1 件以上必要です。",
		},
	])("refuses a log $name", async ({ log, reason }) => {
		const stderr = await refuse(JSON.stringify(log));

		expect(stderr).toContain("--log の内容が会話ログの形ではありません。");
		expect(stderr).toContain(reason);
	});

	it("lists only the first few problems of a log that is wrong throughout", async () => {
		const stderr = await refuse(JSON.stringify({ messages: Array(10_000).fill(SENTINEL) }));

		expect(stderr.split("\n").length).toBeLessThan(10);
		expect(stderr).toContain("ほか 9995 件");
	});

	it("reads a file that starts with a byte order mark", async () => {
		const log = await writeRaw(`\ufeff${JSON.stringify(SHORT_LOG)}`);
		const result = await run(["--log", log, "--memory", "short-term"]);

		expect(result.stderr).toBe("");
		expect(result.code).toBe(0);
	});
});

describe("context:compact: memory and database", { timeout: DB_TIMEOUT_MS }, () => {
	it.each([
		{ memory: "short-term", tools: [], opened: 0, embedded: 0 },
		{ memory: "state", tools: ["readNotes", "writeNote"], opened: 1, embedded: 0 },
		{ memory: "semantic", tools: ["recall", "remember"], opened: 1, embedded: 1 },
		{
			memory: "short-term,semantic,state",
			tools: ["readNotes", "recall", "remember", "writeNote"],
			opened: 1,
			embedded: 1,
		},
	])(
		"gives the agent the memory named by --memory $memory",
		async ({ memory, tools, opened, embedded }) => {
			const provider = localProvider();
			const database = observedDatabase();
			const log = await writeLog(SHORT_LOG);
			const result = await run(["--log", log, "--memory", memory], {
				env: LOCAL,
				deps: { ...provider, openPostgres: database.open },
			});

			expect(result.stderr).toBe("");
			expect(toolNames(provider.calls)).toEqual(tools);
			expect(database.open).toHaveBeenCalledTimes(opened);
			expect(database.closed).toHaveBeenCalledTimes(opened);
			expect(provider.embeddings).toHaveLength(embedded);
		},
	);

	it("opens an in-memory database in mock mode, and says that it goes away", async () => {
		const database = observedDatabase();
		const openPostgres = vi.fn();
		const log = await writeLog(SHORT_LOG);
		const result = await run(["--log", log, "--memory", "state,semantic"], {
			deps: { openPglite: database.open, openPostgres },
		});

		expect(result.stderr).toBe("");
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("データベースはこのプロセスの中だけにあり");
		expect(database.open).toHaveBeenCalledTimes(1);
		expect(database.closed).toHaveBeenCalledTimes(1);
		expect(openPostgres).not.toHaveBeenCalled();
	});

	it("keeps the notes of one log out of the runs of another", async () => {
		const shared = await createPgliteDatabase();
		const openPostgres = async () => ({ ...shared, close: async () => undefined });
		/** One run whose agent calls `toolName` once; returns the results it was given. */
		const runWith = async (log: string, toolName: string, input: unknown) => {
			let asked = false;
			const provider = localProvider((options) => {
				if (isSummarizing(options)) return say(JSON.stringify(SUMMARY));
				if (asked) return say("noted");
				asked = true;
				return {
					content: [{ type: "tool-call", toolCallId: "c", toolName, input: JSON.stringify(input) }],
					finishReason: { unified: "tool-calls", raw: undefined },
					usage: USAGE,
					warnings: [],
				};
			});
			const result = await run(["--log", log, "--memory", "state"], {
				env: LOCAL,
				deps: { ...provider, openPostgres },
			});
			expect(result.stderr).toBe("");
			expect(result.stdout).toContain("メモリは会話ログごとに Postgres に残り");
			const results = provider.calls.flatMap(({ prompt }) =>
				prompt.filter((message) => message.role === "tool"),
			);
			expect(results.length).toBeGreaterThan(0);
			return JSON.stringify(results);
		};
		try {
			const question = (content: string) => ({ messages: [{ role: "user", content }] });
			const first = await writeLog(question("first log"));
			await runWith(first, "writeNote", { key: "code", content: "ALPHA-FROM-FIRST" });

			const other = await writeLog(question("second log"));
			expect(await runWith(other, "readNotes", {})).not.toContain("ALPHA-FROM-FIRST");

			// The same conversation finds its notes again, whatever the file's name and layout.
			const again = await writeRaw(JSON.stringify(question("first log"), null, 2));
			expect(await runWith(again, "readNotes", {})).toContain("ALPHA-FROM-FIRST");
		} finally {
			await shared.close();
		}
	});

	it("tells how to start Postgres when it cannot be reached", async () => {
		const openPostgres = vi.fn(async () => {
			throw new KnowledgeBaseUnavailableError();
		});
		const openPglite = vi.fn();
		const log = await writeLog(SHORT_LOG);
		const result = await run(["--log", log, "--memory", "state"], {
			env: { ...LOCAL, POSTGRES_PORT: "6543", POSTGRES_PASSWORD: "changeme-password" },
			deps: { ...localProvider(), openPostgres, openPglite },
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("mise run services:up:db");
		expect(result.stderr).not.toContain("changeme-password");
		expect(openPostgres).toHaveBeenCalledWith(expect.objectContaining({ port: 6543 }));
		expect(openPglite).not.toHaveBeenCalled();
	});

	it("closes the database when the run fails, without the provider's message", async () => {
		const provider = localProvider(() => {
			throw new Error("provider-secret-detail");
		});
		const database = observedDatabase();
		const log = await writeLog(SHORT_LOG);
		const result = await run(["--log", log, "--memory", "state"], {
			env: LOCAL,
			deps: { ...provider, openPostgres: database.open },
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("会話の 1 ターン目の実行に失敗しました。");
		expect(result.stderr).not.toContain("provider-secret-detail");
		expect(database.closed).toHaveBeenCalledTimes(1);
	});

	it("reports an unexpected error only by its name", async () => {
		const openPglite = async () => {
			throw new TypeError("postgres://postgres:changeme@localhost/db failed");
		};
		const log = await writeLog(SHORT_LOG);
		const result = await run(["--log", log, "--memory", "state"], { deps: { openPglite } });

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("予期しないエラーが起きました（TypeError）。");
		expect(result.stderr).not.toContain("changeme");
	});

	it("hides the credentials of an Ollama URL that cannot be reached", async () => {
		const fetcher: HttpFetcher = {
			fetch: async () => {
				throw new Error("refused");
			},
		};
		const log = await writeLog(SHORT_LOG);
		const result = await run(["--log", log, "--memory", "short-term"], {
			env: { ...LOCAL, OLLAMA_BASE_URL: "http://admin:p@ss-word@127.0.0.1:9" },
			deps: { fetcher },
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("http://***@127.0.0.1:9");
		expect(result.stderr).not.toContain("ss-word");
	});

	it("sends the Ollama context length with the summarizing calls too", async () => {
		const provider = localProvider();
		const log = await writeLog(longLog());
		await run(["--log", log, "--memory", "short-term", "--ratio", TINY], {
			env: LOCAL,
			deps: provider,
		});

		const summarizing = provider.calls.filter(isSummarizing);
		expect(summarizing.length).toBeGreaterThan(0);
		const numCtx = getModelEntry(LOCAL_CHAT).contextWindow;
		for (const options of provider.calls) {
			expect(options.providerOptions).toEqual({ ollama: { options: { num_ctx: numCtx } } });
		}
	});
});

describe("context:compact: configuration", () => {
	it("names the variable of a refused setting, without the values of others", async () => {
		const log = await writeLog(SHORT_LOG);
		const result = await run(["--log", log, "--memory", "short-term"], {
			env: {
				CONTEXT_COMPACTION_RATIO: "2",
				TRACE_ENABLED: "true",
				TRACE_EXPORTER_HEADERS: "changeme-header",
				LANGFUSE_SECRET_KEY: "changeme-key",
			},
		});

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("CONTEXT_COMPACTION_RATIO");
		expect(result.stderr).not.toContain("changeme");
	});
});

describe("context:compact: tracing", () => {
	function tracingSpy() {
		const shutdown = vi.fn(async () => {});
		const startTracing = vi.fn((config: TracingConfig) => ({
			enabled: config.enabled,
			telemetry: () => undefined,
			shutdown,
		}));
		return { startTracing, shutdown };
	}

	const TRACING = {
		TRACE_ENABLED: "true",
		TRACE_EXPORTER_URL: "http://127.0.0.1:9/v1/traces",
		TRACE_EXPORTER_HEADERS: "x-scope=test",
	};

	it("starts tracing with the configured settings and stops it at the end", async () => {
		const tracing = tracingSpy();
		const log = await writeLog(SHORT_LOG);
		const result = await run(["--log", log, "--memory", "short-term"], {
			env: TRACING,
			deps: { startTracing: tracing.startTracing },
		});

		expect(result.stderr).toBe("");
		expect(tracing.startTracing).toHaveBeenCalledWith(
			expect.objectContaining({ enabled: true, url: TRACING.TRACE_EXPORTER_URL }),
		);
		expect(tracing.shutdown).toHaveBeenCalledTimes(1);
	});

	it("stops tracing when the command fails", async () => {
		const tracing = tracingSpy();
		const result = await run(["--memory", "state"], {
			deps: { startTracing: tracing.startTracing },
		});

		expect(result.code).toBe(1);
		expect(tracing.startTracing).toHaveBeenCalledTimes(1);
		expect(tracing.shutdown).toHaveBeenCalledTimes(1);
	});
});
