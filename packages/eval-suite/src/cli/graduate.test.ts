// The graduation command moves a capability task to the regression set only when it has passed often
// enough, has a scripted mock run and has been seen to fail on a broken change.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineScenario } from "@platform/ai-core/mock";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SuiteTaskDefinition } from "../tasks/index";
import { main } from "./graduate";

let scratch: string;

beforeAll(async () => {
	scratch = await mkdtemp(path.join(tmpdir(), "eval-graduate-"));
});

afterAll(async () => {
	await rm(scratch, { recursive: true, force: true });
});

function fakeTask(id: string, overrides: Partial<SuiteTaskDefinition> = {}): SuiteTaskDefinition {
	return {
		id,
		description: id,
		input: {},
		shouldAct: true,
		graders: [],
		script: () => [
			defineScenario({ id: `test/${id}`, turns: [{ match: {}, respond: { text: "done" } }] }),
		],
		run: async () => ({ state: {}, stopReason: "completed", toolRisks: {} }),
		...overrides,
	};
}

const TASKS = [fakeTask("alpha"), fakeTask("alpha-long"), fakeTask("beta")];
const MANIFEST = { alpha: "capability", "alpha-long": "capability", beta: "regression" };

const historyOf = (...verdicts: ("pass" | "fail")[]) =>
	JSON.stringify({
		runs: verdicts.map((verdict, index) => ({
			at: `2025-01-0${index + 1}T00:00:00.000Z`,
			tasks: [{ taskId: "alpha", verdict }],
		})),
	});

const PASSED = historyOf("pass", "pass", "pass");

const HEADING = "## 壊した変更と失敗の確認\n\n";

const RECORD = [
	"# Regression",
	"",
	"## 壊した変更と失敗の確認",
	"",
	"| Task | Broken change | Observed failure |",
	"| --- | --- | --- |",
	"| `alpha` | the state update is removed | left-ok fails |",
	"",
].join("\n");

async function packageRoot(files: { history?: string; readme?: string | null } = {}) {
	const root = await mkdtemp(path.join(scratch, "package-"));
	await mkdir(path.join(root, "tasks"));
	await mkdir(path.join(root, "baselines"));
	await mkdir(path.join(root, "tests", "regression"), { recursive: true });
	await writeFile(path.join(root, "tasks", "manifest.json"), JSON.stringify(MANIFEST));
	await writeFile(path.join(root, "baselines", "capability-history.json"), files.history ?? PASSED);
	const readme = files.readme === undefined ? RECORD : files.readme;
	if (readme !== null) await writeFile(path.join(root, "tests", "regression", "README.md"), readme);
	return root;
}

const readManifest = (root: string) => readFile(path.join(root, "tasks", "manifest.json"), "utf8");

async function run(
	root: string,
	argv: readonly string[] = ["--task", "alpha"],
	options: { env?: Record<string, string>; definitions?: readonly SuiteTaskDefinition[] } = {},
) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await main(
		{
			argv,
			env: { AI_RUN_MODE: "mock", ...options.env },
			cwd: root,
			stdout: (line) => out.push(line),
			stderr: (line) => err.push(line),
		},
		{ root, definitions: options.definitions ?? TASKS },
	);
	return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

const REASONS = {
	streak: "連続して合格",
	fixture: "mock の fixture",
	record: "壊した変更で失敗することの記録",
};

async function expectRefused(
	root: string,
	reasons: readonly (keyof typeof REASONS)[],
	options: Parameters<typeof run>[2] = {},
) {
	const before = await readManifest(root);

	const result = await run(root, ["--task", "alpha"], options);

	expect(result.code).toBe(1);
	for (const [key, text] of Object.entries(REASONS)) {
		const listed = reasons.includes(key as keyof typeof REASONS);
		if (listed) expect(result.stderr).toContain(text);
		else expect(result.stderr).not.toContain(text);
	}
	expect(await readManifest(root)).toBe(before);
}

describe("eval:graduate", () => {
	it("moves the task to the regression set and leaves the other rows", async () => {
		const root = await packageRoot();

		const result = await run(root);

		expect(result.code).toBe(0);
		expect(await readManifest(root)).toBe(
			'{\n\t"alpha": "regression",\n\t"alpha-long": "capability",\n\t"beta": "regression"\n}\n',
		);
		expect(result.stdout).toContain("alpha");
	});

	it.each([
		["two passes", historyOf("pass", "pass")],
		["a failure among the last three", historyOf("pass", "fail", "pass", "pass")],
		["no run at all", historyOf()],
	])("refuses a task with %s", async (_name, history) => {
		await expectRefused(await packageRoot({ history }), ["streak"]);
	});

	it("takes the number of consecutive runs from EVAL_SATURATION_RUNS", async () => {
		await expectRefused(await packageRoot(), ["streak"], { env: { EVAL_SATURATION_RUNS: "4" } });
		const root = await packageRoot({ history: historyOf("fail", "pass") });
		expect((await run(root, undefined, { env: { EVAL_SATURATION_RUNS: "1" } })).code).toBe(0);
	});

	it("refuses on a history it cannot read", async () => {
		const root = await packageRoot({ history: "{ broken" });

		await expectRefused(root, ["streak"]);
	});

	it.each([
		["no scenario", () => []],
		["a scenario without a turn", () => [defineScenario({ id: "test/empty", turns: [] })]],
	])("refuses a task with %s for mock mode", async (_name, script) => {
		const definitions = [fakeTask("alpha", { script }), ...TASKS.slice(1)];

		await expectRefused(await packageRoot(), ["fixture"], { definitions });
	});

	it.each([
		["no README", null],
		["no table", "# Regression\n\nalpha failed once.\n"],
		["a row of another task only", "| alpha-long | removed the update | failed |\n"],
		["a row with the id alone", "| alpha |\n"],
		["a row with an empty cell", "| alpha | removed the update |  |\n"],
		["a row with a dash", "| alpha | removed the update | - |\n"],
		["a row still to do", "| alpha | TODO | 未確認 |\n"],
		["a row in a code block", "```md\n| alpha | removed the update | failed |\n```\n"],
		["a row in a comment", "<!--\n| alpha | removed the update | failed |\n-->\n"],
		["a row after an unclosed comment", "<!--\n| alpha | removed the update | failed |\n"],
	])("refuses a task with %s as its record of a broken change", async (_name, text) => {
		const readme = text === null ? null : `${HEADING}${text}`;

		await expectRefused(await packageRoot({ readme }), ["record"]);
	});

	it.each([
		["starts with a placeholder", "| `alpha` | TODO: break the state update | left-ok fails |"],
		["says it was not confirmed", "| `alpha` | the state update is removed | 未確認（後で） |"],
		["is indented as code", "    | `alpha` | the state update is removed | left-ok fails |"],
	])("refuses a row that %s", async (_name, row) => {
		const readme = `${HEADING}${row}\n`;

		await expectRefused(await packageRoot({ readme }), ["record"]);
	});

	it.each([
		["before", "## Owners\n\n| `alpha` | team | weekly |\n\n## 壊した変更と失敗の確認\n"],
		["after", "## 壊した変更と失敗の確認\n\n## Owners\n\n| `alpha` | team | weekly |\n"],
	])("ignores a row of another section %s the record's", async (_name, readme) => {
		await expectRefused(await packageRoot({ readme }), ["record"]);
	});

	it("accepts a failure described with a word that only begins like a placeholder", async () => {
		const row = "| `alpha` | the check is removed | 未確認の引用が残る |";
		const readme = `${HEADING}### 2026\n\n${row}\n`;

		expect((await run(await packageRoot({ readme }))).code).toBe(0);
	});

	it("reads a README with CRLF line ends", async () => {
		const readme = RECORD.replaceAll("\n", "\r\n");

		expect((await run(await packageRoot({ readme }))).code).toBe(0);
	});

	it("reads a record that follows a code block and a comment", async () => {
		const readme = [
			HEADING,
			"````md",
			"```",
			"| alpha | sample | sample |",
			"````",
			"<!-- template -->",
			"| alpha | removed the update | evals mutation run: killed |",
		].join("\n");

		expect((await run(await packageRoot({ readme }))).code).toBe(0);
	});

	it("lists every missing condition at once", async () => {
		const definitions = [fakeTask("alpha", { script: () => [] }), ...TASKS.slice(1)];
		const root = await packageRoot({ history: historyOf(), readme: null });

		await expectRefused(root, ["streak", "fixture", "record"], { definitions });
	});

	it.each([
		["a task that does not exist", ["--task", "gamma"], "gamma"],
		["a task that is already in the regression set", ["--task", "beta"], "既に Regression"],
		["no --task", [], "--task <"],
		["an id that is not one", ["--task", "Alpha"], "--task <"],
	])("refuses %s", async (_name, argv, message) => {
		const root = await packageRoot();
		const before = await readManifest(root);

		const result = await run(root, argv);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(message);
		expect(await readManifest(root)).toBe(before);
	});
});
