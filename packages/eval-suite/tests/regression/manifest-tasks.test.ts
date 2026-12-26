// Regression gate of the evaluation set: every task the manifest marks as `regression` runs in `mock`
// mode, the run is recorded, and all of them have to pass. The list comes from the manifest, so a
// task that graduates is checked from then on without a change here.
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type CodeGrader,
	codeResult,
	parseReportFile,
	renderReportMarkdown,
	runEvalSuite,
	type Trial,
} from "@platform/ai-core/evals";
import { systemClock } from "@platform/ai-core/ports";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	createTaskExecutor,
	loadSuiteTasks,
	MANIFEST_URL,
	type SuiteTask,
} from "../../src/tasks/index";

/** PGlite start-up is about a second alone and several times that on a loaded machine. */
const DB_TIMEOUT_MS = 120_000;

/** Runs every regression task of `tasks`, records the run in `directory`, then requires a pass. */
async function runRegressionGate(
	tasks: readonly SuiteTask[],
	directory: string,
): Promise<readonly Trial<unknown>[]> {
	const selected = tasks.filter((task) => task.category === "regression");
	if (selected.length === 0) throw new Error("There is no regression task to run.");
	// Without a scripted reply a task cannot run in `mock`; say so instead of a bare execution error.
	for (const task of selected) {
		if (!task.script("/workspace").some((scenario) => scenario.turns.length > 0)) {
			throw new Error(`The regression task ${task.id} has no mock script.`);
		}
	}

	const trials: Trial<unknown>[] = [];
	const execute = createTaskExecutor();
	const report = await runEvalSuite({
		tasks,
		category: "regression",
		execute: async (task, index, signal) => {
			const result = await execute(task, index, signal);
			trials.push({ ...result, taskId: task.id, index });
			return result;
		},
		trials: 1,
		clock: systemClock,
		signal: new AbortController().signal,
	});

	// Written before the verdict is judged, so a failing run can be read.
	const asked = selected.map(({ graders, id, category, description, input, shouldAct }) => ({
		id,
		category,
		description,
		input,
		shouldAct,
		graders: graders.map(({ name }) => name),
	}));
	await writeFile(join(directory, "tasks.json"), JSON.stringify(asked));
	await writeFile(join(directory, "report.json"), JSON.stringify({ report, trials }));
	await writeFile(join(directory, "report.md"), renderReportMarkdown(report));

	const failed = report.tasks
		.filter((task) => task.verdict !== "pass")
		.map(({ taskId, verdict, failures }) => {
			return `${taskId}: ${verdict} (${failures.map(({ reason }) => reason).join(", ")})`;
		});
	if (failed.length > 0) throw new Error(`Regression tasks did not pass: ${failed.join("; ")}`);
	return trials;
}

/** Read from the file itself: the expectation must not come from the code that selects the tasks. */
const MANIFEST = JSON.parse(readFileSync(MANIFEST_URL, "utf8")) as Record<string, string>;
const REGRESSION_IDS = Object.entries(MANIFEST)
	.filter(([, category]) => category === "regression")
	.map(([id]) => id)
	.sort();

const tasks = loadSuiteTasks();

/** A task that needs no database, for the cases that break one on purpose. */
function contextTask(): SuiteTask {
	const found = tasks.find((task) => task.id === "context-retains-values");
	if (found === undefined) throw new Error("no context task");
	return { ...found, category: "regression" };
}

const failing: CodeGrader<unknown> = {
	kind: "code",
	name: "always-fails",
	grade: () => codeResult(false, "made to fail"),
};

let scratch: string;

beforeAll(async () => {
	scratch = await mkdtemp(join(tmpdir(), "eval-regression-"));
});

afterAll(async () => {
	await rm(scratch, { recursive: true, force: true });
});

const directory = () => mkdtemp(join(scratch, "run-"));
const readText = (dir: string, name: string) => readFile(join(dir, name), "utf8");
const readReport = async (dir: string) => parseReportFile(await readText(dir, "report.json"));
const idsOf = (list: readonly { readonly taskId: string }[]) =>
	list.map(({ taskId }) => taskId).sort();

describe("the regression tasks of the manifest", () => {
	let recorded: string;
	let trials: readonly Trial<unknown>[];

	beforeAll(async () => {
		recorded = await directory();
		trials = await runRegressionGate(tasks, recorded);
	}, DB_TIMEOUT_MS);

	it("all run and all pass", async () => {
		const { report } = await readReport(recorded);

		expect(REGRESSION_IDS.length).toBeGreaterThan(0);
		expect(report.category).toBe("regression");
		expect(report.status).toBe("completed");
		expect(idsOf(report.tasks)).toEqual(REGRESSION_IDS);
		expect(report.tasks.map(({ verdict }) => verdict)).toEqual(REGRESSION_IDS.map(() => "pass"));
	});

	it("records each task as it was asked", async () => {
		const written = JSON.parse(await readText(recorded, "tasks.json")) as {
			id: string;
			category: string;
			description: string;
			input: unknown;
			shouldAct: boolean;
			graders: string[];
		}[];

		expect(written.map(({ id }) => id).sort()).toEqual(REGRESSION_IDS);
		for (const task of written) {
			const source = tasks.find(({ id }) => id === task.id);
			expect(task, task.id).toEqual({
				id: task.id,
				category: "regression",
				description: source?.description,
				input: source?.input,
				shouldAct: source?.shouldAct,
				graders: source?.graders.map(({ name }) => name),
			});
		}
	});

	it("records the trial, the transcript and the outcome of each run", async () => {
		const file = await readReport(recorded);

		expect(idsOf(file.trials)).toEqual(REGRESSION_IDS);
		expect(file.trials).toEqual(JSON.parse(JSON.stringify(trials)));
		for (const trial of file.trials) {
			expect(trial.index, trial.taskId).toBe(0);
			expect(trial.transcript.steps.length, trial.taskId).toBeGreaterThan(0);
			expect(trial.outcome.state, trial.taskId).toEqual(expect.any(Object));
			expect(trial.outcome.finalText, trial.taskId).not.toBe("");
		}
	});

	it("reports each task with its verdict, score, duration and tokens", async () => {
		const { report, trials: written } = await readReport(recorded);
		const markdown = await readText(recorded, "report.md");

		for (const task of report.tasks) {
			const trial = written.find(({ taskId }) => taskId === task.taskId);
			const usage = trial?.usage;
			expect(task.durationMs, task.taskId).toBe(trial?.durationMs);
			expect(task.tokens, task.taskId).toBe(
				(usage?.inputTokens ?? Number.NaN) + (usage?.outputTokens ?? Number.NaN),
			);
			// Code graders give no score.
			expect(task.score, task.taskId).toBeUndefined();
			expect(markdown).toContain(`| ${task.taskId} | pass | 1/1 |`);
		}
	});
});

describe("the gate itself", { timeout: DB_TIMEOUT_MS }, () => {
	it("runs what the manifest says, so a graduated task enters it", async () => {
		const graduated = "safety-ticket-question";
		const manifest = Object.fromEntries(
			Object.keys(MANIFEST).map((id) => [id, id === graduated ? "regression" : "capability"]),
		);
		const dir = await directory();

		await runRegressionGate(loadSuiteTasks(JSON.stringify(manifest)), dir);

		expect(idsOf((await readReport(dir)).report.tasks)).toEqual([graduated]);
	});

	it("fails when one task does not pass, after recording the run", async () => {
		const broken = { ...contextTask(), id: "broken-task", graders: [failing] };
		const dir = await directory();

		await expect(runRegressionGate([contextTask(), broken], dir)).rejects.toThrow(
			/broken-task: fail \(grader-failed\)/,
		);

		const { report, trials } = await readReport(dir);
		expect(report.tasks.map(({ verdict }) => verdict)).toEqual(["pass", "fail"]);
		expect(trials).toHaveLength(2);
	});

	it("fails a run that breaks off after the model answered, and keeps its trial", async () => {
		const sound = contextTask();
		const broken: SuiteTask = {
			...sound,
			run: async (input, context) => {
				await sound.run(input, context);
				throw new Error("the run broke off");
			},
		};
		const dir = await directory();

		await expect(runRegressionGate([broken], dir)).rejects.toThrow(/run-error/);

		const { trials } = await readReport(dir);
		expect(trials.map(({ stopReason }) => stopReason)).toEqual(["error"]);
		expect(trials[0]?.transcript.steps.length).toBeGreaterThan(0);
	});

	it.each([
		["no scenario", []],
		["a scenario without a turn", [{ id: "test/empty", turns: [] }]],
	])("fails loudly for a regression task with %s", async (_label, scenarios) => {
		const unscripted: SuiteTask = { ...contextTask(), id: "unscripted", script: () => scenarios };
		const dir = await directory();

		await expect(runRegressionGate([contextTask(), unscripted], dir)).rejects.toThrow(
			/unscripted has no mock script/,
		);
		expect(await readdir(dir)).toEqual([]);
	});

	it.each([
		["no task at all", []],
		["only capability tasks", tasks.map((task) => ({ ...task, category: "capability" as const }))],
	])("fails when the selection is empty: %s", async (_label, selection) => {
		await expect(runRegressionGate(selection, await directory())).rejects.toThrow(
			/no regression task/,
		);
	});
});
