// Checks, without running Stryker, that the control logic of the agents stays under mutation testing
// and that every regression eval has a recorded failure. The gate notices when either is loosened.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../stryker.config.mjs";
import { CONTROL_LOGIC, FLOOR } from "./check-mutation-floor.mjs";

const root = resolve(import.meta.dirname, "..");
const readText = (path) => readFileSync(join(root, path), "utf8");

// Written out again on purpose: removing a file from the list of the floor check must fail here.
const EXPECTED = [
	"safety/approval-policy.ts",
	"safety/approval-ledger.ts",
	"safety/external-content.ts",
	"mcp/risk.ts",
	"context/compaction.ts",
	"context/disclosure.ts",
	"harness/feature-list.ts",
	"harness/tools.ts",
	"evals/graders.ts",
	"evals/history.ts",
].map((path) => `packages/ai-core/src/${path}`);

describe("stryker.config.mjs", () => {
	it.each(EXPECTED)("mutates %s", (path) => {
		expect(config.mutate).toContain(path);
	});

	it("lists only whole files that exist, with no exclusion, glob or line range", () => {
		const invalid = config.mutate.filter(
			(entry) =>
				/[!*?{}:]/u.test(entry) ||
				!statSync(join(root, entry), { throwIfNoEntry: false })?.isFile(),
		);

		expect(config.mutate.length).toBeGreaterThan(0);
		expect(invalid).toEqual([]);
	});

	it("breaks the run below a score of 70", () => {
		expect(config.thresholds.break).toBeGreaterThanOrEqual(70);
	});

	// Many options empty the run or raise its score (`dryRunOnly`, `ignoreStatic`, `mutator`,
	// `timeoutMS`, `testFiles`, `incremental`), so an option that is not listed here needs a look.
	it("sets no option besides the known ones", () => {
		expect(Object.keys(config).sort()).toEqual([
			"checkers",
			"coverageAnalysis",
			"mutate",
			"plugins",
			"reporters",
			"testRunner",
			"thresholds",
			"tsconfigFile",
			"vitest",
		]);
		expect(config.vitest).toEqual({
			configFile: "packages/ai-core/vitest.config.ts",
			related: true,
		});
	});

	it("writes the report that the floor check reads", () => {
		expect(config.reporters).toContain("json");
	});

	it("is the only configuration Stryker can find", () => {
		const found = readdirSync(root).filter((name) => /^\.?stryker\.(?:conf|config)\./u.test(name));
		expect(found).toEqual(["stryker.config.mjs"]);
	});
});

it("holds each file of the control logic to its own floor", () => {
	expect(CONTROL_LOGIC).toEqual(EXPECTED);
	expect(FLOOR).toBeGreaterThanOrEqual(60);
});

it.each(EXPECTED)("%s switches no mutant off in a comment", (path) => {
	expect(readText(path)).not.toMatch(/Stryker\s+disable/u);
});

it("runs the whole configuration and then the floor check in the mise task", () => {
	const task = readText("mise.toml").split('[tasks."test:mutation"]')[1]?.split("\n[")[0] ?? "";
	const lines = task.split("\n").map((line) => line.trim());
	const steps = [
		"set -eu",
		'rm -f "$report"',
		'pnpm exec stryker run "$@"',
		'node scripts/check-mutation-floor.mjs "$report"',
	].map((step) => lines.indexOf(step));

	expect(steps).not.toContain(-1);
	expect(steps).toEqual([...steps].sort((a, b) => a - b));
	// The last line before the closing quotes: mise appends the arguments of the task to it.
	expect(lines).toContain("mutation'''");
});

it("is run by the mutation workflow", () => {
	const workflow = readText(".github/workflows/mutation.yml");
	expect(workflow).toMatch(/^ {8}run: mise run test:mutation$/mu);
	// Weekly, by hand or by label: the job's only condition.
	const conditions = workflow.match(/^\s+if: .*$/gmu) ?? [];
	expect(conditions).toHaveLength(1);
	expect(conditions[0]).toMatch(/^\s+if: \$\{\{ github\.event_name != 'pull_request' \|\| /u);
	expect(workflow).not.toContain("continue-on-error");
});

describe("the record of broken changes", () => {
	const directory = "packages/eval-suite/tests/regression";
	const recorded = new Set(
		readText(`${directory}/README.md`)
			.split("\n## ")
			.find((section) => section.startsWith("壊した変更と失敗の確認"))
			?.split("\n")
			.map((line) => line.split("|").map((cell) => cell.trim()))
			.filter((cells) => cells.length === 6 && cells.slice(1, 5).every((cell) => cell !== ""))
			.map((cells) => cells[1]),
	);
	const evals = readdirSync(join(root, directory))
		.filter((name) => name.endsWith(".test.ts"))
		.map((name) => name.replace(/(?:\.db)?\.test\.ts$/u, ""));
	const tasks = Object.entries(JSON.parse(readText("packages/eval-suite/tasks/manifest.json")))
		.filter(([, kind]) => kind === "regression")
		.map(([id]) => id);

	it("finds evals and tasks to look up", () => {
		expect(evals.length).toBeGreaterThan(0);
		expect(tasks.length).toBeGreaterThan(0);
	});

	it.each([...evals, ...tasks])("holds an observed failure of %s", (id) => {
		expect(recorded).toContain(id);
	});
});
