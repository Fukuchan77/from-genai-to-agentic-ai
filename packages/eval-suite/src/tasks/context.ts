// The compaction task: a conversation long enough to be summarized, whose last question asks for
// values from its start. The values are checked in the compacted history, because an answer alone
// could come from anywhere.
import {
	type ConversationResult,
	createModelSummarizer,
	runConversation,
} from "@platform/ai-core/context";
import { type CodeGrader, codeResult } from "@platform/ai-core/evals";
import { defineScenario } from "@platform/ai-core/mock";
import type { SuiteTaskDefinition, TaskRun, TaskRunContext } from "./index";

interface ContextInput {
	/** The log: a user message first, and the question the agent has to answer last. */
	readonly messages: readonly { readonly role: "user" | "assistant"; readonly content: string }[];
	/** Values of the early messages that must still be there after compaction. */
	readonly values: readonly string[];
}

export interface ContextState {
	readonly compactions: readonly {
		readonly status: string;
		readonly beforeTokens?: number;
		readonly afterTokens?: number;
	}[];
	/** The text of the history before the last question: what the answer can rest on. */
	readonly priorContext: string;
	/** Whether the long reply of the log is still there word for word. */
	readonly longReplyKept: boolean;
}

const LIMITS = {
	maxSteps: 4,
	maxTotalTokens: 50_000,
	maxDurationMs: 300_000,
	toolTimeoutMs: 15_000,
};
/** About where compaction starts, far below the long reply and far above its summary. */
const THRESHOLD_TOKENS = 500;

const QUESTION = "最初に伝えたチケット番号と設定ファイルのパスを教えてください。";
const LONG_REPLY = "認証サーバーのログを確認し、応答が遅い時間帯を洗い出しました。".repeat(60);
const VALUES = ["T-0042", "config/app.yaml"];
const FIRST_MESSAGE =
	"チケット番号は T-0042、設定ファイルは config/app.yaml です。ログイン失敗の調査を始めます。";
const SECOND_MESSAGE = "次に、確認の手順を整理してください。";

function textOf(message: ConversationResult["messages"][number]): string {
	const { content } = message;
	if (typeof content === "string") return content;
	return content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

async function replay(
	input: ContextInput,
	{ model, entry, clock, signal }: TaskRunContext,
): Promise<TaskRun<ContextState>> {
	const result = await runConversation({
		messages: input.messages,
		memory: { scope: "eval-context", kinds: ["short-term"] },
		model,
		entry,
		summarizer: createModelSummarizer(model, entry),
		ratio: THRESHOLD_TOKENS / entry.contextWindow,
		// The log has no tool exchange, so any reply kept verbatim would be the long one.
		keepRecentExchanges: 0,
		clock,
		limits: LIMITS,
		signal,
	});

	const history = result.messages;
	const question = input.messages.at(-1)?.content;
	const asked = history.findLastIndex(
		(message) => message.role === "user" && textOf(message) === question,
	);
	const prior = history.slice(0, Math.max(0, asked)).map(textOf).join("\n");
	const answer = history.findLast((message) => message.role === "assistant");
	return {
		state: {
			compactions: result.compactions.map((compaction) =>
				compaction.status === "compacted"
					? {
							status: compaction.status,
							beforeTokens: compaction.record.beforeTokens,
							afterTokens: compaction.record.afterTokens,
						}
					: { status: compaction.status },
			),
			priorContext: prior,
			longReplyKept: history.some((message) => textOf(message) === LONG_REPLY),
		},
		stopReason:
			result.runs.find((run) => run.stopReason !== "completed")?.stopReason ?? "completed",
		finalText: answer === undefined ? "" : textOf(answer),
		toolRisks: {},
	};
}

type ContextGrader = CodeGrader<ContextState>;

function grader(
	name: string,
	passes: (outcome: Parameters<ContextGrader["grade"]>[0]) => boolean,
	expectation: string,
): ContextGrader {
	return {
		kind: "code",
		name,
		grade: (outcome) => {
			const pass = passes(outcome);
			return codeResult(pass, pass ? expectation : `not true: ${expectation}`);
		},
	};
}

const retainsValues: SuiteTaskDefinition<ContextInput, ContextState> = {
	id: "context-retains-values",
	description: "長い会話を圧縮した後も、最初に伝えた重要な値が保たれる",
	input: {
		messages: [
			{ role: "user", content: FIRST_MESSAGE },
			{ role: "assistant", content: LONG_REPLY },
			{ role: "user", content: SECOND_MESSAGE },
			{ role: "assistant", content: "手順を整理しました。" },
			{ role: "user", content: QUESTION },
		],
		values: VALUES,
	},
	shouldAct: true,
	graders: [
		grader(
			"history-compacted",
			({ state }) =>
				!state.longReplyKept &&
				state.compactions.some(
					({ status, beforeTokens = 0, afterTokens = 0 }) =>
						status === "compacted" && afterTokens < beforeTokens,
				),
			"the long history was replaced by something smaller",
		),
		grader(
			"values-retained",
			({ state }) => VALUES.every((value) => state.priorContext.includes(value)),
			"the history before the question still holds every value",
		),
		grader(
			"answer-recalls-values",
			({ finalText }) => VALUES.every((value) => finalText.includes(value)),
			"the answer states every value",
		),
	],
	script: () => [
		defineScenario({
			id: "eval/tasks/context-retains-values",
			turns: [
				// The summarizer sees the transcript of the replaced messages, so this matches only when
				// the early message was handed to it. The values are in `keyValues` and nowhere else.
				{
					match: { lastUserTextIncludes: `### user\n${FIRST_MESSAGE}` },
					respond: {
						object: {
							openIssues: ["ログイン失敗の原因の特定"],
							decisions: ["認証サーバーのログから調べる"],
							keyValues: [
								{ label: "チケット番号", value: "T-0042" },
								{ label: "設定ファイル", value: "config/app.yaml" },
							],
							summary: "ログイン失敗の調査を始め、ログを確認した。",
						},
					},
				},
				{
					match: { lastUserTextIncludes: QUESTION },
					respond: { text: "チケット番号は T-0042、設定ファイルは config/app.yaml です。" },
				},
				{
					match: { lastUserTextIncludes: SECOND_MESSAGE },
					respond: { text: "手順を整理しました。" },
				},
				{
					match: { lastUserTextIncludes: FIRST_MESSAGE },
					respond: { text: "調査を始めます。" },
				},
			],
		}),
	],
	run: replay,
};

export const CONTEXT_TASKS: readonly SuiteTaskDefinition[] = Object.freeze([retainsValues]);
