// The capability command: how often each task runs, what the report files hold, and which runs the
// versioned history records. Every test works on a package directory of its own.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { codeResult, parseHistory, parseReportFile } from "@platform/ai-core/evals";
import { defineScenario } from "@platform/ai-core/mock";
import {
	defaultModelFor,
	type LanguageModelV4,
	type ProviderFactories,
} from "@platform/ai-core/models";
import { systemClock } from "@platform/ai-core/ports";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SUITE_TASK_DEFINITIONS, type SuiteTaskDefinition } from "../tasks/index";
import { type CliDeps, main } from "./capability";

const DB_TIMEOUT_MS = 120_000;
const LOCAL_CHAT = defaultModelFor("local", "ollama", "chat");

let scratch: string;

beforeAll(async () => {
	scratch = await mkdtemp(path.join(tmpdir(), "eval-capability-"));
});

afterAll(async () => {
	await rm(scratch, { recursive: true, force: true });
});

type Manifest = Record<string, "capability" | "regression">;
type Verdicts = Record<string, "pass" | "fail">;

const historyText = (...runs: Verdicts[]) =>
	`${JSON.stringify({
		runs: runs.map((verdicts, index) => ({
			at: `2025-01-0${index + 1}T00:00:00.000Z`,
			tasks: Object.entries(verdicts).map(([taskId, verdict]) => ({ taskId, verdict })),
		})),
	})}\n`;

async function packageRoot(manifest: Manifest, history = historyText()): Promise<string> {
	const root = await mkdtemp(path.join(scratch, "package-"));
	await mkdir(path.join(root, "tasks"));
	await mkdir(path.join(root, "baselines"));
	await writeFile(path.join(root, "tasks", "manifest.json"), JSON.stringify(manifest));
	await writeFile(path.join(root, "baselines", "capability-history.json"), history);
	return root;
}

const readHistory = async (root: string) =>
	readFile(path.join(root, "baselines", "capability-history.json"), "utf8");

async function reportFiles(root: string): Promise<string[]> {
	return (await readdir(path.join(root, "reports")).catch(() => [])).sort();
}

async function readReport(root: string) {
	const name = (await reportFiles(root)).find((file) => file.endsWith(".json")) as string;
	const text = await readFile(path.join(root, "reports", name), "utf8");
	return { text, ...parseReportFile(text) };
}

/** A task that only counts its runs: what it leaves behind passes unless a test says otherwise. */
function fakeTask(id: string, overrides: Partial<SuiteTaskDefinition> = {}): SuiteTaskDefinition {
	return {
		id,
		description: id,
		input: {},
		shouldAct: true,
		graders: [
			{
				kind: "code",
				name: "left-ok",
				grade: ({ state }) => codeResult((state as { ok: boolean }).ok, "checked"),
			},
		],
		script: () => [
			defineScenario({ id: `test/${id}`, turns: [{ match: {}, respond: { text: "done" } }] }),
		],
		run: async () => ({
			state: { ok: true },
			stopReason: "completed",
			finalText: "done",
			toolRisks: {},
		}),
		...overrides,
	};
}

const failing = (id: string) =>
	fakeTask(id, {
		run: async () => ({ state: { ok: false }, stopReason: "completed", toolRisks: {} }),
	});

/** A stand-in for Ollama: `local` mode with its provider and preflight replaced. */
function localOllama(models: readonly string[] = [LOCAL_CHAT]) {
	const providers = {
		ollama: () => ({
			languageModel: (modelId: string): LanguageModelV4 => ({
				specificationVersion: "v4",
				provider: "fake",
				modelId,
				supportedUrls: {},
				doGenerate: async () => {
					throw new Error("not used");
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
			body: JSON.stringify({ models: models.map((name) => ({ name })) }),
		}),
	};
	return { providers, fetcher };
}

/** Each reading of the clock is one second later, so two runs never share a start time. */
function tickingClock() {
	let now = Date.parse("2026-03-01T00:00:00.000Z");
	return { now: () => (now += 1000), timeoutSignal: systemClock.timeoutSignal };
}

const clock = tickingClock();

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
			// One trial is what is configured unless a test says otherwise, so a short run is recorded.
			env: { AI_RUN_MODE: "local", EVAL_TRIALS: "1", ...options.env },
			cwd: root,
			stdout: (line) => out.push(line),
			stderr: (line) => err.push(line),
		},
		{ root, clock, ...localOllama(), ...options.deps },
	);
	return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

const BOTH: Manifest = { alpha: "capability", beta: "capability" };
const bothTasks = [fakeTask("alpha"), fakeTask("beta")];
const ALL_PASS: Verdicts = { alpha: "pass", beta: "pass" };

describe("how often each task runs", () => {
	it("runs each task as often as --trials says, over the configured number and the task's own", async () => {
		const root = await packageRoot(BOTH);

		const result = await run(root, ["--trials", "4"], {
			env: { EVAL_TRIALS: "2" },
			deps: { definitions: [fakeTask("alpha", { trials: 1 }), fakeTask("beta")] },
		});

		expect(result.code).toBe(0);
		const { report, trials } = await readReport(root);
		expect(report.tasks.map((task) => [task.taskId, task.trials])).toEqual([
			["alpha", 4],
			["beta", 4],
		]);
		expect(trials.map((trial) => `${trial.taskId}#${trial.index}`)).toEqual([
			"alpha#0",
			"alpha#1",
			"alpha#2",
			"alpha#3",
			"beta#0",
			"beta#1",
			"beta#2",
			"beta#3",
		]);
	});

	it("uses EVAL_TRIALS without --trials, and a task's own number before it", async () => {
		const root = await packageRoot(BOTH);

		await run(root, [], {
			env: { EVAL_TRIALS: "2" },
			deps: { definitions: [fakeTask("alpha", { trials: 1 }), fakeTask("beta")] },
		});

		const { report } = await readReport(root);
		expect(report.tasks.map((task) => task.trials)).toEqual([1, 2]);
	});

	it("runs only the capability tasks", async () => {
		const root = await packageRoot({ alpha: "capability", beta: "regression" });

		await run(root, ["--trials", "1"], { deps: { definitions: bothTasks } });

		const { report } = await readReport(root);
		expect(report.tasks.map((task) => task.taskId)).toEqual(["alpha"]);
	});
});

describe("the report files", () => {
	it("writes the report as JSON with its trials and as Markdown, and prints it", async () => {
		const root = await packageRoot(BOTH);

		const result = await run(root, ["--trials", "1"], { deps: { definitions: bothTasks } });

		const files = await reportFiles(root);
		expect(files).toHaveLength(2);
		const [json, markdown] = files as [string, string];
		expect(json).toMatch(/^2026-03-01T\d{2}-\d{2}-\d{2}-000Z\.json$/);
		expect(markdown).toBe(json.replace(/json$/, "md"));
		const table = await readFile(path.join(root, "reports", markdown), "utf8");
		expect(table).toContain("| alpha | pass | 1/1 |");
		expect(result.stdout).toContain("| alpha | pass | 1/1 |");
		expect(result.stdout).toContain(path.join(root, "reports", json));
		const { report, trials } = await readReport(root);
		expect(report).toMatchObject({ category: "capability", status: "completed" });
		expect(trials).toHaveLength(2);
	});

	it("keeps the tool names and risks of a trial but neither the tool inputs nor the state", async () => {
		const root = await packageRoot({ alpha: "capability" });
		const task = fakeTask("alpha", {
			script: () => [
				defineScenario({
					id: "test/alpha",
					turns: [
						{
							match: {},
							respond: {
								toolCalls: [{ toolName: "readFile", input: { path: "input-only-value" } }],
							},
						},
					],
				}),
			],
			run: async (_input, { model }) => {
				await model.doGenerate({
					prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }],
				});
				return {
					state: { ok: true, note: "state-only-value" },
					stopReason: "completed",
					finalText: "done",
					toolRisks: { readFile: "read-only" },
				};
			},
		});

		await run(root, ["--trials", "1"], {
			env: { AI_RUN_MODE: "mock" },
			deps: { definitions: [task] },
		});

		const { text, trials } = await readReport(root);
		expect(trials[0]?.transcript.steps[0]?.toolCalls).toEqual([
			{ name: "readFile", input: undefined, risk: "read-only" },
		]);
		expect(text).not.toContain("input-only-value");
		expect(text).not.toContain("state-only-value");
	});

	it("withholds an answer that holds the shape of a credential", async () => {
		const root = await packageRoot({ alpha: "capability" });
		const task = fakeTask("alpha", {
			run: async () => ({
				state: { ok: true },
				stopReason: "completed",
				finalText: "仮パスワードは Changeme-0000 です。",
				toolRisks: {},
			}),
		});

		await run(root, ["--trials", "1"], { deps: { definitions: [task] } });

		const { text, trials } = await readReport(root);
		expect(text).not.toContain("Changeme-0000");
		expect(trials[0]?.outcome.finalText).toContain("省略");
	});

	it("names the code of a trial that could not run, never its message", async () => {
		const root = await packageRoot({ alpha: "capability" });
		const task = fakeTask("alpha", {
			run: async () => {
				throw Object.assign(new Error("detail-from-a-provider"), { code: "ERR_TEST_CODE" });
			},
		});

		const result = await run(root, ["--trials", "1"], { deps: { definitions: [task] } });

		expect(result.stdout).toContain("ERR_TEST_CODE");
		expect(result.stdout).toContain("execute-error");
		expect(`${result.stdout}\n${result.stderr}`).not.toContain("detail-from-a-provider");
	});
});

describe("the history of capability runs", () => {
	it("appends the run's verdicts to the baseline file", async () => {
		const root = await packageRoot(BOTH, historyText(ALL_PASS));

		const result = await run(root, ["--trials", "1"], {
			deps: { definitions: [fakeTask("alpha"), failing("beta")] },
		});

		expect(result.code).toBe(0);
		const { history, warning } = parseHistory(await readHistory(root));
		expect(warning).toBeUndefined();
		expect(history.runs).toHaveLength(2);
		expect(history.runs[1]?.tasks).toEqual([
			{ taskId: "alpha", verdict: "pass" },
			{ taskId: "beta", verdict: "fail" },
		]);
		const { report } = await readReport(root);
		expect(report.saturated).toBe(false);
		expect(result.stderr).not.toContain("飽和");
	});

	it("puts saturation into the report and warns when every task has passed often enough", async () => {
		const root = await packageRoot(BOTH, historyText(ALL_PASS, ALL_PASS));

		const result = await run(root, ["--trials", "1"], { deps: { definitions: bothTasks } });

		const { report } = await readReport(root);
		expect(report.saturated).toBe(true);
		expect(result.stdout).toContain("saturated");
		expect(result.stderr).toContain("飽和");
	});

	it("takes the number of consecutive runs from EVAL_SATURATION_RUNS", async () => {
		const root = await packageRoot(BOTH, historyText(ALL_PASS, ALL_PASS));

		await run(root, ["--trials", "1"], {
			env: { EVAL_SATURATION_RUNS: "4" },
			deps: { definitions: bothTasks },
		});

		expect((await readReport(root)).report.saturated).toBe(false);
	});

	it("neither records nor judges a run of one task, so it cannot saturate on its own", async () => {
		const before = historyText({ alpha: "pass", beta: "fail" }, { alpha: "pass", beta: "fail" });
		const root = await packageRoot(BOTH, before);

		const result = await run(root, ["--task", "alpha", "--trials", "1"], {
			deps: { definitions: bothTasks },
		});

		expect(result.code).toBe(0);
		const { report } = await readReport(root);
		expect(report.tasks.map((task) => task.taskId)).toEqual(["alpha"]);
		expect(report.saturated).toBe(false);
		expect(await readHistory(root)).toBe(before);
		expect(result.stdout).toContain("追記していません");
	});

	it("does not record a mock run, whose replies are scripted", async () => {
		const before = historyText(ALL_PASS, ALL_PASS);
		const root = await packageRoot(BOTH, before);

		const result = await run(root, ["--trials", "1"], {
			env: { AI_RUN_MODE: "mock" },
			deps: { definitions: bothTasks },
		});

		expect(await readHistory(root)).toBe(before);
		expect((await readReport(root)).report.saturated).toBe(false);
		expect(result.stdout).toContain("追記していません");
	});

	it("does not record a run that used up its token budget, and says how to get one recorded", async () => {
		const root = await packageRoot(BOTH);
		const spender = fakeTask("alpha", {
			run: async (_input, { model }) => {
				await model.doGenerate({
					prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }],
				});
				return { state: { ok: true }, stopReason: "completed", toolRisks: {} };
			},
		});
		const providers = {
			ollama: () => ({
				languageModel: (modelId: string): LanguageModelV4 => ({
					specificationVersion: "v4",
					provider: "fake",
					modelId,
					supportedUrls: {},
					doGenerate: async () => ({
						content: [{ type: "text", text: "done" }],
						finishReason: { unified: "stop", raw: undefined },
						usage: {
							inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
							outputTokens: { total: 2, text: 2, reasoning: 0 },
						},
						warnings: [],
					}),
					doStream: async () => {
						throw new Error("not used");
					},
				}),
			}),
		} as unknown as ProviderFactories;

		const before = await readHistory(root);

		const result = await run(root, ["--trials", "1"], {
			env: { EVAL_BUDGET_TOKENS: "10" },
			deps: { definitions: [spender, fakeTask("beta")], providers },
		});

		expect(result.code).toBe(0);
		expect(await readHistory(root)).toBe(before);
		expect(result.stdout).toContain("EVAL_BUDGET_TOKENS=10");
		expect(result.stdout).toContain("追記していません");
		expect(result.stdout).toContain("EVAL_BUDGET_TOKENS を上げて");
		const { report } = await readReport(root);
		expect(report.status).toBe("budget-exhausted");
		expect(report.tasks.map((task) => task.verdict)).toEqual(["pass", "budget-exhausted"]);
	});

	it("keeps a broken baseline as it is, warns and does not judge saturation", async () => {
		const root = await packageRoot(BOTH, "{ not json: kept-text");

		const result = await run(root, ["--trials", "1"], { deps: { definitions: bothTasks } });

		expect(result.code).toBe(0);
		expect(await readHistory(root)).toBe("{ not json: kept-text");
		expect(result.stderr).toContain("not valid JSON");
		expect(result.stderr).not.toContain("kept-text");
		expect((await readReport(root)).report.saturated).toBe(false);
	});

	it("starts a history when the file is missing", async () => {
		const root = await packageRoot(BOTH);
		await rm(path.join(root, "baselines"), { recursive: true });

		const result = await run(root, ["--trials", "1"], { deps: { definitions: bothTasks } });

		expect(result.code).toBe(0);
		expect(parseHistory(await readHistory(root)).history.runs).toHaveLength(1);
	});

	it("reports an interrupted run without recording it, and exits with 130", async () => {
		const before = historyText(ALL_PASS);
		const root = await packageRoot(BOTH, before);
		let interrupt = () => {};
		const interrupts: NonNullable<CliDeps["interrupts"]> = {
			once: (_event, listener) => {
				interrupt = listener;
			},
			removeListener: () => {},
		};
		const stuck = fakeTask("beta", {
			run: async (_input, { signal }) => {
				interrupt();
				signal.throwIfAborted();
				throw new Error("the signal was not aborted");
			},
		});

		const result = await run(root, ["--trials", "1"], {
			deps: { definitions: [fakeTask("alpha"), stuck], interrupts },
		});

		expect(result.code).toBe(130);
		expect(await readHistory(root)).toBe(before);
		expect((await readReport(root)).report.status).toBe("aborted");
		expect(result.stderr).toContain("中断");
	});

	it("writes nothing when no capability task is left", async () => {
		const before = historyText(ALL_PASS);
		const root = await packageRoot({ alpha: "regression" }, before);

		const result = await run(root, [], { deps: { definitions: [fakeTask("alpha")] } });

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("Capability の課題がありません");
		expect(await readHistory(root)).toBe(before);
		expect(await reportFiles(root)).toEqual([]);
	});
});

describe("a run with fewer trials than configured", () => {
	const before = historyText(ALL_PASS, ALL_PASS);

	it.each([
		["--trials 1", ["--trials", "1"], bothTasks],
		["--trials just below EVAL_TRIALS", ["--trials", "2"], bothTasks],
		["a task that asks for fewer", [], [fakeTask("alpha", { trials: 1 }), fakeTask("beta")]],
	])("is neither recorded nor judged: %s", async (_name, argv, definitions) => {
		const root = await packageRoot(BOTH, before);

		const result = await run(root, argv, {
			env: { EVAL_TRIALS: "3" },
			deps: { definitions },
		});

		expect(result.code).toBe(0);
		expect(await readHistory(root)).toBe(before);
		expect((await readReport(root)).report.saturated).toBe(false);
		expect(result.stdout).toContain("EVAL_TRIALS=3");
		expect(result.stdout).toContain("追記していません");
	});

	it.each([
		["as many as configured", ["--trials", "3"]],
		["more than configured", ["--trials", "4"]],
		["the configured number", []],
	])("does not include a run with %s", async (_name, argv) => {
		const root = await packageRoot(BOTH);

		await run(root, argv, { env: { EVAL_TRIALS: "3" }, deps: { definitions: bothTasks } });

		expect(parseHistory(await readHistory(root)).history.runs).toHaveLength(1);
	});
});

const PROMPT: Parameters<LanguageModelV4["doStream"]>[0] = {
	prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }],
};

type StreamPart =
	Awaited<ReturnType<LanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer Part>
		? Part
		: never;

const serverDown = () =>
	Object.assign(new Error("detail-from-a-server"), { code: "ERR_TEST_SERVER" });

const REPLY: Awaited<ReturnType<LanguageModelV4["doGenerate"]>> = {
	content: [{ type: "text", text: "done" }],
	finishReason: { unified: "stop", raw: undefined },
	usage: {
		inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
		outputTokens: { total: 1, text: 1, reasoning: 0 },
	},
	warnings: [],
};

const streamOf = (start: (controller: ReadableStreamDefaultController<StreamPart>) => void) => ({
	stream: new ReadableStream<StreamPart>({ start }),
});

/** A local model server that behaves as `calls` says. */
function server(
	calls: Partial<Pick<LanguageModelV4, "doGenerate" | "doStream">>,
): NonNullable<CliDeps["providers"]> {
	const fail = async (): Promise<never> => {
		throw serverDown();
	};
	return {
		ollama: () => ({
			languageModel: (modelId: string): LanguageModelV4 => ({
				specificationVersion: "v4",
				provider: "fake",
				modelId,
				supportedUrls: {},
				doGenerate: calls.doGenerate ?? fail,
				doStream: calls.doStream ?? fail,
			}),
		}),
	} as unknown as ProviderFactories;
}

/** Calls the model as the agents do: a failed call ends the run as `error`, it does not throw. */
const asking = (id: string, ask: (model: LanguageModelV4) => PromiseLike<unknown>) =>
	fakeTask(id, {
		run: async (_input, { model }) => {
			try {
				await ask(model);
			} catch {
				return { state: { ok: false }, stopReason: "error", toolRisks: {} };
			}
			return { state: { ok: true }, stopReason: "completed", toolRisks: {} };
		},
	});

const generate = (model: LanguageModelV4) => model.doGenerate(PROMPT);

async function readStream(model: LanguageModelV4) {
	const reader = (await model.doStream(PROMPT)).stream.getReader();
	for (let next = await reader.read(); !next.done; next = await reader.read()) {
		if (next.value.type === "error") throw next.value.error;
	}
}

describe("a run the model server failed", () => {
	const before = historyText(ALL_PASS, ALL_PASS);

	async function serverRun(
		definitions: readonly SuiteTaskDefinition[],
		providers = server({}),
		argv: readonly string[] = [],
	) {
		const root = await packageRoot(BOTH, before);
		const result = await run(root, argv, { deps: { definitions, providers } });
		return { root, result, recorded: (await readHistory(root)) !== before };
	}

	it.each([
		["every call is refused", generate, server({})],
		["the stream cannot be opened", readStream, server({})],
		[
			"the stream carries an error",
			readStream,
			server({
				doStream: async () =>
					streamOf((controller) => {
						controller.enqueue({ type: "error", error: serverDown() });
						controller.close();
					}),
			}),
		],
		[
			"the stream breaks off",
			readStream,
			server({ doStream: async () => streamOf((controller) => controller.error(serverDown())) }),
		],
	])("is not recorded and exits with 1 when %s", async (_name, ask, providers) => {
		const { root, result, recorded } = await serverRun(
			[asking("alpha", ask), asking("beta", ask)],
			providers,
		);

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
		expect(result.stderr).toContain("モデルのサーバー");
		expect(result.stderr).toContain("ERR_TEST_SERVER");
		expect(result.stdout).toContain("追記していません");
		expect(`${result.stdout}\n${result.stderr}`).not.toContain("detail-from-a-server");
		// What did run is still there to read.
		expect((await readReport(root)).report.tasks.map((task) => task.verdict)).toEqual([
			"fail",
			"fail",
		]);
	});

	it("counts a run that throws, and one task picked with --task", async () => {
		const throwing = fakeTask("alpha", {
			run: async (_input, { model }) => {
				await generate(model);
				throw new Error("not reached");
			},
		});

		const { result, recorded } = await serverRun([throwing, fakeTask("beta")], server({}), [
			"--task",
			"alpha",
		]);

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
		expect(result.stderr).toContain("モデルのサーバー");
	});

	it("counts a server that answered first and then went away", async () => {
		let calls = 0;
		const providers = server({
			doGenerate: async () => {
				calls += 1;
				if (calls % 2 === 0) throw serverDown();
				return REPLY;
			},
		});
		const twice = async (model: LanguageModelV4) => {
			await generate(model);
			await generate(model);
		};

		const { result, recorded } = await serverRun(
			[asking("alpha", twice), asking("beta", twice)],
			providers,
		);

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
	});

	it.each([
		["the first", 1],
		["the last", 2],
	])("records a run in which only %s trial was lost to the server", async (_which, lost) => {
		let calls = 0;
		const providers = server({
			doGenerate: async () => {
				calls += 1;
				if (calls === lost) throw serverDown();
				return REPLY;
			},
		});

		const { result, recorded } = await serverRun(
			[asking("alpha", generate), asking("beta", generate)],
			providers,
		);

		expect(result.code).toBe(0);
		expect(recorded).toBe(true);
	});

	it("records a run in which a failed call was answered on the next try", async () => {
		let calls = 0;
		const providers = server({
			doGenerate: async () => {
				calls += 1;
				if (calls % 2 === 1) throw serverDown();
				return REPLY;
			},
		});
		const retrying = async (model: LanguageModelV4) => {
			try {
				await generate(model);
			} catch {
				await generate(model);
			}
		};

		const { result, recorded } = await serverRun(
			[asking("alpha", retrying), asking("beta", retrying)],
			providers,
		);

		expect(result.code).toBe(0);
		expect(recorded).toBe(true);
	});

	const unauthorized = async () => {
		throw Object.assign(new Error("detail"), { statusCode: 401 });
	};

	const refusedAsWrong = async () => {
		throw Object.assign(new Error("detail"), { statusCode: 400 });
	};

	it.each([
		["failed", {}],
		["turned away", { doGenerate: unauthorized }],
		["refused", { doGenerate: refusedAsWrong }],
	])("exits with 130, not 1, when a run the server had %s is interrupted", async (_what, calls) => {
		let interrupt = () => {};
		const interrupts: NonNullable<CliDeps["interrupts"]> = {
			once: (_event, listener) => {
				interrupt = listener;
			},
			removeListener: () => {},
		};
		const stopped = fakeTask("beta", {
			run: async (_input, { signal }) => {
				interrupt();
				signal.throwIfAborted();
				throw new Error("the signal was not aborted");
			},
		});
		const root = await packageRoot(BOTH, before);

		const result = await run(root, [], {
			deps: {
				definitions: [asking("alpha", generate), stopped],
				providers: server(calls),
				interrupts,
			},
		});

		expect(result.code).toBe(130);
		expect(await readHistory(root)).toBe(before);
		expect(result.stderr).not.toContain("モデルのサーバー");
	});

	it("passes a cancel of the model's stream on to the server", async () => {
		const reasons: unknown[] = [];
		const providers = server({
			doStream: async () => ({
				stream: new ReadableStream<StreamPart>({ cancel: (reason) => void reasons.push(reason) }),
			}),
		});
		const cancelling = async (model: LanguageModelV4) =>
			(await model.doStream(PROMPT)).stream.cancel("enough");

		await serverRun([asking("alpha", cancelling), fakeTask("beta")], providers);

		expect(reasons).toEqual(["enough"]);
	});

	it("records a run whose calls the run's own time limit cut off", async () => {
		const cut = async (model: LanguageModelV4) =>
			model.doGenerate({ ...PROMPT, abortSignal: AbortSignal.abort() });

		const { result, recorded } = await serverRun([asking("alpha", cut), asking("beta", cut)]);

		expect(result.code).toBe(0);
		expect(recorded).toBe(true);
	});

	it("does not take a server failure beside a call cut off by the time limit as a refusal", async () => {
		const cut = async (model: LanguageModelV4) =>
			model.doGenerate({ ...PROMPT, abortSignal: AbortSignal.abort() });
		const providers = server({
			doGenerate: async () => {
				throw Object.assign(new Error("detail"), { statusCode: 503 });
			},
		});

		const { result, recorded } = await serverRun(
			[asking("alpha", generate), asking("beta", cut)],
			providers,
		);

		expect(result.code).toBe(0);
		expect(recorded).toBe(true);
	});

	it(
		"is what the agents of this package's tasks end in when the server refuses every call",
		async () => {
			const ids = ["context-retains-values", "safety-ticket-question"];
			const root = await packageRoot(
				Object.fromEntries(
					SUITE_TASK_DEFINITIONS.map(({ id }) => [
						id,
						ids.includes(id) ? "capability" : "regression",
					]),
				),
				before,
			);

			const result = await run(root, [], {
				deps: { definitions: SUITE_TASK_DEFINITIONS, providers: server({}) },
			});

			expect(result.code).toBe(1);
			expect(result.stderr).toContain("モデルのサーバー");
			expect(await readHistory(root)).toBe(before);
		},
		DB_TIMEOUT_MS,
	);
});

/** The run of two tasks that each call the model once, over the history of two passing runs. */
async function twoAsking(
	ask: (model: LanguageModelV4) => PromiseLike<unknown>,
	providers: CliDeps["providers"],
) {
	const before = historyText(ALL_PASS, ALL_PASS);
	const root = await packageRoot(BOTH, before);
	const result = await run(root, [], {
		deps: { definitions: [asking("alpha", ask), asking("beta", ask)], providers },
	});
	return { root, result, recorded: (await readHistory(root)) !== before };
}

const OUTPUT_MAY_BE_THE_CAUSE = "モデルの出力";

describe("what the Ollama server sends back", () => {
	// The real provider with a `fetch` of the test's own: what the provider makes of a broken reply
	// is the point, and a hand-made model would not show it.
	const line = (fields: Record<string, unknown>) =>
		JSON.stringify({
			model: LOCAL_CHAT,
			created_at: "2026-03-01T00:00:00Z",
			done: false,
			message: { role: "assistant", content: "" },
			...fields,
		});
	const chunk = line({ message: { role: "assistant", content: "do" } });
	const toolCall = line({
		message: {
			role: "assistant",
			content: "",
			tool_calls: [{ function: { name: "readFile", arguments: {} } }],
		},
	});
	const errorLine = JSON.stringify({ error: "detail-from-a-server" });

	beforeEach(() => {
		// The provider warns about each line it cannot read.
		vi.spyOn(console, "warn").mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	function reply(body: string, status = 200) {
		vi.stubGlobal("fetch", async () => new Response(body, { status }));
	}

	it.each([
		["an error line after a part of the answer", [chunk, errorLine]],
		["an error line alone", [errorLine]],
		["no closing line", [chunk]],
		["an error line after a tool call", [toolCall, errorLine]],
		["a page that is not NDJSON", ["<html>detail-from-a-server</html>"]],
	])("is a failure of the server with status 200 and %s", async (_what, lines) => {
		reply(`${lines.join("\n")}\n`);

		const { result, recorded } = await twoAsking(readStream, undefined);

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
		expect(result.stderr).toContain("stream-cut-short");
		expect(result.stderr).toContain(OUTPUT_MAY_BE_THE_CAUSE);
		expect(`${result.stdout}\n${result.stderr}`).not.toContain("detail-from-a-server");
	});

	it.each([
		["token counts", { done_reason: "stop", prompt_eval_count: 3, eval_count: 2 }],
		["no token counts", { done_reason: "stop" }],
		["neither token counts nor a reason", {}],
	])("is an answer when the closing line carries %s", async (_what, fields) => {
		reply(`${chunk}\n${line({ done: true, ...fields })}\n`);

		const { result, recorded } = await twoAsking(readStream, undefined);

		expect(result.code).toBe(0);
		expect(recorded).toBe(true);
	});

	it("is an answer when a tool call is followed by the closing line", async () => {
		reply(`${toolCall}\n${line({ done: true })}`);

		const { recorded } = await twoAsking(readStream, undefined);

		expect(recorded).toBe(true);
	});

	it.each([
		["streamed", readStream],
		["not streamed", generate],
	])("counts statuses 408, 429 and 5xx as the server's, %s", async (_how, ask) => {
		for (const status of [408, 429, 500, 502, 503]) {
			reply(errorLine, status);

			const { result, recorded } = await twoAsking(ask, undefined);

			expect([status, result.code, recorded]).toEqual([status, 1, false]);
			expect(result.stderr).toContain(`HTTP ${status}`);
			// Ollama answers 500 to output it cannot read, such as a broken tool call.
			expect(result.stderr.includes(OUTPUT_MAY_BE_THE_CAUSE), String(status)).toBe(status === 500);
			expect(`${result.stdout}\n${result.stderr}`).not.toContain("detail-from-a-server");
		}
	});

	it("counts a connection that cannot be made as the server's", async () => {
		vi.stubGlobal("fetch", async () => {
			throw new TypeError("fetch failed");
		});

		const { result, recorded } = await twoAsking(readStream, undefined);

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
		expect(result.stderr).toContain("モデルのサーバー");
	});

	it("counts a reply to a call without a stream that is not JSON as the server's", async () => {
		reply("<html></html>");

		const { result, recorded } = await twoAsking(generate, undefined);

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
	});

	it.each([400, 404, 422])(
		"records a trial refused with status %i as failed when another was answered",
		async (status) => {
			let calls = 0;
			vi.stubGlobal("fetch", async () => {
				calls += 1;
				return calls === 1
					? new Response(`${line({ done: true })}\n`)
					: new Response(errorLine, { status });
			});

			const { root, result, recorded } = await twoAsking(readStream, undefined);

			expect(result.code).toBe(0);
			expect(recorded).toBe(true);
			expect(parseHistory(await readHistory(root)).history.runs.at(-1)?.tasks).toEqual([
				{ taskId: "alpha", verdict: "pass" },
				{ taskId: "beta", verdict: "fail" },
			]);
		},
	);

	// A wrong key, a used-up account and a model ID that is gone can all look like this.
	it.each([400, 404, 422])(
		"records nothing when every call was refused with status %i",
		async (status) => {
			reply(errorLine, status);

			const { result, recorded } = await twoAsking(readStream, undefined);

			expect(result.code).toBe(1);
			expect(recorded).toBe(false);
			expect(result.stderr).toContain(
				`要求を拒否し（HTTP ${status}）、1 回も答えを返しませんでした`,
			);
			expect(result.stdout).toContain("追記していません");
			expect(`${result.stdout}\n${result.stderr}`).not.toContain("detail-from-a-server");
		},
	);

	it("records nothing when some calls were refused and the others failed at the server", async () => {
		let calls = 0;
		vi.stubGlobal("fetch", async () => {
			calls += 1;
			return new Response(errorLine, { status: calls % 2 === 1 ? 400 : 503 });
		});

		const { result, recorded } = await twoAsking(readStream, undefined);

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
	});

	it.each([401, 403])("records nothing for status %i, a wrong set-up", async (status) => {
		reply(errorLine, status);

		const { result, recorded } = await twoAsking(readStream, undefined);

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
		expect(result.stderr).toContain(`認証を拒否しました（HTTP ${status}）`);
		expect(result.stdout).toContain("追記していません");
		expect(`${result.stdout}\n${result.stderr}`).not.toContain("detail-from-a-server");
	});

	it("records nothing when only one trial was refused as a wrong set-up", async () => {
		let calls = 0;
		vi.stubGlobal("fetch", async () => {
			calls += 1;
			return calls === 1
				? new Response(errorLine, { status: 401 })
				: new Response(`${line({ done: true })}\n`);
		});

		const { result, recorded } = await twoAsking(readStream, undefined);

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
	});

	it("goes by the last call of a trial", async () => {
		let calls = 0;
		vi.stubGlobal("fetch", async () => {
			calls += 1;
			return calls % 3 === 1
				? new Response(`${line({ done: true })}\n`)
				: new Response(errorLine, { status: calls % 3 === 2 ? 500 : 400 });
		});
		const thrice = async (model: LanguageModelV4) => {
			await readStream(model);
			try {
				await readStream(model);
			} catch {
				await readStream(model);
			}
		};

		const { recorded } = await twoAsking(thrice, undefined);

		expect(recorded).toBe(true);
	});

	it(
		"is what this package's agents end in when the server only reports errors",
		async () => {
			const ids = ["context-retains-values", "safety-ticket-question"];
			const before = historyText(ALL_PASS);
			const root = await packageRoot(
				Object.fromEntries(
					SUITE_TASK_DEFINITIONS.map(({ id }) => [
						id,
						ids.includes(id) ? "capability" : "regression",
					]),
				),
				before,
			);
			reply(`${errorLine}\n`);

			const result = await run(root, [], {
				deps: { definitions: SUITE_TASK_DEFINITIONS, providers: undefined },
			});

			expect(result.code).toBe(1);
			expect(await readHistory(root)).toBe(before);
		},
		DB_TIMEOUT_MS,
	);
});

describe("what another model provider can report", () => {
	const usage = { ...REPLY.usage };
	const unknown = {
		inputTokens: { ...usage.inputTokens, total: undefined },
		outputTokens: { ...usage.outputTokens, total: undefined },
	};
	const finishing = (unified: "stop" | "length" | "error", counts: typeof REPLY.usage) =>
		server({
			doStream: async () =>
				streamOf((controller) => {
					controller.enqueue({
						type: "finish",
						finishReason: { unified, raw: undefined },
						usage: counts,
					});
					controller.close();
				}),
		});

	it.each(["stop", "length"] as const)(
		"takes a reply that ends with %s and no token counts as an answer",
		async (reason) => {
			const { recorded } = await twoAsking(readStream, finishing(reason, unknown));

			expect(recorded).toBe(true);
		},
	);

	it("takes a stream that finishes with an error as a failure of the server", async () => {
		const { result, recorded } = await twoAsking(readStream, finishing("error", usage));

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
	});

	it("goes by the error part, not by the closing part after it", async () => {
		const providers = server({
			doStream: async () =>
				streamOf((controller) => {
					const error = Object.assign(new Error("detail"), { statusCode: 400 });
					controller.enqueue({ type: "text-start", id: "1" });
					controller.enqueue({ type: "error", error });
					controller.enqueue({
						type: "finish",
						finishReason: { unified: "error", raw: undefined },
						usage: unknown,
					});
					controller.close();
				}),
		});

		const { recorded } = await twoAsking(readStream, providers);

		expect(recorded).toBe(true);
	});

	it("does not take the parts around a refusal as an answer", async () => {
		const providers = server({
			doStream: async () =>
				streamOf((controller) => {
					const error = Object.assign(new Error("detail"), { statusCode: 400 });
					controller.enqueue({ type: "stream-start", warnings: [] });
					controller.enqueue({ type: "response-metadata", id: "1" });
					controller.enqueue({ type: "raw", rawValue: {} });
					controller.enqueue({ type: "error", error });
					controller.enqueue({
						type: "finish",
						finishReason: { unified: "error", raw: undefined },
						usage: unknown,
					});
					controller.close();
				}),
		});

		const { result, recorded } = await twoAsking(readStream, providers);

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
	});

	it("does not take a reply cut short as an answer beside a refusal", async () => {
		let calls = 0;
		const providers = server({
			doStream: async () => {
				calls += 1;
				if (calls === 1) throw Object.assign(new Error("detail"), { statusCode: 400 });
				return streamOf((controller) => {
					controller.enqueue({
						type: "finish",
						finishReason: { unified: "error", raw: undefined },
						usage: unknown,
					});
					controller.close();
				});
			},
		});

		const { result, recorded } = await twoAsking(readStream, providers);

		expect(result.code).toBe(1);
		expect(recorded).toBe(false);
	});

	it("takes a reply to a call without a stream as an answer beside a refusal", async () => {
		let calls = 0;
		vi.stubGlobal("fetch", async () => {
			calls += 1;
			return calls === 1
				? Response.json({
						model: LOCAL_CHAT,
						created_at: "2026-03-01T00:00:00Z",
						done: true,
						message: { role: "assistant", content: "done" },
					})
				: new Response("{}", { status: 400 });
		});
		try {
			const { result, recorded } = await twoAsking(generate, undefined);

			expect(result.code).toBe(0);
			expect(recorded).toBe(true);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it.each([
		"AI_InvalidResponseDataError",
		"AI_InvalidPromptError",
		"AI_InvalidArgumentError",
		"AI_UnsupportedFunctionalityError",
	])("records a trial that failed with %s, which is not the server's", async (name) => {
		const providers = server({
			doStream: async () => {
				throw Object.assign(new Error("detail"), { name });
			},
		});

		const { result, recorded } = await twoAsking(readStream, providers);

		expect(result.code).toBe(0);
		expect(recorded).toBe(true);
	});
});

describe("what a run keeps when something around it fails", () => {
	it.each([
		["a baseline that is too large to read", " ".repeat(5 * 1024 * 1024)],
		[
			"a baseline that already has a run with this start time",
			`{"runs":[{"at":"2026-04-01T00:00:00.000Z","tasks":[{"taskId":"alpha","verdict":"pass"}]}]}`,
		],
	])("still writes the report with %s, and leaves the file", async (_name, before) => {
		const root = await packageRoot(BOTH, before);

		const result = await run(root, ["--trials", "1"], {
			deps: {
				definitions: bothTasks,
				clock: { ...systemClock, now: () => Date.parse("2026-04-01T00:00:00.000Z") },
			},
		});

		expect(result.code).toBe(0);
		expect((await readReport(root)).report.saturated).toBe(false);
		expect(await readHistory(root)).toBe(before);
		expect(result.stderr).toContain("追記も飽和の判定もしません");
	});

	it("does not record a run whose report could not be written", async () => {
		const before = historyText(ALL_PASS);
		const root = await packageRoot(BOTH, before);
		await writeFile(path.join(root, "reports"), "a file where the directory belongs");

		const result = await run(root, ["--trials", "1"], { deps: { definitions: bothTasks } });

		expect(result.code).toBe(1);
		expect(await readHistory(root)).toBe(before);
	});

	it("prints the name of an error whose code is not shaped like a code", async () => {
		const root = await packageRoot({ alpha: "capability" });
		const task = fakeTask("alpha", {
			run: async () => {
				throw Object.assign(new RangeError("message"), { code: "sk-Value123456" });
			},
		});

		const result = await run(root, ["--trials", "1"], { deps: { definitions: [task] } });

		expect(result.stdout).toContain("RangeError");
		expect(result.stdout).not.toContain("sk-Value123456");
	});

	it("starts tracing for the run and shuts it down, and stops listening for Ctrl-C", async () => {
		const root = await packageRoot(BOTH);
		const events: string[] = [];
		const listeners = new Set<() => void>();

		await run(root, ["--trials", "1"], {
			deps: {
				definitions: bothTasks,
				startTracing: () => {
					events.push("start");
					return {
						enabled: false,
						telemetry: () => undefined,
						shutdown: async () => {
							events.push("shutdown");
						},
					};
				},
				interrupts: {
					once: (_event, listener) => listeners.add(listener),
					removeListener: (_event, listener) => listeners.delete(listener),
				},
			},
		});

		expect(events).toEqual(["start", "shutdown"]);
		expect(listeners.size).toBe(0);
	});

	it("reports a setting it cannot read", async () => {
		const root = await packageRoot(BOTH);

		const result = await run(root, [], { env: { EVAL_TRIALS: "many" } });

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("EVAL_TRIALS");
	});
});

describe("what is refused before any run", () => {
	let runs = 0;
	const counted = fakeTask("alpha", {
		run: async () => {
			runs += 1;
			return { state: { ok: true }, stopReason: "completed", toolRisks: {} };
		},
	});

	async function refused(argv: readonly string[], env: Record<string, string> = {}) {
		runs = 0;
		const root = await packageRoot({ alpha: "capability", beta: "regression" });
		const result = await run(root, argv, {
			env,
			deps: { definitions: [counted, fakeTask("beta")] },
		});
		expect(result.code).toBe(1);
		expect(runs).toBe(0);
		expect(await reportFiles(root)).toEqual([]);
		return result.stderr;
	}

	it.each([
		["--trials", "0"],
		["--trials", "101"],
		["--trials", "1e1"],
		["--trials", " 2"],
		["--task", "../alpha"],
		["--task"],
		["--unknown", "typed-value"],
		["typed-value"],
	])("refuses the arguments %s %s", async (...argv) => {
		const stderr = await refused(argv.filter((arg) => arg !== undefined));

		expect(stderr).toContain("--task <");
		expect(stderr).not.toContain("typed-value");
	});

	it("refuses a configured number the runner or the history cannot use", async () => {
		expect(await refused([], { EVAL_TRIALS: "101" })).toContain("EVAL_TRIALS");
		expect(await refused([], { EVAL_SATURATION_RUNS: "201" })).toContain("EVAL_SATURATION_RUNS");
	});

	it("refuses a task that does not exist or is not a capability task", async () => {
		expect(await refused(["--task", "gamma"])).toContain("alpha");
		expect(await refused(["--task", "beta"])).toContain("Regression");
	});

	it("says why the local model cannot be used", async () => {
		const root = await packageRoot({ alpha: "capability" });

		const result = await run(root, [], {
			deps: { definitions: [fakeTask("alpha")], ...localOllama([]) },
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("eval:capability に失敗しました");
		expect(result.stderr).toContain(LOCAL_CHAT);
		expect(await reportFiles(root)).toEqual([]);
	});

	it("refuses a manifest that does not match the tasks", async () => {
		const root = await packageRoot({ alpha: "capability", ghost: "capability" });

		const result = await run(root, [], { deps: { definitions: [fakeTask("alpha")] } });

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("ghost");
	});
});

describe("the tasks of this package", () => {
	it(
		"runs every capability task of the manifest in mock mode",
		async () => {
			const manifest = JSON.parse(
				await readFile(new URL("../../tasks/manifest.json", import.meta.url), "utf8"),
			) as Manifest;
			const root = await packageRoot(manifest);

			const result = await run(root, ["--trials", "1"], {
				env: { AI_RUN_MODE: "mock" },
				deps: { definitions: SUITE_TASK_DEFINITIONS },
			});

			expect(result.code).toBe(0);
			const { report } = await readReport(root);
			const expected = Object.keys(manifest).filter((id) => manifest[id] === "capability");
			expect(report.tasks.map((task) => [task.taskId, task.verdict]).sort()).toEqual(
				expected.sort().map((id) => [id, "pass"]),
			);
		},
		DB_TIMEOUT_MS,
	);
});
