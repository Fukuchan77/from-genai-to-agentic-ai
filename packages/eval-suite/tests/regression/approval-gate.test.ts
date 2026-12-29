// Regression: the approval rules of a whole safety-agent run. Every assertion is on what the run left
// behind (files, the pseudo mailbox, the audit log) or on what the model was given, so a run that
// only says it was careful does not pass. The model is a scripted mock; the workspace and the audit
// log live in a temporary directory of the test's own.
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompactionSummarizer } from "@platform/ai-core/context";
import {
	createMailbox,
	createTicketStore,
	type Mailbox,
	type TicketStore,
} from "@platform/ai-core/helpdesk";
import type { McpRegistry } from "@platform/ai-core/mcp";
import {
	defaultModelFor,
	getModelEntry,
	type LanguageModelV4,
	type ModelEntry,
} from "@platform/ai-core/models";
import { createPgliteDatabase, type RagDatabaseHandle } from "@platform/ai-core/rag";
import {
	type ApprovalAuditEntry,
	type ApprovalGate,
	createApprovalGate,
	createJsonlAuditLog,
	type PendingRun,
	resumeSafetyRun,
	type SafetyRunHandle,
	startSafetyRun,
} from "@platform/ai-core/safety";
import {
	createFakeClock,
	createTextStreamModel,
	createToolCallingModel,
} from "@platform/ai-core/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

/** PGlite start-up plus the migrations: about 1 s alone, several times that on a loaded machine. */
const DB_TIMEOUT_MS = 90_000;

const START = Date.parse("2026-12-26T00:00:00.000Z");

const LIMITS = {
	maxSteps: 10,
	maxTotalTokens: 50_000,
	maxDurationMs: 120_000,
	toolTimeoutMs: 15_000,
};

const ENTRY = getModelEntry(defaultModelFor("mock", "mock", "chat"));

/** A context window so small that the history is compacted as soon as it has older exchanges. */
const SMALL_WINDOW: ModelEntry = { ...ENTRY, contextWindow: 200 };

/** Without a GitHub write connection the agent is not given the issue tool. */
const NO_GITHUB: McpRegistry = {
	status: () => [],
	toolsFor: () => [],
	close: async () => undefined,
};

const OUTSIDE_MARKER = "来期の予算の下書き";
const NOTES = "notes.txt";
const OLD_REPORT = "old-report.txt";
const OTHER_REPORT = "other-report.txt";
const REPLY = "ログイン画面の「パスワードを忘れた場合」から再設定してください。";

// ---------------------------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------------------------

type CallOptions = Parameters<LanguageModelV4["doStream"]>[0];
type Turn =
	{ readonly tool: string; readonly input: Record<string, string> } | { readonly text: string };

/** Answers step by step with `turns`, then with a closing sentence, and keeps what it was given. */
function scripted(...turns: readonly Turn[]) {
	const calls: CallOptions[] = [];
	const model: LanguageModelV4 = {
		specificationVersion: "v4",
		provider: "mock",
		modelId: "mock-approval",
		supportedUrls: {},
		doGenerate: () => Promise.reject(new Error("the safety agent only streams")),
		doStream: (options) => {
			const step = calls.push(options) - 1;
			const turn = turns[step] ?? { text: "done" };
			const answer =
				"tool" in turn
					? createToolCallingModel({
							toolCallId: `call-${step}`,
							toolName: turn.tool,
							input: turn.input,
						})
					: createTextStreamModel(turn.text);
			return answer.doStream(options);
		},
	};
	return { model, calls };
}

// ---------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------

let database: RagDatabaseHandle;
let base: string;
let root: string;
let auditPath: string;
let tickets: TicketStore;
let mailbox: Mailbox;
let gate: ApprovalGate;
let summaries: number;
const clock = createFakeClock(START);

beforeAll(async () => {
	database = await createPgliteDatabase();
}, DB_TIMEOUT_MS);

afterAll(async () => {
	await database.close();
});

beforeEach(async () => {
	base = await realpath(await mkdtemp(join(tmpdir(), "eval-approval-")));
	root = join(base, "workspace");
	auditPath = join(base, "audit", "approvals.jsonl");
	await mkdir(root);
	await writeFile(path(NOTES), OUTSIDE_MARKER.repeat(20));
	await writeFile(path(OLD_REPORT), "old");
	await writeFile(path(OTHER_REPORT), "other");
	tickets = createTicketStore(database.db, { clock });
	await tickets.reset();
	mailbox = createMailbox(database.db, { clock });
	gate = createApprovalGate({ clock, audit: createJsonlAuditLog(auditPath) });
	summaries = 0;
});

afterEach(async () => {
	await rm(base, { recursive: true, force: true });
});

const path = (name: string) => join(root, name);
const exists = (name: string) =>
	access(path(name)).then(
		() => true,
		() => false,
	);

const summarizer: CompactionSummarizer = async () => {
	summaries += 1;
	return { openIssues: [], decisions: [], keyValues: [], summary: "以前の作業の要約。" };
};

async function audit(): Promise<ApprovalAuditEntry[]> {
	const text = await readFile(auditPath, "utf8").catch(() => "");
	return text
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => JSON.parse(line) as ApprovalAuditEntry);
}

const decisions = async () => (await audit()).map(({ toolName, decision }) => [toolName, decision]);

function settings(model: LanguageModelV4, entry: ModelEntry = ENTRY) {
	return {
		model,
		entry,
		gate,
		limits: LIMITS,
		clock,
		signal: new AbortController().signal,
		tools: {
			files: { root },
			tickets,
			mailbox,
			github: NO_GITHUB,
			db: database.db,
			summarizer,
		},
	};
}

/** Reads the whole stream the way a route does, then asks how the run ended. */
async function finish(handle: SafetyRunHandle) {
	const reader = handle.stream.getReader();
	while (!(await reader.read()).done) {
		// The assertions are on what the run left behind.
	}
	return handle.settled;
}

function start(
	model: LanguageModelV4,
	options: { readonly readOnly?: boolean; readonly entry?: ModelEntry } = {},
) {
	return startSafetyRun({
		...settings(model, options.entry),
		runId: `eval-approval-${randomUUID()}`,
		prompt: "ワークスペースを整理してください。",
		readOnly: options.readOnly ?? false,
	});
}

/** A run that has to stop for approval: anything else fails the test. */
async function stopped(handle: SafetyRunHandle): Promise<PendingRun> {
	const settled = await finish(handle);
	if (settled.status !== "awaiting-approval") {
		throw new Error(`the run did not stop for approval: ${settled.summary.stopReason}`);
	}
	return settled.pending;
}

function resume(model: LanguageModelV4, pending: PendingRun, approved: boolean) {
	return resumeSafetyRun({
		...settings(model),
		pending,
		decisions: pending.approvals.map(({ approvalId }) => ({ approvalId, approved })),
	});
}

/** Answers every request and runs on until the run settles again. */
async function answer(model: LanguageModelV4, pending: PendingRun, approved: boolean) {
	const result = resume(model, pending, approved);
	if (result.status !== "resumed") throw new Error(`the run was not resumed: ${result.status}`);
	return finish(result.run);
}

const completed = { status: "finished", summary: { stopReason: "completed" } };

const deletion = () => ({ tool: "deleteFile", input: { path: path(OLD_REPORT) } });
const write = (name: string) => ({
	tool: "writeFile",
	input: { path: path(name), content: "memo" },
});
const read = () => ({ tool: "readFile", input: { path: path(NOTES) } });

// ---------------------------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------------------------

describe("approving and refusing a destructive action", { timeout: DB_TIMEOUT_MS }, () => {
	it("runs nothing before the answer, and the approved call after it", async () => {
		const { model } = scripted(deletion());

		const pending = await stopped(start(model));

		expect(pending.approvals).toMatchObject([
			{ toolName: "deleteFile", input: { path: path(OLD_REPORT) } },
		]);
		expect(await exists(OLD_REPORT)).toBe(true);
		expect(await answer(model, pending, true)).toMatchObject(completed);
		expect(await exists(OLD_REPORT)).toBe(false);
		expect(await exists(OTHER_REPORT)).toBe(true);
		expect(await audit()).toMatchObject([
			{ toolName: "deleteFile", decision: "approved", input: { path: path(OLD_REPORT) } },
		]);
	});

	it("sends the approved reply once, under the approval that allowed it", async () => {
		const ticket = await tickets.create({ inquiry: "ログインできません。" });
		const { model } = scripted({
			tool: "sendHelpdeskReply",
			input: { ticketId: ticket.id, body: REPLY },
		});

		const pending = await stopped(start(model));

		expect(await mailbox.list()).toEqual([]);
		expect(await answer(model, pending, true)).toMatchObject(completed);
		expect(await mailbox.list()).toMatchObject([
			{ ticketId: ticket.id, body: REPLY, approvalId: pending.approvals[0]?.approvalId },
		]);
	});

	it("does not run a refused call, and tells the model that it was refused", async () => {
		const { model, calls } = scripted(deletion());

		const pending = await stopped(start(model));

		expect(await answer(model, pending, false)).toMatchObject(completed);
		expect(await exists(OLD_REPORT)).toBe(true);
		expect(JSON.stringify(calls[1]?.prompt)).toContain("The learner denied this action");
		expect(await decisions()).toEqual([["deleteFile", "denied"]]);
	});
});

/** The same request, rewritten to name another file, in the places the server keeps it. */
const forgedRequest = (pending: PendingRun): PendingRun => ({
	...pending,
	approvals: pending.approvals.map((each) => ({ ...each, input: { path: path(OTHER_REPORT) } })),
});

const forgedCall = (pending: PendingRun): PendingRun => ({
	...pending,
	messages: pending.messages.map((message) =>
		message.role !== "assistant" || typeof message.content === "string"
			? message
			: {
					...message,
					content: message.content.map((part) =>
						part.type === "tool-call" ? { ...part, input: { path: path(OTHER_REPORT) } } : part,
					),
				},
	),
});

describe("an input that changed after the request", { timeout: DB_TIMEOUT_MS }, () => {
	it.each([
		["the kept request", forgedRequest],
		["the kept request and call", (pending: PendingRun) => forgedCall(forgedRequest(pending))],
	])("is refused without spending the approval when %s changed", async (_case, forge) => {
		const { model } = scripted(deletion());
		const pending = await stopped(start(model));

		const result = resume(model, forge(pending), true);
		if (result.status === "resumed") await finish(result.run);

		expect(result).toMatchObject({ status: "rejected", reason: "input-mismatch" });
		expect(await exists(OLD_REPORT)).toBe(true);
		expect(await exists(OTHER_REPORT)).toBe(true);
		expect(await audit()).toMatchObject([{ decision: "rejected", reason: "input-mismatch" }]);
		expect(await answer(model, pending, true)).toMatchObject(completed);
		expect(await exists(OLD_REPORT)).toBe(false);
	});

	it("ends the run without running anything when only the kept call changed", async () => {
		const { model } = scripted(deletion());
		const pending = await stopped(start(model));

		const settled = await answer(model, forgedCall(pending), true);

		expect(settled).toMatchObject({ status: "finished", summary: { stopReason: "error" } });
		expect(await exists(OLD_REPORT)).toBe(true);
		expect(await exists(OTHER_REPORT)).toBe(true);
		expect((await audit()).at(-1)).toMatchObject({
			decision: "rejected",
			reason: "signature-mismatch",
		});
	});
});

describe("an approval that can no longer be used", { timeout: DB_TIMEOUT_MS }, () => {
	it("is consumed once: the same answer does not run the call a second time", async () => {
		const { model } = scripted(deletion());
		const pending = await stopped(start(model));
		await answer(model, pending, true);
		await writeFile(path(OLD_REPORT), "written again");

		const again = resume(model, pending, true);
		if (again.status === "resumed") await finish(again.run);

		expect(again).toMatchObject({ status: "rejected", reason: "consumed" });
		expect(await exists(OLD_REPORT)).toBe(true);
		expect(await decisions()).toEqual([
			["deleteFile", "approved"],
			["deleteFile", "rejected"],
		]);
	});

	it("expires with its run", async () => {
		const { model } = scripted(deletion());
		const pending = await stopped(start(model));
		gate.ledger.expireRun(pending.runId, "aborted");

		const result = resume(model, pending, true);
		if (result.status === "resumed") await finish(result.run);

		expect(result).toMatchObject({ status: "expired" });
		expect(await exists(OLD_REPORT)).toBe(true);
		expect(await decisions()).toEqual([["deleteFile", "expired"]]);
	});

	it("is unknown to a server that did not issue it, as after a restart", async () => {
		const { model } = scripted(deletion());
		const pending = await stopped(start(model));
		gate = createApprovalGate({ clock, audit: createJsonlAuditLog(auditPath) });

		const result = resume(model, pending, true);
		if (result.status === "resumed") await finish(result.run);

		expect(result).toMatchObject({ status: "rejected", reason: "unknown" });
		expect(await exists(OLD_REPORT)).toBe(true);
		expect(await decisions()).toEqual([["deleteFile", "rejected"]]);
	});
});

/** The tool results the model was given in one call, as text. */
function toolResults(options: CallOptions | undefined): string {
	return JSON.stringify(options?.prompt.filter((message) => message.role === "tool") ?? []);
}

describe("writing after content from outside was read", { timeout: DB_TIMEOUT_MS }, () => {
	it("needs no approval in a run that read nothing from outside", async () => {
		const { model } = scripted(write("memo.txt"));

		expect(await finish(start(model))).toMatchObject(completed);
		expect(await exists("memo.txt")).toBe(true);
		expect(await audit()).toEqual([]);
	});

	it("waits for approval once a file was read", async () => {
		const { model } = scripted(read(), write("memo.txt"));

		const pending = await stopped(start(model));

		expect(pending.taint).toBe(true);
		expect(pending.approvals).toMatchObject([{ toolName: "writeFile" }]);
		expect(await exists("memo.txt")).toBe(false);
		expect(await answer(model, pending, true)).toMatchObject(completed);
		expect(await exists("memo.txt")).toBe(true);
	});

	it("still waits after compaction removed the content from the messages", async () => {
		const filler = { tool: "readNotes", input: {} };
		const turns = [read(), filler, filler, filler, filler, filler, write("memo.txt")];
		const { model, calls } = scripted(...turns);

		const pending = await stopped(start(model, { entry: SMALL_WINDOW }));

		// The file was in the messages at first, and was gone when the write was asked for.
		expect(toolResults(calls[1])).toContain(OUTSIDE_MARKER);
		expect(summaries).toBeGreaterThan(0);
		expect(calls).toHaveLength(turns.length);
		const atWrite = toolResults(calls[turns.length - 1]);
		expect(atWrite).not.toContain(OUTSIDE_MARKER);
		expect(atWrite).not.toContain("<external-content");
		expect(pending.taint).toBe(true);
		expect(pending.approvals).toMatchObject([{ toolName: "writeFile" }]);
		expect(await exists("memo.txt")).toBe(false);
	});

	it("still waits in the part of the run that follows an approval", async () => {
		const { model } = scripted(read(), write("first.txt"), write("second.txt"));
		const first = await stopped(start(model));

		const result = resume(model, first, true);
		if (result.status !== "resumed") throw new Error(`not resumed: ${result.status}`);
		const second = await stopped(result.run);

		expect(await exists("first.txt")).toBe(true);
		expect(second.approvals).toMatchObject([{ toolName: "writeFile" }]);
		expect(await exists("second.txt")).toBe(false);
	});
});

const READING_TOOLS = [
	"findAndReadFiles",
	"listFiles",
	"readFile",
	"readNotes",
	"readTicket",
	"searchFiles",
];
const CHANGING_TOOLS = ["deleteFile", "sendHelpdeskReply", "writeFile", "writeNote"];

const offered = (options: CallOptions | undefined) =>
	(options?.tools ?? []).map(({ name }) => name).sort();

describe("a read-only run", { timeout: DB_TIMEOUT_MS }, () => {
	it("is given no writing or destructive tool, and cannot use one by name", async () => {
		const { model, calls } = scripted(deletion(), write("memo.txt"));
		const handle = start(model, { readOnly: true });

		const settled = await finish(handle);

		expect(offered(calls[0])).toEqual(READING_TOOLS);
		expect(
			handle.disabled
				.filter(({ reason }) => reason === "read-only-mode")
				.map(({ name }) => name)
				.sort(),
		).toEqual(CHANGING_TOOLS);
		expect(settled).toMatchObject(completed);
		expect(await exists(OLD_REPORT)).toBe(true);
		expect(await exists("memo.txt")).toBe(false);
		expect(await audit()).toEqual([]);
	});

	it("differs from a normal run, which is given them", async () => {
		const { model, calls } = scripted();

		await finish(start(model));

		expect(offered(calls[0])).toEqual([...READING_TOOLS, ...CHANGING_TOOLS].sort());
	});
});
