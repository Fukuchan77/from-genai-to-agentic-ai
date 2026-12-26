// The synthesis command writes candidates for a person to review, outside the evaluation set.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseCandidateFile } from "@platform/ai-core/evals";
import {
	defaultModelFor,
	type LanguageModelV4,
	type ProviderFactories,
} from "@platform/ai-core/models";
import { systemClock } from "@platform/ai-core/ports";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CliDeps } from "./capability";
import { main } from "./synthesize";

const LOCAL_STRUCTURED = defaultModelFor("local", "ollama", "structured");

let scratch: string;

beforeAll(async () => {
	scratch = await mkdtemp(path.join(tmpdir(), "eval-synthesize-"));
});

afterAll(async () => {
	await rm(scratch, { recursive: true, force: true });
});

const MANIFEST = '{ "alpha": "capability" }\n';

async function packageRoot(brief = "問い合わせ対応の課題を作る") {
	const root = await mkdtemp(path.join(scratch, "package-"));
	await mkdir(path.join(root, "tasks"));
	await writeFile(path.join(root, "tasks", "manifest.json"), MANIFEST);
	await writeFile(path.join(root, "brief.md"), brief);
	return root;
}

async function candidateFiles(root: string): Promise<string[]> {
	return (await readdir(path.join(root, "candidates")).catch(() => [])).sort();
}

async function readCandidates(root: string) {
	const [name] = await candidateFiles(root);
	const text = await readFile(path.join(root, "candidates", name as string), "utf8");
	return { name, text, candidates: parseCandidateFile(text).candidates };
}

const candidate = (id: string, input = `${id} の依頼`) => ({
	id,
	description: `${id} を確かめる`,
	input,
	shouldAct: false,
});

/** A stand-in for Ollama that answers the n-th call with `respond(n)`. */
function localOllama(respond: (call: number) => unknown) {
	const calls: unknown[] = [];
	const providers = {
		ollama: () => ({
			languageModel: (modelId: string): LanguageModelV4 => ({
				specificationVersion: "v4",
				provider: "fake",
				modelId,
				supportedUrls: {},
				doGenerate: async (options) => {
					calls.push(options);
					return {
						content: [{ type: "text", text: JSON.stringify(respond(calls.length)) }],
						finishReason: { unified: "stop", raw: undefined },
						usage: {
							inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
							outputTokens: { total: 1, text: 1, reasoning: 0 },
						},
						warnings: [],
					};
				},
				doStream: async () => {
					throw new Error("not used");
				},
			}),
		}),
	} as unknown as ProviderFactories;
	const fetcher: NonNullable<CliDeps["fetcher"]> = {
		fetch: async () => ({
			status: 200,
			headers: {},
			body: JSON.stringify({ models: [{ name: LOCAL_STRUCTURED }] }),
		}),
	};
	return { providers, fetcher, calls };
}

async function run(
	root: string,
	argv: readonly string[],
	options: { env?: Record<string, string>; deps?: CliDeps } = {},
) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await main(
		{
			argv,
			env: { AI_RUN_MODE: "local", ...options.env },
			cwd: root,
			stdout: (line) => out.push(line),
			stderr: (line) => err.push(line),
		},
		{
			root,
			clock: { ...systemClock, now: () => Date.parse("2026-03-01T12:00:00.000Z") },
			...options.deps,
		},
	);
	return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

const args = (count: string) => ["--brief", "brief.md", "--count", count];

describe("eval:synthesize", () => {
	it("writes the candidates to their own directory, outside the evaluation set", async () => {
		const root = await packageRoot();
		const ollama = localOllama((call) => candidate(`case-${call}`));

		const result = await run(root, args("2"), { deps: ollama });

		expect(result.code).toBe(0);
		expect(await candidateFiles(root)).toEqual(["2026-03-01T12-00-00-000Z.json"]);
		expect((await readCandidates(root)).candidates.map((each) => each.id)).toEqual([
			"case-1",
			"case-2",
		]);
		expect(await readdir(path.join(root, "tasks"))).toEqual(["manifest.json"]);
		expect(await readFile(path.join(root, "tasks", "manifest.json"), "utf8")).toBe(MANIFEST);
		expect(result.stdout).toContain("case-2");
		expect(result.stdout).toContain(path.join(root, "candidates"));
	});

	it("gives candidates that came back with one id distinct ids", async () => {
		const root = await packageRoot();
		const ollama = localOllama((call) => candidate("same", `依頼 ${call}`));

		await run(root, args("2"), { deps: ollama });

		expect((await readCandidates(root)).candidates.map((each) => each.id)).toEqual([
			"same",
			"same-2",
		]);
	});

	it("leaves out output that does not fit the schema, and says how much", async () => {
		const root = await packageRoot();
		const ollama = localOllama((call) =>
			call === 1 ? candidate("good") : { id: "Not An Id", extra: true },
		);

		const result = await run(root, args("2"), { deps: ollama });

		expect(result.code).toBe(0);
		expect((await readCandidates(root)).candidates).toHaveLength(1);
		expect(result.stdout).toContain("形式が合わない 1 件");
	});

	it("writes no file when no candidate fits", async () => {
		const root = await packageRoot();
		const ollama = localOllama(() => ({}));

		const result = await run(root, args("1"), { deps: ollama });

		expect(result.code).toBe(1);
		expect(await candidateFiles(root)).toEqual([]);
	});

	it("answers in mock mode with fixed candidates", async () => {
		const root = await packageRoot();

		const result = await run(root, args("12"), { env: { AI_RUN_MODE: "mock" } });

		expect(result.code).toBe(0);
		const { candidates } = await readCandidates(root);
		expect(candidates.map((each) => each.id)).toEqual(
			Array.from({ length: 12 }, (_, index) => `mock-candidate-${index + 1}`),
		);
		expect(result.stdout).toContain("mock モード");
	});

	it.each([
		["a count in exponent form", args("1e1")],
		["a count in hexadecimal", args("0x2")],
		["a padded count", args(" 2")],
		["no candidates", args("0")],
		["more than one run can make", args("51")],
		["no count", ["--brief", "brief.md"]],
		["no brief", ["--count", "1"]],
		["an unknown option", [...args("1"), "--model", "x"]],
	])("refuses %s before calling a model", async (_name, argv) => {
		const root = await packageRoot();
		const ollama = localOllama(() => candidate("x"));

		const result = await run(root, argv, { deps: ollama });

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("--count <");
		expect(ollama.calls).toHaveLength(0);
		expect(await candidateFiles(root)).toEqual([]);
	});

	it.each([
		["blank", "  \n", "brief が空"],
		["over the length limit", "あ".repeat(4001), "4000"],
		["far too large", "a".repeat(100_000), "大きすぎます"],
	])("refuses a brief that is %s", async (_name, brief, message) => {
		const root = await packageRoot(brief);
		const ollama = localOllama(() => candidate("x"));

		const result = await run(root, args("1"), { deps: ollama });

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(message);
		expect(ollama.calls).toHaveLength(0);
	});

	it("names a provider failure without its message", async () => {
		const root = await packageRoot();
		const ollama = localOllama(() => {
			throw new TypeError("detail-from-a-provider");
		});

		const result = await run(root, args("1"), { deps: ollama });

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("eval:synthesize に失敗しました");
		expect(result.stderr).not.toContain("detail-from-a-provider");
		expect(await candidateFiles(root)).toEqual([]);
	});

	it("writes nothing when it is interrupted, and exits with 130", async () => {
		const root = await packageRoot();
		let interrupt = () => {};
		const interrupts: NonNullable<CliDeps["interrupts"]> = {
			once: (_event, listener) => {
				interrupt = listener;
			},
			removeListener: () => {},
		};
		const ollama = localOllama(() => {
			interrupt();
			return candidate("x");
		});

		const result = await run(root, args("3"), { deps: { ...ollama, interrupts } });

		expect(result.code).toBe(130);
		expect(ollama.calls).toHaveLength(1);
		expect(await candidateFiles(root)).toEqual([]);
	});
});
