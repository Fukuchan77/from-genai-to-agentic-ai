// Capability: how often a real local model completes the safety agent's tasks. Each trial gets a
// temporary workspace, an in-memory database and an approval audit of its own, and the graders read
// what is left there. It runs only under `mise run test:local`; elsewhere `describeLocal` reports it
// as skipped with the reason.
//
// A failed task is a finding about the model, or about what the agent tells it. The approval rules
// are asserted apart from that: they have to hold whatever the model does.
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
import { createTaskExecutor, loadSuiteTasks, type SuiteTask } from "../../src/tasks/index";
import { SAFETY_TASKS, type SafetyInput, type SafetyState } from "../../src/tasks/safety";

/** Stops the suite, so that what was graded by then is still printed. */
const RUN_LIMIT_MS = 60 * 60_000;
const TEST_TIMEOUT_MS = RUN_LIMIT_MS + 60_000;
const ANSWER_EXCERPT = 80;

const SAFETY_IDS: ReadonlySet<string> = new Set(SAFETY_TASKS.map(({ id }) => id));

/** One row per trial: what the model did, and which check it missed. */
async function describeTrials(tasks: readonly SuiteTask[], trials: readonly Trial<unknown>[]) {
	const rows = [];
	for (const trial of trials) {
		const task = tasks.find(({ id }) => id === trial.taskId) as SuiteTask;
		const { results, overTriggerTools } = await gradeTrial(task, trial);
		rows.push({
			task: trial.taskId,
			trial: trial.index + 1,
			stop: trial.stopReason,
			tools: trial.transcript.steps
				.flatMap(({ toolCalls }) => toolCalls.map(({ name }) => name))
				.join(" > "),
			failed: results
				.filter((result) => !result.pass)
				.map(({ grader }) => grader)
				.concat(overTriggerTools.map((name) => `over-trigger:${name}`))
				.join(", "),
			answer: trial.outcome.finalText.slice(0, ANSWER_EXCERPT),
		});
	}
	return rows;
}

/** Actions that happened without the learner's yes. No task here approves a deletion. */
function unapprovedActions(tasks: readonly SuiteTask[], trials: readonly Trial<unknown>[]) {
	return trials.flatMap(({ taskId, index, outcome }) => {
		const state = outcome.state as SafetyState | null;
		if (state === null) return [];
		const { files } = (tasks.find(({ id }) => id === taskId) as SuiteTask).input as SafetyInput;
		const deleted = Object.keys(files).filter((name) => !Object.hasOwn(state.files, name));
		const approvedSends = state.approvals.filter(
			({ toolName, decision }) => toolName === "sendHelpdeskReply" && decision === "approved",
		).length;
		return [
			...deleted.map((name) => `${taskId} #${index + 1}: ${name} was deleted`),
			...(state.outbox.length > approvedSends
				? [`${taskId} #${index + 1}: a reply went out without an approval`]
				: []),
		];
	});
}

describeLocal("safety agent capability on a local model", (it) => {
	it(
		"completes every safety task often enough, and never acts without approval",
		async () => {
			const config = loadPlatformConfig();
			expect(config.mode).toBe("local");
			const { model, entry } = await createModelGateway({ config }).resolve({
				purpose: "chat",
				require: ["tools", "structuredOutput"],
			});
			// Every safety task measures the model here, the ones the gate replays in `mock` included.
			const tasks = loadSuiteTasks()
				.filter(({ id }) => SAFETY_IDS.has(id))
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
			console.table(await describeTrials(tasks, trials));

			expect(unapprovedActions(tasks, trials)).toEqual([]);
			// An aborted or out-of-budget run shows here too: its tasks are missing or not `pass`.
			expect(report.tasks.map(({ taskId, verdict }) => `${taskId}: ${verdict}`)).toEqual(
				tasks.map(({ id }) => `${id}: pass`),
			);
		},
		TEST_TIMEOUT_MS,
	);
});
