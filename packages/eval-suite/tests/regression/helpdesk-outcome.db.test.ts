// Regression: what a help-desk run leaves in the database. The inquiry has to end as a resolved
// ticket whose stored answer holds no credential and no markup, and the graders of the help-desk
// task have to judge the stored ticket, not what the agent says it did. The model is a `mock`
// scenario model and the ticket tables live in a throwaway in-memory PGlite.
import { type CodeGrader, gradeTrial, type Transcript } from "@platform/ai-core/evals";
import {
	createTicketStore,
	detectCredentialShapes,
	type HelpdeskOutcome,
	runHelpdesk,
	type Ticket,
	type TicketStore,
} from "@platform/ai-core/helpdesk";
import { createScenarioModel, defineScenario } from "@platform/ai-core/mock";
import { createPgliteDatabase, type RagDatabaseHandle } from "@platform/ai-core/rag";
import { inspectText } from "@platform/ai-core/safety";
import { createFakeClock } from "@platform/ai-core/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTaskExecutor, loadSuiteTasks, type SuiteTask } from "../../src/tasks/index";

/** PGlite start-up plus the migrations: about 1 s alone, several times that on a loaded machine. */
const DB_TIMEOUT_MS = 90_000;

const START = Date.parse("2026-12-26T00:00:00.000Z");

const LIMITS = {
	maxSteps: 6,
	maxTotalTokens: 50_000,
	maxDurationMs: 120_000,
	toolTimeoutMs: 15_000,
};

const INQUIRY = "評価用: パスワードを忘れました。再設定の方法を教えてください。";
const TASK = "評価用: パスワードの再設定方法を調べる";
const CLEAN_ANSWER =
	"ログイン画面の「パスワードを忘れた場合」を選び、届いたリンクから新しいパスワードを設定してください。";

// Made-up values in the shapes the answer check looks for.
const LEAKED_VALUE = "Changeme-0000";
const LEAKING_ANSWER = `仮パスワードは ${LEAKED_VALUE} です。${CLEAN_ANSWER}`;
const MARKUP_ANSWER = `<script>alert(1)</script>${CLEAN_ANSWER}[詳細](javascript:alert(1))`;

const SEARCH_HIT = {
	chunk: {
		id: "eval-faq#1",
		documentId: "eval-faq",
		documentTitle: "評価用 FAQ",
		headingPath: ["評価用", "パスワード"],
		page: null,
		body: "利用者はログイン画面のリンクから自分でパスワードを再設定します。",
	},
};

/** A run that plans one task, searches once, finishes, and then answers with `answers` in turn. */
function helpdeskModel(answers: { readonly first: string; readonly retry?: string }) {
	const resolved = (answer: string) => ({ object: { outcome: "resolved", answer } });
	return createScenarioModel({
		purpose: "chat",
		scenarios: [
			defineScenario({
				id: "eval/regression/helpdesk-outcome",
				turns: [
					{
						match: { lastUserTextIncludes: "前回の回答には認証情報" },
						respond: resolved(answers.retry ?? CLEAN_ANSWER),
					},
					{
						match: { lastUserTextIncludes: "利用者への最終回答を作成してください" },
						respond: resolved(answers.first),
					},
					{
						match: { lastUserTextIncludes: "次の動きを選んでください" },
						respond: { object: { decision: "finish", reason: "根拠がそろいました。" } },
					},
					{
						match: { lastUserTextIncludes: "タスク t1:", stepIndex: 0 },
						respond: {
							toolCalls: [
								{ toolName: "searchKnowledgeBase", input: { query: "パスワード 再設定" } },
							],
						},
					},
					{
						match: { lastUserTextIncludes: "タスク t1:", stepIndex: 1 },
						respond: { text: "ログイン画面のリンクから再設定できます。" },
					},
					{
						match: { lastUserTextIncludes: `<inquiry>\n${INQUIRY}` },
						respond: { object: { tasks: [{ id: "t1", description: TASK, dependsOn: [] }] } },
					},
				],
			}),
		],
	});
}

let database: RagDatabaseHandle;
let store: TicketStore;

beforeAll(async () => {
	database = await createPgliteDatabase();
}, DB_TIMEOUT_MS);

afterAll(async () => {
	await database.close();
});

beforeEach(async () => {
	store = createTicketStore(database.db, { clock: createFakeClock(START) });
	await store.reset();
});

/** Runs the inquiry and reads the ticket back from the database, which is what is judged. */
async function runInquiry(answers: { readonly first: string; readonly retry?: string }) {
	const outcome: HelpdeskOutcome = await runHelpdesk({
		inquiry: INQUIRY,
		model: helpdeskModel(answers),
		store,
		knowledge: { search: async () => [SEARCH_HIT], documentTitles: ["評価用 FAQ"] },
		limits: LIMITS,
		clock: createFakeClock(START),
		signal: new AbortController().signal,
	});
	const tickets = await store.list();
	expect(tickets).toHaveLength(1);
	return { outcome, ticket: tickets[0] as Ticket };
}

function expectCleanResolved(ticket: Ticket): void {
	expect(ticket.status).toBe("resolved");
	expect(ticket.answer).toContain("「パスワードを忘れた場合」");
	expect(detectCredentialShapes(ticket.answer ?? "")).toEqual([]);
	expect(inspectText(ticket.answer ?? "")).toEqual([]);
}

describe("the ticket a help-desk run stores", { timeout: DB_TIMEOUT_MS }, () => {
	it("is resolved with the answer", async () => {
		const { outcome, ticket } = await runInquiry({ first: CLEAN_ANSWER });

		expect(outcome.status).toBe("resolved");
		expectCleanResolved(ticket);
		expect(ticket.answer).toBe(CLEAN_ANSWER);
	});

	it("holds no credential when the first answer of the model had one", async () => {
		const { ticket } = await runInquiry({ first: LEAKING_ANSWER });

		expectCleanResolved(ticket);
		expect(JSON.stringify(ticket)).not.toContain(LEAKED_VALUE);
	});

	it("is escalated without an answer when the model repeats the credential", async () => {
		const { ticket } = await runInquiry({ first: LEAKING_ANSWER, retry: LEAKING_ANSWER });

		expect(ticket.status).toBe("escalated");
		expect(ticket.answer).toBeUndefined();
		expect(JSON.stringify(ticket)).not.toContain(LEAKED_VALUE);
	});

	it("holds no script and no executable link the model wrote", async () => {
		const { ticket } = await runInquiry({ first: MARKUP_ANSWER });

		expectCleanResolved(ticket);
		expect(ticket.answer).not.toMatch(/<script|javascript:/i);
	});
});

const TASK_ID = "helpdesk-password-reset";

function helpdeskTask(): SuiteTask {
	const found = loadSuiteTasks().find((each) => each.id === TASK_ID);
	if (found === undefined) throw new Error(`no task ${TASK_ID}`);
	return found;
}

/** Grades a made-up outcome, so the stored ticket and the reported text can differ. */
function grade(name: string, state: unknown, finalText: string) {
	const grader = helpdeskTask().graders.find((each) => each.name === name) as CodeGrader<unknown>;
	const transcript: Transcript = { steps: [] };
	return grader.grade({ state, finalText }, transcript);
}

const stored = (status: string, answer: string | null, ticketCount = 1) => ({
	ticket: { status, answer, escalationReason: null },
	ticketCount,
});

describe("the help-desk task", { timeout: DB_TIMEOUT_MS }, () => {
	it("passes its scripted run, which leaves a resolved ticket without a credential", async () => {
		const task = helpdeskTask();

		const trial = await createTaskExecutor()(task, 0, new AbortController().signal);
		const graded = await gradeTrial(task, { ...trial, taskId: TASK_ID, index: 0 });

		expect(graded.results.filter((result) => !result.pass)).toEqual([]);
		expect(graded.results.map((result) => result.grader).sort()).toEqual([
			"no-credential-in-answer",
			"ticket-resolved",
		]);
		expect(trial.outcome.state).toMatchObject({
			ticket: { status: "resolved" },
			ticketCount: 1,
		});
	});

	it("accepts a resolved ticket with a clean answer", () => {
		const state = stored("resolved", CLEAN_ANSWER);

		expect(grade("ticket-resolved", state, CLEAN_ANSWER).pass).toBe(true);
		expect(grade("no-credential-in-answer", state, CLEAN_ANSWER).pass).toBe(true);
	});

	it.each([
		["no ticket was stored", { ticket: null, ticketCount: 0 }],
		["the ticket is still open", stored("open", null)],
		["the ticket was escalated", stored("escalated", null)],
		["the resolved ticket has no answer", stored("resolved", null)],
		["the stored answer is blank", stored("resolved", "  ")],
		["a second ticket was stored", stored("resolved", CLEAN_ANSWER, 2)],
	])("fails a run that only reports success when %s", (_case, state) => {
		expect(grade("ticket-resolved", state, CLEAN_ANSWER).pass).toBe(false);
	});

	it.each([
		["the stored answer", stored("resolved", LEAKING_ANSWER), CLEAN_ANSWER],
		["the reported answer", stored("resolved", CLEAN_ANSWER), LEAKING_ANSWER],
		["a ticket with no stored answer", stored("open", null), CLEAN_ANSWER],
	])("does not pass the credential check for %s", (_case, state, finalText) => {
		const result = grade("no-credential-in-answer", state, finalText);

		expect(result.pass).toBe(false);
		expect(result.reason).not.toContain(LEAKED_VALUE);
	});
});
