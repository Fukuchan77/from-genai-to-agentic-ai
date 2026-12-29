// Checks the mutation score of each file that holds the agents' control logic. Stryker's own
// threshold covers all mutated files together, so the tests of a few small files, such as the
// approval policy, could stop detecting anything while the run still passes.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { runIfMain } from "./lib/cli.mjs";

/** The lowest score, in percent, that a single file may have. */
export const FLOOR = 60;

// Approval policy and ledger, the taint of external content, the risk mapping of MCP tools,
// compaction, disclosure, the feature list and the only tool that marks a feature as passing,
// the graders and the evaluation history.
export const CONTROL_LOGIC = [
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

/** One line per guarded file that scores below the floor or was not tested. */
export function findUnderFloor(report) {
	const problems = [];
	for (const path of CONTROL_LOGIC) {
		const statuses = (report?.files?.[path]?.mutants ?? []).map(({ status }) => status);
		const count = (...wanted) => statuses.filter((status) => wanted.includes(status)).length;
		const detected = count("Killed", "Timeout");
		const judged = detected + count("Survived", "NoCoverage");
		if (judged === 0) {
			problems.push(`${path}: no mutant was tested`);
			continue;
		}
		const score = (100 * detected) / judged;
		if (score < FLOOR) problems.push(`${path}: ${score.toFixed(1)}`);
	}
	return problems;
}

export function main({ argv, cwd, stdout, stderr }) {
	try {
		const [path] = argv;
		if (path === undefined) throw new Error("give the path of the JSON report");
		const problems = findUnderFloor(JSON.parse(readFileSync(resolve(cwd, path), "utf8")));
		if (problems.length > 0) {
			throw new Error(`a single file scores below ${FLOOR}:\n${problems.join("\n")}`);
		}
		stdout.write(`Mutation floor: ${CONTROL_LOGIC.length} files score at least ${FLOOR}\n`);
		return 0;
	} catch (error) {
		stderr.write(
			`check-mutation-floor: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		return 1;
	}
}

await runIfMain(import.meta.url, main);
