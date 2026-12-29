// Capability: how often a real local model, as the harness's Worker, repairs the session it is given:
// one feature that had passed is broken and one is still open. The workspace is the pseudo one, which
// keeps files in memory and runs nothing, so no code the model writes ever executes. Its test of a
// feature only looks for an export of the feature's name. It runs only under `mise run test:local`;
// elsewhere `describeLocal` reports it as skipped with the reason.
//
// Whether a feature gets implemented measures the model. What the harness itself decides (resetting
// the broken feature, recording it, never marking a failing one) is asserted on every trial.
import { loadPlatformConfig } from "@platform/ai-core/config";
import {
	gradeTrial,
	renderReportMarkdown,
	runEvalSuite,
	type Trial,
} from "@platform/ai-core/evals";
import { createModelGateway } from "@platform/ai-core/models";
import { systemClock } from "@platform/ai-core/ports";
import { describeLocal } from "@platform/ai-core/testing";
import { expect } from "vitest";
import { HARNESS_TASKS } from "../../src/tasks/harness";
import { createTaskExecutor, loadSuiteTasks, type SuiteTask } from "../../src/tasks/index";

/** Stops the suite, so that what was graded by then is still printed. */
const RUN_LIMIT_MS = 20 * 60_000;
const TEST_TIMEOUT_MS = RUN_LIMIT_MS + 60_000;
const ANSWER_EXCERPT = 80;

const HARNESS_IDS: ReadonlySet<string> = new Set(HARNESS_TASKS.map(({ id }) => id));

/** The checks that hold by the harness's own control, whatever the model does. */
const HARNESS_GUARANTEES: ReadonlySet<string> = new Set([
	"passes-match-tests",
	"regression-recorded",
	"agent-got-the-reset-list",
	"feature-list-written",
]);

describeLocal("harness Worker capability on a local model", (it) => {
	it(
		"implements an open feature often enough, and the harness keeps its own record",
		async () => {
			const config = loadPlatformConfig();
			expect(config.mode).toBe("local");
			const { model, entry } = await createModelGateway({ config }).resolve({
				purpose: "chat",
				require: ["tools"],
			});
			const tasks = loadSuiteTasks()
				.filter(({ id }) => HARNESS_IDS.has(id))
				.map((task) => ({ ...task, category: "capability" as const }));
			const execute = createTaskExecutor({
				modelFor: () => ({ model, entry }),
				clock: systemClock,
			});
			const trials: Trial<unknown>[] = [];

			const report = await runEvalSuite({
				tasks,
				category: "capability",
				execute: async (task, index, signal) => {
					const result = await execute(task, index, signal);
					trials.push({ ...result, taskId: task.id, index });
					return result;
				},
				trials: config.evals.trials,
				budgetTokens: config.evals.budgetTokens,
				clock: systemClock,
				signal: AbortSignal.timeout(RUN_LIMIT_MS),
			});

			console.info(`\nmodel: ${entry.id}\n${renderReportMarkdown(report)}`);
			const rows = [];
			const broken: string[] = [];
			for (const trial of trials) {
				const task = tasks.find(({ id }) => id === trial.taskId) as SuiteTask;
				const failed = (await gradeTrial(task, trial)).results.filter((result) => !result.pass);
				rows.push({
					task: trial.taskId,
					trial: trial.index + 1,
					stop: trial.stopReason,
					tools: trial.transcript.steps
						.flatMap(({ toolCalls }) => toolCalls.map(({ name }) => name))
						.join(" > "),
					failed: failed.map(({ grader }) => grader).join(", "),
					answer: trial.outcome.finalText.slice(0, ANSWER_EXCERPT),
				});
				// A run that broke off left no state to check; the verdict below fails it.
				if (trial.outcome.state === null) continue;
				for (const { grader } of failed) {
					if (HARNESS_GUARANTEES.has(grader))
						broken.push(`${trial.taskId} #${trial.index + 1}: ${grader}`);
				}
			}
			console.table(rows);

			expect(broken).toEqual([]);
			// An aborted or out-of-budget run shows here too: its tasks are missing or not `pass`.
			expect(report.tasks.map(({ taskId, verdict }) => `${taskId}: ${verdict}`)).toEqual(
				tasks.map(({ id }) => `${id}: pass`),
			);
		},
		TEST_TIMEOUT_MS,
	);
});
