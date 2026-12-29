import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmod, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	HarnessEvent,
	HarnessReport,
	RunHarnessParams,
} from "../../packages/ai-core/src/harness/index.ts";
import {
	defaultModelFor,
	type LanguageModelV4,
	type ProviderFactories,
} from "../../packages/ai-core/src/models/index.ts";
import type { TracingConfig } from "../../packages/ai-core/src/observability/index.ts";
import type { HttpFetcher } from "../../packages/ai-core/src/ports/http.ts";
import type {
	WorkspaceSandboxProvider,
	WorkspaceSession,
} from "../../packages/ai-core/src/ports/workspace-sandbox.ts";
import {
	createFakeWorkspaceSandbox,
	type FakeWorkspaceProvider,
} from "../../packages/ai-core/src/sandbox/fake-workspace.ts";
import { type HarnessRunDeps, main } from "./run.ts";

const LOCAL_CHAT = defaultModelFor("local", "ollama", "chat");
const LOCAL = { AI_RUN_MODE: "local" };
const REQUIREMENTS = "数値を足し算できる小さなモジュールを作る。";
const USAGE_LINE = "使い方:";

let root: string;
let exportDir: string;
let requirementsFile: string;
let fileCount = 0;

beforeAll(async () => {
	// realpath: a link anywhere on the export path is refused, and macOS links its temporary root.
	root = await realpath(await mkdtemp(path.join(tmpdir(), "harness-cli-")));
	requirementsFile = await writeRaw(REQUIREMENTS);
});

beforeEach(async () => {
	exportDir = await mkdtemp(path.join(root, "out-"));
});

afterAll(async () => {
	await rm(root, { recursive: true, force: true });
});

async function writeRaw(content: string | Uint8Array): Promise<string> {
	fileCount += 1;
	const file = path.join(root, `requirements-${fileCount}.md`);
	await writeFile(file, content);
	return file;
}

const validArgs = (...more: string[]) => [
	"--requirements",
	requirementsFile,
	"--export",
	exportDir,
	...more,
];

async function run(
	argv: readonly string[],
	options: { env?: Record<string, string>; deps?: HarnessRunDeps } = {},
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

const REPORT: HarnessReport = {
	status: "all-passed",
	sessions: 2,
	passed: 3,
	remaining: 0,
	exportedTo: "/exports/harness-1.bundle",
	autoDenied: { count: 0, toolNames: [] },
};

/** Docker is there, the workspace and the harness run are stand-ins whose inputs are observed. */
function stubbed(report: Partial<HarnessReport> = {}, events: readonly HarnessEvent[] = []) {
	const provider: WorkspaceSandboxProvider = {
		create: async () => {
			throw new Error("the stubbed run creates nothing");
		},
	};
	const probeDocker = vi.fn(async (_params: { env: object; image: string }) => ({
		reachable: true,
		imagePresent: true,
	}));
	const createProvider = vi.fn((_params: { image: string }) => provider);
	const runHarness = vi.fn(async (params: RunHarnessParams): Promise<HarnessReport> => {
		for (const event of events) params.onEvent?.(event);
		return { ...REPORT, ...report };
	});
	const interrupts = new EventEmitter();
	const deps = { probeDocker, createProvider, runHarness, interrupts } satisfies HarnessRunDeps;
	return { ...deps, provider, deps };
}

/** The parameters the one harness run got. */
function paramsOf(stub: ReturnType<typeof stubbed>): RunHarnessParams {
	const params = stub.runHarness.mock.calls[0]?.[0];
	if (params === undefined) throw new Error("runHarness was not called");
	return params;
}

type GenerateOptions = Parameters<LanguageModelV4["doGenerate"]>[0];
type GenerateResult = Awaited<ReturnType<LanguageModelV4["doGenerate"]>>;

const usage: GenerateResult["usage"] = {
	inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 1, text: 1, reasoning: 0 },
};

const say = (text: string): GenerateResult => ({
	content: [{ type: "text", text }],
	finishReason: { unified: "stop", raw: undefined },
	usage,
	warnings: [],
});

const call = (calls: readonly (readonly [string, unknown])[]): GenerateResult => ({
	content: calls.map(([toolName, input], index) => ({
		type: "tool-call" as const,
		toolCallId: `call-${index}`,
		toolName,
		input: JSON.stringify(input),
	})),
	finishReason: { unified: "tool-calls", raw: undefined },
	usage,
	warnings: [],
});

const write = (file: string, content: string) => ["writeFile", { path: file, content }] as const;

const FEATURES = JSON.stringify({
	features: [{ id: "add", description: "足し算", verify: "tests/add.test.mjs", passes: false }],
});

/** Writes the Initializer's files, then in a session implements the one feature. */
function scripted(options: GenerateOptions): GenerateResult {
	if (options.prompt.at(-1)?.role === "tool") return say("done");
	const prompt = JSON.stringify(options.prompt);
	if (!prompt.includes("<requirements>")) {
		return call([
			write("src/add.mjs", "export {};\n"),
			["markFeaturePassing", { featureId: "add" }],
		]);
	}
	return call([
		write("feature_list.json", FEATURES),
		write("tests/add.test.mjs", "// verification test of add\n"),
		write("progress.md", "# Progress log\n"),
	]);
}

/** A stand-in for Ollama: `local` mode with its provider and preflight replaced. */
function localModel(respond: (options: GenerateOptions) => GenerateResult = scripted) {
	const calls: GenerateOptions[] = [];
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
		}),
	} as unknown as ProviderFactories;
	const fetcher: HttpFetcher = {
		fetch: async () => ({
			status: 200,
			headers: {},
			body: JSON.stringify({ models: [{ name: LOCAL_CHAT }] }),
		}),
	};
	return { providers, fetcher, calls };
}

/**
 * The fake workspace with the two commands of the check before an export: in every workspace after
 * the first, `git clone` gives the first one's files and `sha256sum` hashes them.
 */
function workspaces(passes: boolean) {
	const fake: FakeWorkspaceProvider = createFakeWorkspaceSandbox({
		// The harness refuses a test that passes before its feature exists.
		verify: ({ file }) => ({
			kind: passes && file("src/add.mjs") !== undefined ? "pass" : "fail",
		}),
	});
	const closed: number[] = [];
	const provider: WorkspaceSandboxProvider = {
		async create(options) {
			const session = await fake.create(options);
			const number = fake.sessions.length;
			const answer = (exitCode: number, stdout = "") => ({
				exitCode,
				stdout,
				stderr: "",
				timedOut: false,
			});
			const exec: WorkspaceSession["exec"] = async (argv, at) => {
				if (number === 1) return session.exec(argv, at);
				const own = fake.sessions[number - 1]?.files ?? new Map<string, Uint8Array>();
				if (argv[0] === "git" && argv[1] === "clone") {
					for (const [file, bytes] of fake.sessions[0]?.files ?? []) {
						if (!file.startsWith(".git/")) await session.writeFile(`${argv[4]}/${file}`, bytes);
					}
					return answer(0);
				}
				if (argv[0] !== "sha256sum") return answer(passes ? 0 : 1);
				const lines = argv.slice(2).map((file) => {
					const bytes = own.get(`${at.cwd.slice("/work/".length)}/${file}`) ?? new Uint8Array();
					return `${createHash("sha256").update(bytes).digest("hex")}  ${file}\n`;
				});
				return answer(0, lines.join(""));
			};
			return {
				exec,
				writeFile: (file, bytes) => session.writeFile(file, bytes),
				readFile: (file) => session.readFile(file),
				exportFile: (file) => session.exportFile(file),
				close: async () => {
					closed.push(number);
					await session.close();
				},
			};
		},
	};
	return { fake, provider, closed };
}

/** The real harness on the fake workspace and the scripted model. */
function endToEnd(
	options: { passes?: boolean; respond?: (o: GenerateOptions) => GenerateResult } = {},
) {
	const workspace = workspaces(options.passes ?? true);
	const model = localModel(options.respond);
	const interrupts = new EventEmitter();
	const deps: HarnessRunDeps = {
		providers: model.providers,
		fetcher: model.fetcher,
		probeDocker: async () => ({ reachable: true, imagePresent: true }),
		createProvider: () => workspace.provider,
		interrupts,
	};
	return { ...workspace, model, interrupts, deps };
}

describe("harness:run: arguments", () => {
	const REQUIRED_REQUIREMENTS = "--requirements に要件を書いたファイルを指定してください。";
	const EXPORT = "--export には既にあるディレクトリを絶対パスで指定してください。";
	const SESSIONS = "--max-sessions は 1 以上の整数にしてください。";

	async function refuses(argv: readonly string[], reason: string) {
		const stub = stubbed();
		const result = await run(argv, { deps: stub.deps });

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(reason);
		expect(result.stderr).toContain(USAGE_LINE);
		expect(result.stdout).toBe("");
		expect(stub.probeDocker).not.toHaveBeenCalled();
		expect(stub.runHarness).not.toHaveBeenCalled();
	}

	it.each(["0", "-1", "1.5", "many", "", "1e300", "Infinity"])(
		"refuses --max-sessions %j before anything runs",
		async (value) => {
			await refuses(validArgs(`--max-sessions=${value}`), SESSIONS);
		},
	);

	it.each([
		{
			name: "no --requirements",
			argv: () => ["--export", exportDir],
			reason: REQUIRED_REQUIREMENTS,
		},
		{
			name: "an empty --requirements",
			argv: () => ["--requirements=", "--export", exportDir],
			reason: REQUIRED_REQUIREMENTS,
		},
		{ name: "no --export", argv: () => ["--requirements", requirementsFile], reason: EXPORT },
		{
			name: "a relative --export",
			argv: () => ["--requirements", requirementsFile, "--export", "out"],
			reason: EXPORT,
		},
		{ name: "nothing at all", argv: () => [], reason: REQUIRED_REQUIREMENTS },
		{
			name: "an unknown option",
			argv: () => validArgs("--secret-looking=changeme"),
			reason: "使えないオプションがあります。",
		},
		{
			name: "a positional argument",
			argv: () => validArgs("extra"),
			reason: "オプション以外の引数は指定できません。",
		},
		{
			name: "an option without its value",
			argv: () => validArgs("--max-sessions"),
			reason: "オプションの値が指定されていない",
		},
	])("refuses $name", async ({ argv, reason }) => {
		await refuses(argv(), reason);
	});
});

describe("harness:run: the requirements file", () => {
	async function refuses(file: string, reason: string) {
		const stub = stubbed();
		const result = await run(["--requirements", file, "--export", exportDir], { deps: stub.deps });

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(reason);
		expect(result.stderr).not.toContain("SECRET-IN-FILE");
		expect(stub.probeDocker).not.toHaveBeenCalled();
		expect(stub.runHarness).not.toHaveBeenCalled();
	}
	const LENGTH = "要件は 1 文字以上 20000 文字以内にしてください。";

	it("refuses a file that is not there", async () => {
		await refuses(
			path.join(root, "missing.md"),
			"--requirements のファイルを読めません（ENOENT）。",
		);
	});

	// Root reads any file, so there is nothing to refuse for it.
	it.skipIf(process.getuid?.() === 0)("refuses a file it may not read", async () => {
		const file = await writeRaw("SECRET-IN-FILE");
		await chmod(file, 0o000);

		await refuses(file, "--requirements のファイルを読めません（EACCES）。");
	});

	it("refuses a directory", async () => {
		await refuses(root, "--requirements にはファイルを指定してください。");
	});

	it.each([
		{ name: "an empty file", content: "" },
		{ name: "a file of blanks", content: " \n\t　\n" },
		{ name: "one character too many", content: "a".repeat(20_001) },
		{ name: "a huge file", content: "SECRET-IN-FILE ".repeat(100_000) },
	])("refuses $name", async ({ content }) => {
		await refuses(await writeRaw(content), LENGTH);
	});

	it("refuses bytes that are not UTF-8", async () => {
		await refuses(
			await writeRaw(new Uint8Array([0x61, 0xff, 0xfe, 0x62])),
			"--requirements のファイルが UTF-8 のテキストではありません。",
		);
	});

	it("passes the longest text, without its byte order mark", async () => {
		const stub = stubbed();
		const text = "あ".repeat(20_000);
		const file = await writeRaw(`\ufeff${text}`);
		const result = await run(["--requirements", file, "--export", exportDir], { deps: stub.deps });

		expect(result.stderr).toBe("");
		expect(paramsOf(stub).requirements).toBe(text);
	});
});

describe("harness:run: the run's settings", () => {
	it("hands the harness the files, the limits of the configuration and one chat model", async () => {
		const stub = stubbed();
		const result = await run(validArgs(), {
			env: {
				HARNESS_VERIFY_TIMEOUT_MS: "1234",
				AGENT_MAX_STEPS: "7",
				AGENT_MAX_TOTAL_TOKENS: "4321",
				AGENT_MAX_DURATION_MS: "9876",
			},
			deps: stub.deps,
		});

		expect(result.code).toBe(0);
		const params = paramsOf(stub);
		expect(params.requirements).toBe(REQUIREMENTS);
		expect(params.exportDir).toBe(exportDir);
		expect(params.selection).toEqual({ kind: "docker" });
		expect(params.provider).toBe(stub.provider);
		expect(params.limits).toMatchObject({
			maxSessions: 10,
			verifyTimeoutMs: 1234,
			session: { maxSteps: 7, maxTotalTokens: 4321, maxDurationMs: 9876 },
		});
		expect(params.models.worker).toBe(params.models.initializer);
		expect(params.entry.id).toBe(defaultModelFor("mock", "mock", "chat"));
	});

	it.each([
		{ name: "HARNESS_MAX_SESSIONS by default", more: [], expected: 4 },
		{ name: "--max-sessions over it", more: ["--max-sessions", "2"], expected: 2 },
	])("uses $name", async ({ more, expected }) => {
		const stub = stubbed();
		await run(validArgs(...more), { env: { HARNESS_MAX_SESSIONS: "4" }, deps: stub.deps });

		expect(paramsOf(stub).limits.maxSessions).toBe(expected);
	});

	it("refuses to run while recording is on, which would write into this repository", async () => {
		const stub = stubbed();
		const result = await run(validArgs(), {
			env: { ...LOCAL, AI_RECORD: "1" },
			deps: stub.deps,
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("AI_RECORD");
		expect(stub.probeDocker).not.toHaveBeenCalled();
		expect(stub.runHarness).not.toHaveBeenCalled();
	});

	it("checks for and runs the image of HARNESS_IMAGE on the engine of DOCKER_HOST", async () => {
		const stub = stubbed();
		await run(validArgs(), {
			env: { HARNESS_IMAGE: "my-harness:2", DOCKER_HOST: "unix:///custom/engine" },
			deps: stub.deps,
		});

		expect(stub.probeDocker).toHaveBeenCalledWith({
			env: { DOCKER_HOST: "unix:///custom/engine" },
			image: "my-harness:2",
		});
		expect(stub.createProvider).toHaveBeenCalledWith(
			expect.objectContaining({ image: "my-harness:2" }),
		);
	});

	it("prints a container that could not be removed", async () => {
		const stub = stubbed();
		const createProvider = (params: { onWarning: (message: string) => void }) => {
			params.onWarning("コンテナ abc を削除できませんでした。");
			return stub.provider;
		};
		const result = await run(validArgs(), { deps: { ...stub.deps, createProvider } });

		expect(result.stderr).toContain("コンテナ abc を削除できませんでした。");
	});

	it("refuses the environment the default provider cannot run in", async () => {
		const stub = stubbed();
		// The probe says yes without saying where the engine is.
		const { createProvider: _replaced, ...deps } = stub.deps;
		const result = await run(validArgs(), { deps });

		expect(result.code).toBe(1);
		// The factory of the long-lived workspace, not the one of the one-shot sandbox.
		expect(result.stderr).toContain("ハーネスの画像がありません");
		expect(stub.runHarness).not.toHaveBeenCalled();
	});
});

describe("harness:run: without a usable Docker", () => {
	it.each([
		{
			name: "an engine that does not answer",
			environment: { reachable: false, imagePresent: false },
			guidance: "Docker を起動してから、もう一度実行してください。",
		},
		{
			name: "a missing image",
			environment: { reachable: true, imagePresent: false },
			guidance: "`mise run harness:build` で画像を作ってから、もう一度実行してください。",
		},
	])("stops with the guidance for $name", async ({ environment, guidance }) => {
		const stub = stubbed();
		const result = await run(validArgs(), {
			deps: { ...stub.deps, probeDocker: async () => environment },
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("ハーネスの実行環境にはなりません。");
		expect(result.stderr).toContain(guidance);
		expect(result.stderr.includes("DOCKER_HOST")).toBe(!environment.reachable);
		expect(result.stdout).toBe("");
		expect(stub.createProvider).not.toHaveBeenCalled();
		expect(stub.runHarness).not.toHaveBeenCalled();
	});
});

describe("harness:run: progress and report", () => {
	it("runs the harness to the export and prints each step and the report", async () => {
		const harness = endToEnd();
		const result = await run(validArgs(), { env: LOCAL, deps: harness.deps });

		expect(result.stderr).toBe("");
		expect(result.code).toBe(0);
		const [exported] = await readdir(exportDir);
		const file = path.join(exportDir, exported as string);
		expect((await readFile(file)).length).toBeGreaterThan(0);
		for (const line of [
			"機能リストを作りました（1 機能）。",
			"セッション 1 を開始します（未合格 1 件）。",
			"セッション 1 が終了しました（停止理由 completed）。合格にした機能: add",
			`書き出しました: ${file}`,
			"結果: すべての機能が合格しました（all-passed）",
			"セッション数: 1",
			"合格した機能: 1、未合格の機能: 0",
			`書き出し先: ${file}`,
			"承認が必要で自動拒否した呼び出し: 0 件",
		]) {
			expect(result.stdout.split("\n")).toContain(line);
		}
		expect(harness.closed).toEqual([2, 1]);
	});

	it("ends with code 0 and the counts when the session limit is reached", async () => {
		const harness = endToEnd({ passes: false });
		const result = await run(validArgs("--max-sessions", "1"), { env: LOCAL, deps: harness.deps });

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("結果: 最大セッション数に達しました（max-sessions）");
		expect(result.stdout).toContain("合格した機能: 0、未合格の機能: 1");
		expect(result.stdout).toContain("合格にした機能: なし");
		expect(await readdir(exportDir)).toHaveLength(1);
	});

	it("prints the regressions and the failures the events tell of", async () => {
		const stub = stubbed({}, [
			{
				type: "session-finished",
				session: 2,
				completed: undefined,
				regressed: ["add", "sub"],
				stopReason: undefined,
			},
			{ type: "final-regression", regressed: ["mul"] },
			{ type: "commit-failed" },
			{ type: "close-failed" },
		]);
		const result = await run(validArgs(), { deps: stub.deps });

		expect(result.stdout).toContain("退行した機能: add, sub");
		expect(result.stdout).toContain("終了前の検証で退行した機能を未合格に戻しました: mul");
		expect(result.stderr).toContain("最後のコミットに失敗しました。");
		expect(result.stderr).toContain("mise run sandbox:clean");
	});

	it.each([
		{ status: "all-passed", code: 0 },
		{ status: "max-sessions", code: 0 },
		{ status: "aborted", code: 130 },
		{ status: "sandbox-unavailable", code: 1 },
		{ status: "initializer-failed", code: 1 },
	] as const)("ends a run that reports $status with code $code", async ({ status, code }) => {
		const stub = stubbed({ status });
		const result = await run(validArgs(), { deps: stub.deps });

		expect(result.code).toBe(code);
		expect(result.stdout).toContain(`（${status}）`);
	});

	it("prints the denied calls and the files the export does not hold, and ends with code 1", async () => {
		const stub = stubbed({
			autoDenied: { count: 3, toolNames: ["deleteFile", "runCommand"] },
			unrecorded: ["feature_list.json", "tests/add.test.mjs"],
		});
		const result = await run(validArgs(), { deps: stub.deps });

		expect(result.stdout).toContain(
			"承認が必要で自動拒否した呼び出し: 3 件（deleteFile, runCommand）",
		);
		expect(result.stdout).toContain(
			"ホストの記録どおりに書き出せなかったファイル: feature_list.json, tests/add.test.mjs",
		);
		expect(result.code).toBe(1);
	});

	it("prints why the harness could not run", async () => {
		const stub = stubbed({
			status: "sandbox-unavailable",
			exportedTo: undefined,
			reason: "理由の文",
			guidance: "案内の文",
		});
		const result = await run(validArgs(), { deps: stub.deps });

		expect(result.stdout).toContain("理由の文");
		expect(result.stdout).toContain("案内の文");
		expect(result.stdout).toContain("書き出し先: なし");
	});

	it("prints what was wrong with the Initializer's files, without control characters", async () => {
		const stub = stubbed({
			status: "initializer-failed",
			problems: [
				{ file: "tests/add.test.mjs", kind: "passes-unimplemented" },
				{
					file: "feature_list.json",
					kind: "schema",
					issues: [{ path: "features.0.\u001b]0;x\u0007\u202e", code: "invalid_type" }],
				},
			],
		});
		const result = await run(validArgs(), { deps: stub.deps });

		expect(result.stdout).toContain("tests/add.test.mjs: passes-unimplemented");
		expect(result.stdout).toContain(
			"feature_list.json: schema（features.0. ]0;x  : invalid_type）",
		);
		expect(result.stdout.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}]/u);
	});
});

describe("harness:run: failures", () => {
	it("tells why an export directory is refused", async () => {
		const harness = endToEnd();
		const result = await run(["--requirements", requirementsFile, "--export", process.cwd()], {
			env: LOCAL,
			deps: harness.deps,
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("エクスポート先には、このリポジトリの外を指定してください。");
		expect(harness.fake.sessions).toHaveLength(0);
	});

	it("tells that the export directory does not exist", async () => {
		const harness = endToEnd();
		const missing = path.join(root, "nowhere");
		const result = await run(["--requirements", requirementsFile, "--export", missing], {
			env: LOCAL,
			deps: harness.deps,
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("エクスポート先のディレクトリがありません。");
	});

	it("reports a model failure by its name only, and removes the container", async () => {
		const harness = endToEnd({
			respond: () => {
				throw new TypeError("provider-secret-detail");
			},
		});
		const result = await run(validArgs(), { env: LOCAL, deps: harness.deps });

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(
			"harness:run に失敗しました。予期しないエラーが起きました（TypeError）。",
		);
		expect(result.stdout + result.stderr).not.toContain("provider-secret-detail");
		expect(harness.closed).toEqual([1]);
		expect(harness.interrupts.listenerCount("SIGINT")).toBe(0);
	});

	it("names the variable of a refused setting, without the values of others", async () => {
		const stub = stubbed();
		const result = await run(validArgs(), {
			env: { HARNESS_MAX_SESSIONS: "0", LANGFUSE_SECRET_KEY: "changeme-key" },
			deps: stub.deps,
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("HARNESS_MAX_SESSIONS");
		expect(result.stderr).not.toContain("changeme");
		expect(stub.runHarness).not.toHaveBeenCalled();
	});

	it("hides the credentials of an Ollama URL that cannot be reached", async () => {
		const stub = stubbed();
		const fetcher: HttpFetcher = {
			fetch: async () => {
				throw new Error("refused");
			},
		};
		const result = await run(validArgs(), {
			env: { ...LOCAL, OLLAMA_BASE_URL: "http://admin:p@ss-word@127.0.0.1:9" },
			deps: { ...stub.deps, fetcher },
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("http://***@127.0.0.1:9");
		expect(result.stderr).not.toContain("ss-word");
		expect(stub.createProvider).not.toHaveBeenCalled();
	});
});

describe("harness:run: Ctrl-C", () => {
	it("aborts the run, removes the container and exports nothing", async () => {
		let interrupts: EventEmitter | undefined;
		const harness = endToEnd({
			respond: (options) => {
				interrupts?.emit("SIGINT");
				return scripted(options);
			},
		});
		interrupts = harness.interrupts;
		const result = await run(validArgs(), { env: LOCAL, deps: harness.deps });

		expect(result.code).toBe(130);
		expect(result.stderr).toContain("中断しています。");
		expect(result.stderr).toContain("mise run sandbox:clean");
		expect(result.stdout).toContain("結果: 中断しました（aborted）");
		expect(await readdir(exportDir)).toEqual([]);
		expect(harness.closed).toEqual([1]);
		expect(harness.model.calls).toHaveLength(1);
	});

	it("leaves a second Ctrl-C to Node, which ends the process", async () => {
		const stub = stubbed();
		const seen: number[] = [];
		stub.runHarness.mockImplementation(async (params) => {
			seen.push(stub.interrupts.listenerCount("SIGINT"));
			stub.interrupts.emit("SIGINT");
			seen.push(stub.interrupts.listenerCount("SIGINT"));
			expect(params.signal.aborted).toBe(true);
			return { ...REPORT, status: "aborted" };
		});
		await run(validArgs(), { deps: stub.deps });

		expect(seen).toEqual([1, 0]);
	});

	it("listens on the process only while the harness runs", async () => {
		const stub = stubbed();
		const before = process.listenerCount("SIGINT");
		let during = 0;
		stub.runHarness.mockImplementation(async () => {
			during = process.listenerCount("SIGINT");
			return REPORT;
		});
		const { interrupts: _replaced, ...deps } = stub.deps;
		await run(validArgs(), { deps });

		expect(during).toBe(before + 1);
		expect(process.listenerCount("SIGINT")).toBe(before);
	});

	it("stops listening when the run fails", async () => {
		const stub = stubbed();
		stub.runHarness.mockRejectedValue(new Error("boom"));
		const result = await run(validArgs(), { deps: stub.deps });

		expect(result.code).toBe(1);
		expect(stub.interrupts.listenerCount("SIGINT")).toBe(0);
	});
});

describe("harness:run: tracing", () => {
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

	it("starts tracing with the configured settings before the run and stops it after", async () => {
		const tracing = tracingSpy();
		const stub = stubbed();
		stub.runHarness.mockImplementation(async () => {
			expect(tracing.startTracing).toHaveBeenCalledTimes(1);
			expect(tracing.shutdown).not.toHaveBeenCalled();
			return REPORT;
		});
		const result = await run(validArgs(), {
			env: TRACING,
			deps: { ...stub.deps, startTracing: tracing.startTracing },
		});

		expect(result.stderr).toBe("");
		expect(result.code).toBe(0);
		expect(tracing.startTracing).toHaveBeenCalledWith(
			expect.objectContaining({ enabled: true, url: TRACING.TRACE_EXPORTER_URL }),
		);
		expect(tracing.shutdown).toHaveBeenCalledTimes(1);
	});

	it("stops tracing when the command fails", async () => {
		const tracing = tracingSpy();
		const result = await run([], { deps: { startTracing: tracing.startTracing } });

		expect(result.code).toBe(1);
		expect(tracing.startTracing).toHaveBeenCalledTimes(1);
		expect(tracing.shutdown).toHaveBeenCalledTimes(1);
	});
});
