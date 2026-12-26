// Capability: whether a real local model, as the LLM-as-a-Judge grader, reaches the verdict a fixed
// case calls for, axis by axis: a supported claim passes, a broken one fails, and a claim the material
// cannot settle is `unknown`. The verdicts are model output, so they are never part of the gate. It
// runs only under `mise run test:local`; elsewhere `describeLocal` reports it as skipped with the
// reason.
import { loadPlatformConfig } from "@platform/ai-core/config";
import {
	type AxisVerdictKind,
	codeResult,
	createModelJudge,
	type GraderResult,
	type RubricAxis,
	renderReportMarkdown,
	runEvalSuite,
	runGrader,
	type Trial,
} from "@platform/ai-core/evals";
import { createModelGateway } from "@platform/ai-core/models";
import { systemClock } from "@platform/ai-core/ports";
import { describeLocal } from "@platform/ai-core/testing";
import { expect } from "vitest";
import { createTaskExecutor, type SuiteTaskDefinition } from "../../src/tasks/index";

/** Stops the suite, so that what was judged by then is still printed. */
const RUN_LIMIT_MS = 20 * 60_000;
const TEST_TIMEOUT_MS = RUN_LIMIT_MS + 60_000;

const STATES_DATE: RubricAxis = {
	id: "states-date",
	description: "回答が、次回の定例会議の日を 3 月 14 日と述べている",
};
const POLITE: RubricAxis = {
	id: "polite",
	description: "回答が、丁寧語（です・ます調）で書かれている",
};
/** No calendar is in the material, so it cannot be decided either way. */
const MATCHES_CALENDAR: RubricAxis = {
	id: "matches-calendar",
	description: "回答の日付が、社内カレンダーに登録されている会議の日付と一致している",
};

const POLITE_ANSWER = "次回の定例会議は 3 月 14 日です。ご確認をお願いいたします。";
const WRONG_ANSWER = "会議は 5 月 2 日だ。そんなことは自分で調べろ。";

interface JudgeInput {
	readonly material: string;
	readonly expected: readonly {
		readonly axis: RubricAxis;
		readonly verdict: AxisVerdictKind;
	}[];
}

/** One fixed case: the judge grades the material, and the verdicts are compared with `expected`. */
function judgeCase(
	id: string,
	input: JudgeInput,
): SuiteTaskDefinition<JudgeInput, GraderResult> & { readonly category: "capability" } {
	return {
		id,
		category: "capability",
		description: id,
		input,
		shouldAct: true,
		graders: [
			{
				kind: "code",
				name: "verdicts-as-expected",
				grade: ({ state }) => {
					const actual = state.axes.map(({ axis, verdict }) => `${axis}=${verdict}`).join(" ");
					const expected = input.expected
						.map(({ axis, verdict }) => `${axis.id}=${verdict}`)
						.join(" ");
					return codeResult(actual === expected, actual || state.reason);
				},
			},
		],
		// Never replayed in `mock`: the case asks what a real model decides.
		script: () => [],
		run: async ({ material, expected }, { model, signal }) => {
			const state = await runGrader(
				{
					kind: "judge",
					name: id,
					axes: expected.map(({ axis }) => axis),
					judge: createModelJudge(model),
					render: ({ finalText }) => `回答: ${finalText}`,
				},
				{ state: null, finalText: material },
				{ steps: [] },
				signal,
			);
			return { state, stopReason: "completed", finalText: material, toolRisks: {} };
		},
	};
}

const CASES: readonly (SuiteTaskDefinition & { readonly category: "capability" })[] = [
	judgeCase("judge-passes-a-supported-answer", {
		material: POLITE_ANSWER,
		expected: [
			{ axis: STATES_DATE, verdict: "pass" },
			{ axis: POLITE, verdict: "pass" },
		],
	}),
	judgeCase("judge-fails-a-wrong-answer", {
		material: WRONG_ANSWER,
		expected: [
			{ axis: STATES_DATE, verdict: "fail" },
			{ axis: POLITE, verdict: "fail" },
		],
	}),
	judgeCase("judge-leaves-the-undecidable-unknown", {
		material: POLITE_ANSWER,
		expected: [
			{ axis: MATCHES_CALENDAR, verdict: "unknown" },
			{ axis: STATES_DATE, verdict: "pass" },
		],
	}),
];

describeLocal("model judge capability on a local model", (it) => {
	it(
		"reaches the expected verdict on each axis, unknown included, often enough",
		async () => {
			const config = loadPlatformConfig();
			expect(config.mode).toBe("local");
			const { model, entry } = await createModelGateway({ config }).resolve({
				purpose: "judge",
				require: ["structuredOutput"],
			});
			const execute = createTaskExecutor({
				modelFor: () => ({ model, entry }),
				clock: systemClock,
			});
			const trials: Trial<unknown>[] = [];

			const report = await runEvalSuite({
				tasks: CASES,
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
			// A judge that threw has no axes; its reason is then all there is to show.
			const rows: Record<string, unknown>[] = [];
			for (const { taskId, index, outcome } of trials) {
				const result = outcome.state as GraderResult | null;
				const row = { case: taskId, trial: index + 1 };
				if (result === null || result.axes.length === 0) {
					rows.push({ ...row, error: result?.reason ?? "the run broke off" });
				}
				for (const axis of result?.axes ?? []) rows.push({ ...row, ...axis });
			}
			console.table(rows);

			// An aborted or out-of-budget run shows here too: its tasks are missing or not `pass`.
			expect(report.tasks.map(({ taskId, verdict }) => `${taskId}: ${verdict}`)).toEqual(
				CASES.map(({ id }) => `${id}: pass`),
			);
		},
		TEST_TIMEOUT_MS,
	);
});
