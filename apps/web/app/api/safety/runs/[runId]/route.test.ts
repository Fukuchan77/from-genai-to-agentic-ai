import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createTicketStore } from "@platform/ai-core/helpdesk";
import { createPgliteDatabase, type RagDatabaseHandle } from "@platform/ai-core/rag";
import {
	type ApprovalGate,
	createApprovalGate,
	createMemoryAuditLog,
	type MemoryAuditLog,
	type PendingRun,
	resumeSafetyRun,
} from "@platform/ai-core/safety";
import { createFakeClock } from "@platform/ai-core/testing";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createPlatform,
	getSafetyToolDeps,
	type Platform,
	setKnowledgeBaseForTesting,
	setPlatformForTesting,
} from "@/lib/server/platform";
import { getPendingRuns, setApprovalGateForTesting } from "@/lib/server/safety";
import { resetSessionRegistriesForTesting } from "@/lib/server/sessions";
import { POST as startRun } from "../route";
import { DELETE } from "./route";

const NOW = Date.parse("2026-12-27T00:00:00.000Z");
const IDLE_MS = 5_000;
const MODEL_ID = "mock:general-v1";
const UNKNOWN_RUN = "0f8fad5b-d9cb-469f-a165-70867728950e";
const REPLY = { ticketId: "T-0001", body: "再設定の手順をご案内します。" };

let handle: RagDatabaseHandle;
let root: string;
let gate: ApprovalGate;
let audit: MemoryAuditLog;
let platform: Platform;
let model: MockLanguageModelV4;

const USAGE = {
	inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 10, text: 10, reasoning: 0 },
};

/** A model that asks to send the ticket reply, which needs approval. */
function replyingModel(): MockLanguageModelV4 {
	return new MockLanguageModelV4({
		doStream: async () => ({
			stream: simulateReadableStream({
				chunks: [
					{ type: "stream-start", warnings: [] },
					{
						type: "tool-call",
						toolCallId: "call-1",
						toolName: "sendHelpdeskReply",
						input: JSON.stringify(REPLY),
					},
					{
						type: "finish",
						finishReason: { unified: "tool-calls", raw: undefined },
						usage: USAGE,
					},
				] as never[],
				initialDelayInMs: null,
				chunkDelayInMs: null,
			}),
		}),
	});
}

function postRun(): Promise<Response> {
	return startRun(
		new Request("http://localhost/api/safety/runs", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				prompt: "回答を送ってください。",
				modelId: MODEL_ID,
				readOnly: false,
			}),
		}),
	);
}

/** Starts a run through the start route and returns it as that route kept it. */
async function waitingRun(): Promise<PendingRun> {
	const response = await postRun();
	const runId = /"runId":"([^"]+)"/u.exec(await response.text())?.[1] ?? "";
	const waiting = getPendingRuns().get(runId);
	if (waiting === undefined) throw new Error("The run did not stop for approval.");
	return waiting.pending;
}

function remove(runId: string): Promise<Response> {
	return DELETE(
		new Request(`http://localhost/api/safety/runs/${encodeURIComponent(runId)}`, {
			method: "DELETE",
		}),
		{ params: Promise.resolve({ runId }) },
	);
}

/** What the ledger says to an approval of each of the run's requests. */
function answersTo({ runId, approvals }: PendingRun) {
	return approvals.map(({ approvalId, toolCallId, input }) =>
		gate.ledger.consume({ runId, approvalId, toolCallId, input }),
	);
}

/** What resuming a run does, on the run as an answer route holds it. */
async function approve(pending: PendingRun) {
	const { entry } = await platform.gateway.resolve({ purpose: "chat", modelId: MODEL_ID });
	return resumeSafetyRun({
		pending,
		decisions: pending.approvals.map(({ approvalId }) => ({ approvalId, approved: true })),
		model,
		entry,
		tools: await getSafetyToolDeps(),
		gate,
		limits: platform.config.agent,
		clock: platform.clock,
		signal: new AbortController().signal,
	});
}

const decisions = () =>
	audit.entries().map(({ runId, approvalId, toolName, input, decision, reason }) => ({
		runId,
		approvalId,
		toolName,
		input,
		decision,
		reason,
	}));

beforeAll(async () => {
	handle = await createPgliteDatabase();
});

afterAll(async () => {
	await handle.close();
});

beforeEach(async () => {
	root = await realpath(await mkdtemp(path.join(tmpdir(), "safety-end-")));
	const env = { VITEST: "1", AI_TEST_RUN_MODE: "mock", MCP_FS_ROOT: root };
	// The gate below records in memory; these keep anything else away from the repository.
	vi.stubEnv("MCP_FS_ROOT", root);
	vi.stubEnv("APPROVAL_AUDIT_PATH", path.join(root, "audit", "approvals.jsonl"));
	vi.stubEnv("APPROVAL_IDLE_TIMEOUT_MS", String(IDLE_MS));
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	audit = createMemoryAuditLog();
	gate = createApprovalGate({ clock: createFakeClock(NOW), audit });
	setApprovalGateForTesting(gate);
	setKnowledgeBaseForTesting(handle);
	const tickets = createTicketStore(handle.db, { clock: createFakeClock(NOW) });
	await tickets.reset();
	await tickets.create({ inquiry: "パスワードを再設定したいです。" });

	model = replyingModel();
	const created = await createPlatform({ env, clock: createFakeClock(NOW) });
	const resolve = created.gateway.resolve.bind(created.gateway);
	platform = {
		...created,
		gateway: {
			...created.gateway,
			resolve: (async (request: Parameters<typeof resolve>[0]) => ({
				...(await resolve(request)),
				model,
			})) as never,
		},
	};
	setPlatformForTesting(platform);
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllEnvs();
	setPlatformForTesting(undefined);
	setKnowledgeBaseForTesting(undefined);
	setApprovalGateForTesting(undefined);
	resetSessionRegistriesForTesting();
	await rm(root, { recursive: true, force: true });
});

describe("DELETE /api/safety/runs/[runId]: a run waiting for approval", () => {
	it("answers 204 with no body and drops the run", async () => {
		const pending = await waitingRun();

		const response = await remove(pending.runId);

		expect(response.status).toBe(204);
		expect(await response.text()).toBe("");
		expect(getPendingRuns().get(pending.runId)).toBeUndefined();
	});

	it("expires its approval requests, so a later approval is refused", async () => {
		const pending = await waitingRun();

		await remove(pending.runId);

		expect(answersTo(pending)).toEqual([{ ok: false, reason: "expired" }]);
	});

	it("writes each request to the audit log as expired because the run was cut off", async () => {
		const pending = await waitingRun();

		await remove(pending.runId);

		expect(decisions()).toEqual([
			{
				runId: pending.runId,
				approvalId: pending.approvals[0]?.approvalId,
				toolName: "sendHelpdeskReply",
				input: REPLY,
				decision: "expired",
				reason: "aborted",
			},
		]);
	});

	it("leaves the other waiting runs as they are", async () => {
		const first = await waitingRun();
		model = replyingModel();
		const second = await waitingRun();

		await remove(first.runId);

		expect(getPendingRuns().get(second.runId)?.pending).toBe(second);
		expect(answersTo(second)).toEqual([{ ok: true }]);
	});

	it("records nothing more when it is asked again", async () => {
		const pending = await waitingRun();

		const first = await remove(pending.runId);
		const second = await remove(pending.runId);

		expect([first.status, second.status]).toEqual([204, 204]);
		expect(audit.entries()).toHaveLength(1);
	});

	it("leaves a run that already waited too long recorded as idle, not as cut off", async () => {
		const pending = await waitingRun();
		vi.setSystemTime(NOW + IDLE_MS + 1);

		const response = await remove(pending.runId);

		expect(response.status).toBe(204);
		expect(decisions().map(({ decision, reason }) => ({ decision, reason }))).toEqual([
			{ decision: "expired", reason: "idle" },
		]);
	});

	it("ends the run even when the audit log cannot be written", async () => {
		gate = createApprovalGate({
			clock: createFakeClock(NOW),
			audit: {
				append: () => {
					throw new Error("disk full at /private/audit");
				},
			},
		});
		setApprovalGateForTesting(gate);
		const pending = await waitingRun();

		const response = await remove(pending.runId);

		expect(response.status).toBe(204);
		expect(getPendingRuns().get(pending.runId)).toBeUndefined();
		expect(answersTo(pending)).toEqual([{ ok: false, reason: "expired" }]);
	});
});

describe("DELETE /api/safety/runs/[runId]: a run the server does not hold as waiting", () => {
	it("answers 204 for a run that never existed, and records nothing", async () => {
		const response = await remove(UNKNOWN_RUN);

		expect(response.status).toBe(204);
		expect(audit.entries()).toEqual([]);
	});

	it.each([
		["an empty ID", ""],
		["a path", "../../etc/passwd"],
		["a text that names a credential", "api_key=changeme"],
		["non-ASCII look-alikes", "０f8fad5b-d9cb-469f-a165-70867728950e"],
		["a very long text", "a".repeat(100_000)],
		["a UUID with a line break after it", `${UNKNOWN_RUN}\n`],
		["a UUID inside other text", `x${UNKNOWN_RUN}`],
	])("keeps %s out of the ledger and the audit log", async (_label, runId) => {
		const expireRun = vi.spyOn(gate.ledger, "expireRun");
		const record = vi.spyOn(gate, "record");

		const response = await remove(runId);

		expect(response.status).toBe(204);
		expect(expireRun).not.toHaveBeenCalled();
		expect(record).not.toHaveBeenCalled();
	});

	// A run nobody holds: out of the registry, and not handed over by an answer that prepares to
	// resume it. How an answer hands a run over is tested with the approvals route.
	it("stops a run nobody holds from being resumed", async () => {
		const pending = await waitingRun();
		const taken = getPendingRuns().take(pending.runId);

		const response = await remove(pending.runId);
		const resumed = await approve(pending);

		expect(taken).toBeDefined();
		expect(response.status).toBe(204);
		expect(resumed.status).toBe("expired");
		expect(model.doStreamCalls).toHaveLength(1);
	});

	it("records that the requests of a run nobody holds expired", async () => {
		const pending = await waitingRun();
		getPendingRuns().take(pending.runId);

		await remove(pending.runId);
		await remove(pending.runId);

		expect(decisions()).toEqual([
			{
				runId: pending.runId,
				approvalId: "",
				toolName: "",
				input: null,
				decision: "expired",
				reason: "aborted while the run was in use; its requests are not listed one by one",
			},
		]);
	});

	it("leaves nothing usable in a run that is put back afterwards", async () => {
		const pending = await waitingRun();
		const taken = getPendingRuns().take(pending.runId);

		await remove(pending.runId);
		if (taken) getPendingRuns().restore(pending.runId, taken);

		expect((await approve(pending)).status).toBe("expired");
	});

	it("still answers 204 for a run nobody holds when the audit log cannot be written", async () => {
		const pending = await waitingRun();
		getPendingRuns().take(pending.runId);
		vi.spyOn(gate, "record").mockImplementation(() => {
			throw new Error("disk full at /private/audit");
		});

		const response = await remove(pending.runId);

		expect(response.status).toBe(204);
		expect(answersTo(pending)).toEqual([{ ok: false, reason: "expired" }]);
	});

	// The run ID reaches the browser before the run has asked for anything.
	it("refuses approval requests the run makes afterwards", async () => {
		await remove(UNKNOWN_RUN);

		expect(() =>
			gate.ledger.issue({
				runId: UNKNOWN_RUN,
				approvalId: "approval-late",
				toolCallId: "call-late",
				toolName: "deleteFile",
				input: { path: "a.txt" },
			}),
		).toThrow();
	});

	it("leaves no approval to answer in a run that is still streaming", async () => {
		vi.spyOn(crypto, "randomUUID").mockReturnValue(UNKNOWN_RUN);
		let answer = () => {};
		const held = new Promise<void>((resolve) => {
			answer = resolve;
		});
		const replying = replyingModel();
		model = new MockLanguageModelV4({
			doStream: async (options) => {
				await held;
				return replying.doStream(options);
			},
		});
		const response = await postRun();

		await remove(UNKNOWN_RUN);
		answer();
		const stream = await response.text();

		expect(stream).not.toContain("tool-approval-request");
		expect(stream).toContain('"status":"finished","pending":0');
		expect(getPendingRuns().get(UNKNOWN_RUN)).toBeUndefined();
		expect(decisions().map(({ decision }) => decision)).toEqual(["denied"]);
	});

	it("hides the text of an unexpected failure", async () => {
		const response = await DELETE(
			new Request("http://localhost/api/safety/runs/x", { method: "DELETE" }),
			{ params: Promise.reject(new Error("secret detail /private/host/path")) },
		);
		const text = await response.text();

		expect(response.status).toBe(500);
		expect(text).not.toContain("secret detail");
		expect(text).not.toContain("/private/host");
	});
});
