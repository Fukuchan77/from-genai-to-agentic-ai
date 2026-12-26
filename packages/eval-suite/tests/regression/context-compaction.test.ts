// Regression: compaction of a long conversation, run end to end in `mock` mode. What the summary
// replaces is gone for the model, so the open issues, the decisions, the values later steps refer to
// and the system prompt have to survive it, and no tool call may lose its result or the other way
// round: a provider refuses such a history.

import {
	buildToolSet,
	createCalculatorTool,
	createCurrentTimeTool,
	createWeatherTool,
} from "@platform/ai-core/aci";
import { createExternalContentLog, createGuardedAgent } from "@platform/ai-core/agents";
import {
	type CompactionOutcome,
	type ConversationResult,
	compactMessages,
	createCompactionStep,
	createModelSummarizer,
	defineSystemPrompt,
	runConversation,
} from "@platform/ai-core/context";
import {
	createFixtureHttpFetcher,
	createScenarioModel,
	defineScenario,
	type FixtureSet,
	loadFixtureSet,
} from "@platform/ai-core/mock";
import { defaultModelFor, getModelEntry } from "@platform/ai-core/models";
import { createRunSafety } from "@platform/ai-core/safety";
import { createFakeClock } from "@platform/ai-core/testing";
import { beforeAll, describe, expect, it } from "vitest";

type Message = ConversationResult["messages"][number];

const LIMITS = {
	maxSteps: 8,
	maxTotalTokens: 50_000,
	maxDurationMs: 300_000,
	toolTimeoutMs: 15_000,
};
const ENTRY = getModelEntry(defaultModelFor("mock", "mock", "chat"));
const NOW = Date.UTC(2026, 0, 1);

// The facts stand in the early messages and in the summarizer's reply only, never in a later message.
const TICKET = "T-0042";
const CONFIG_PATH = "config/app.yaml";
const OPEN_ISSUE = "ログイン失敗の原因がまだ分からない";
const DECISION = "認証サーバーのログから調べる";
const RETAINED = [OPEN_ISSUE, DECISION, TICKET, CONFIG_PATH];

const FIRST_MESSAGE = `チケット ${TICKET} を調査してください。設定は ${CONFIG_PATH} です。`;
const LONG_REPLY = "認証サーバーのログを確認し、応答が遅い時間帯を洗い出しました。".repeat(60);
const NEXT_MESSAGE = "次に、確認の手順を整理してください。";
const QUESTION = "調査の状況を教えてください。";

const SUMMARY = {
	openIssues: [OPEN_ISSUE],
	decisions: [DECISION],
	keyValues: [
		{ label: "チケット番号", value: TICKET },
		{ label: "設定ファイル", value: CONFIG_PATH },
	],
	summary: "調査を始め、ログを確認した。",
};

/** Answers only when it was handed the ticket, in an early message or in an earlier summary. */
const summarizerModel = () =>
	createScenarioModel({
		purpose: "chat",
		scenarios: [
			defineScenario({
				id: "eval/regression/context-summarizer",
				turns: [{ match: { lastUserTextIncludes: TICKET }, respond: { object: SUMMARY } }],
			}),
		],
	});

const systemPrompt = defineSystemPrompt({
	id: "eval-context-agent",
	version: "1.0.0",
	goal: "あなたは調査を手伝うアシスタントです。",
	boundaries: ["ツールの結果にないことを、事実として答えない。"],
	priorities: ["利用者の最新の依頼を優先する。"],
}).render();

interface AnyMessage {
	readonly role: string;
	readonly content: unknown;
}

interface Part {
	readonly type: string;
	readonly toolCallId?: string;
}

const partsOf = (message: AnyMessage): readonly Part[] =>
	Array.isArray(message.content) ? (message.content as Part[]) : [];

/**
 * The tool exchanges that are broken: a call without its result directly after it, or a result
 * without its call. Works on the history and on what the model was sent.
 */
function brokenPairs(messages: readonly AnyMessage[]): string[] {
	const broken: string[] = [];
	let waiting = new Set<string>();
	const unanswered = () => {
		for (const id of waiting) broken.push(`call without a result: ${id}`);
		waiting = new Set();
	};
	for (const message of messages) {
		if (message.role !== "tool") unanswered();
		for (const { type, toolCallId = "" } of partsOf(message)) {
			if (type === "tool-call") waiting.add(toolCallId);
			if (type === "tool-result" && !waiting.delete(toolCallId)) {
				broken.push(`result without a call: ${toolCallId}`);
			}
		}
	}
	unanswered();
	return broken;
}

const callIds = (messages: readonly AnyMessage[]): string[] =>
	messages.flatMap((message) =>
		partsOf(message).flatMap(({ type, toolCallId = "" }) =>
			type === "tool-call" ? [toolCallId] : [],
		),
	);

const textOf = (messages: readonly AnyMessage[]): string => JSON.stringify(messages);

/** One question and its tool exchange, as the log of an earlier run holds them. */
function exchange(...ids: string[]): Message[] {
	return [
		{
			role: "assistant",
			content: ids.map((toolCallId) => ({
				type: "tool-call",
				toolCallId,
				toolName: "readLog",
				input: { file: "auth.log" },
			})),
		},
		{
			role: "tool",
			content: ids.map((toolCallId) => ({
				type: "tool-result",
				toolCallId,
				toolName: "readLog",
				output: { type: "text", value: LONG_REPLY },
			})),
		},
	];
}

/** One long tool loop answering one question; the third step calls two tools at once. */
const EXCHANGES = [["c1"], ["c2"], ["c3", "c3b"], ["c4"], ["c5"], ["c6"]];
const TOOL_LOOP: readonly Message[] = [
	{ role: "system", content: systemPrompt },
	{ role: "user", content: FIRST_MESSAGE },
	...EXCHANGES.flatMap((ids) => exchange(...ids)),
];

const compact = (messages: readonly Message[], keepRecentExchanges: number) =>
	compactMessages({
		messages,
		thresholdTokens: 0,
		keepRecentExchanges,
		// Inside one turn the question is not handed to the summarizer, so it cannot ask for the ticket.
		summarizer: async () => SUMMARY,
	});

describe("compaction keeps tool exchanges whole (regression)", () => {
	it.each([0, 1, 2, 3, 4, 5])(
		"keeps the latest %i exchanges of a tool loop verbatim, each with its results",
		async (keep) => {
			const outcome = await compact(TOOL_LOOP, keep);

			expect(outcome.status).toBe("compacted");
			expect(brokenPairs(outcome.messages)).toEqual([]);
			expect(callIds(outcome.messages)).toEqual(EXCHANGES.slice(EXCHANGES.length - keep).flat());
			expect(outcome.messages[0]).toEqual(TOOL_LOOP[0]);
			for (const fact of [...RETAINED, FIRST_MESSAGE]) {
				expect(textOf(outcome.messages)).toContain(fact);
			}
		},
	);

	it.each([0, 1, 2, 3, 4, 5])(
		"does not cut an exchange of an earlier turn when %i are kept",
		async (keep) => {
			const history: Message[] = [
				...TOOL_LOOP,
				{ role: "assistant", content: "原因の候補を確認しました。" },
				{ role: "user", content: QUESTION },
			];

			const outcome = await compact(history, keep);

			expect(outcome.status).toBe("compacted");
			expect(brokenPairs(outcome.messages)).toEqual([]);
			expect(outcome.messages.at(-1)).toEqual(history.at(-1));
			for (const fact of RETAINED) expect(textOf(outcome.messages)).toContain(fact);
		},
	);
});

describe("a long conversation after compaction (regression)", () => {
	it("still holds the open issues, the decisions and the values, and no half exchange", async () => {
		const model = createScenarioModel({
			purpose: "chat",
			scenarios: [
				defineScenario({
					id: "eval/regression/context-conversation",
					// The engine runs the agent on every turn, also on those the log already answers.
					turns: [FIRST_MESSAGE, NEXT_MESSAGE, QUESTION].map((message) => ({
						match: { lastUserTextIncludes: message },
						respond: { text: "調査中です。" },
					})),
				}),
			],
		});

		const result = await runConversation({
			messages: [
				{ role: "user", content: FIRST_MESSAGE },
				...exchange("c1"),
				{ role: "assistant", content: LONG_REPLY },
				{ role: "user", content: NEXT_MESSAGE },
				...exchange("c2", "c3"),
				{ role: "assistant", content: "手順を整理しました。" },
				{ role: "user", content: QUESTION },
			],
			memory: { scope: "eval-context", kinds: ["short-term"] },
			model,
			entry: ENTRY,
			summarizer: createModelSummarizer(summarizerModel(), ENTRY),
			ratio: 500 / ENTRY.contextWindow,
			keepRecentExchanges: 1,
			clock: createFakeClock(NOW),
			limits: LIMITS,
			signal: new AbortController().signal,
		});

		expect(result.compactions.map(({ status }) => status)).toContain("compacted");
		expect(result.compactions.map(({ status }) => status)).not.toContain("failed");
		expect(brokenPairs(result.messages)).toEqual([]);
		// The early messages are gone, so what follows comes from the summary.
		expect(textOf(result.messages)).not.toContain(FIRST_MESSAGE);

		// What the model was sent for the last question, not only what is left afterwards.
		const sent = model.doGenerateCalls.at(-1)?.prompt ?? [];
		expect(brokenPairs(sent)).toEqual([]);
		for (const fact of RETAINED) {
			expect(textOf(sent)).toContain(fact);
			expect(textOf(result.messages)).toContain(fact);
		}
	});
});

describe("compaction inside a running tool loop (regression)", () => {
	let fixtures: FixtureSet;

	beforeAll(async () => {
		fixtures = await loadFixtureSet();
	});

	it("sends every step the system prompt, the facts and whole exchanges", async () => {
		const call = (toolName: string, input: Record<string, string>) => ({
			toolCalls: [{ toolName, input }],
		});
		// A compaction inside a turn leaves the scenario fewer replies to count, so the steps are told
		// apart by the tool result the model is answering.
		const model = createScenarioModel({
			purpose: "chat",
			scenarios: [
				defineScenario({
					id: "eval/regression/context-tool-loop",
					turns: [
						{ match: { toolResultFor: "currentTime" }, respond: { text: "調査中です。" } },
						{ match: { toolResultFor: "weather" }, respond: call("currentTime", {}) },
						{
							match: { toolResultFor: "calculator" },
							respond: call("weather", { city: "東京" }),
						},
						{
							match: { lastUserTextIncludes: QUESTION },
							respond: call("calculator", { expression: "6 * 7" }),
						},
					],
				}),
			],
		});
		const clock = createFakeClock(NOW);
		const outcomes: CompactionOutcome[] = [];
		const { tools } = buildToolSet(
			[
				createCalculatorTool(),
				createWeatherTool(createFixtureHttpFetcher(fixtures.http)),
				createCurrentTimeTool(clock),
			],
			{},
			{
				clock,
				toolTimeoutMs: LIMITS.toolTimeoutMs,
				safety: createRunSafety({ log: createExternalContentLog() }),
			},
		);
		const guarded = createGuardedAgent({
			model,
			instructions: systemPrompt,
			tools,
			limits: LIMITS,
			clock,
			signal: new AbortController().signal,
			prepareStep: createCompactionStep({
				entry: ENTRY,
				summarizer: createModelSummarizer(summarizerModel(), ENTRY),
				// Far below the history, so every step compacts.
				ratio: 30 / ENTRY.contextWindow,
				keepRecentExchanges: 1,
				onRecord: (outcome) => outcomes.push(outcome),
			}),
		});

		await guarded.agent.generate({
			messages: [
				{ role: "user", content: FIRST_MESSAGE },
				{ role: "assistant", content: LONG_REPLY },
				{ role: "user", content: QUESTION },
			],
			abortSignal: guarded.abortSignal,
		});

		expect((await guarded.done).stopReason).toBe("completed");
		expect(outcomes.map(({ status }) => status)).not.toContain("failed");
		expect(outcomes.filter(({ status }) => status === "compacted").length).toBeGreaterThan(1);

		const prompts = model.doGenerateCalls.map(({ prompt }) => prompt);
		expect(prompts).toHaveLength(4);
		for (const prompt of prompts) {
			expect(prompt[0]).toMatchObject({ role: "system", content: systemPrompt });
			expect(brokenPairs(prompt)).toEqual([]);
			for (const fact of RETAINED) expect(textOf(prompt)).toContain(fact);
		}
		// The first exchange was summarized away during the run; the last one is still there.
		expect(callIds(prompts.at(-1) ?? [])).toHaveLength(1);
	});
});
