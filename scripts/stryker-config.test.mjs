// Checks the mutation-test configuration without running Stryker, so that the gate notices when the
// control logic of the agents drops out of mutation testing or the check is loosened.
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../stryker.config.mjs";

const root = resolve(import.meta.dirname, "..");
const readText = (path) => readFileSync(join(root, path), "utf8");

// Approval policy and ledger, the taint of external content, the risk mapping of MCP tools,
// compaction, disclosure, the feature list and the only tool that marks a feature as passing,
// the graders and the evaluation history.
const CONTROL_LOGIC = [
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
	it.each(CONTROL_LOGIC)("mutates %s", (path) => {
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

	it("excludes no mutator and ignores no mutant", () => {
		expect(config.mutator?.excludedMutations ?? []).toEqual([]);
		expect(config.ignoreStatic ?? false).toBe(false);
		expect(config.ignorers ?? []).toEqual([]);
	});
});

it.each(CONTROL_LOGIC)("%s switches no mutant off in a comment", (path) => {
	expect(readText(path)).not.toMatch(/Stryker\s+disable/u);
});

it("is run by the mutation workflow", () => {
	expect(readText(".github/workflows/mutation.yml")).toMatch(/run: mise run test:mutation$/mu);
});
