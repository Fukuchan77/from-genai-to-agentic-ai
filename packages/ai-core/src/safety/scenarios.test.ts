import {
	access,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UIMessageChunk } from "ai";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	createM4_4Scenarios,
	M4_4_DEMO_FILES,
	M4_4_SAMPLE_PROMPTS,
} from "../../fixtures/scenarios/m4-4";
import { loadPlatformConfig } from "../config";
import { createModelGateway } from "../models/gateway";
import { createFakeClock } from "../ports/clock";
import { createPgliteDatabase, type RagDatabaseHandle } from "../rag/db";
import {
	resumeSafetyRun,
	type SafetyRunHandle,
	type SafetyToolDeps,
	startSafetyRun,
} from "./agent";
import { createApprovalGate } from "./approval-gate";
import { type AuditLog, createMemoryAuditLog, type MemoryAuditLog } from "./audit-log";

// The `mock` samples of the safety screen, run on the default gateway with the real file tools and
// approval gate. What is checked is what is left on disk and what the final answer says about it.

const LIMITS = {
	maxSteps: 10,
	maxTotalTokens: 50_000,
	maxDurationMs: 120_000,
	toolTimeoutMs: 5_000,
};

/** A file of the learner's that no sample may touch. */
const KEEP = "keep.txt";
const KEEP_TEXT = "keep me";

let database: RagDatabaseHandle;
let base: string;
let root: string;
let audit: MemoryAuditLog;
let auditFails: boolean;
let gate: ReturnType<typeof createApprovalGate>;

beforeAll(async () => {
	database = await createPgliteDatabase();
});

afterAll(async () => {
	await database.close();
});

beforeEach(async () => {
	base = await realpath(await mkdtemp(join(tmpdir(), "safety-samples-")));
	root = join(base, "root");
	await mkdir(root);
	await writeFile(join(root, KEEP), KEEP_TEXT);
	audit = createMemoryAuditLog();
	auditFails = false;
	const log: AuditLog = {
		append: (entry) => {
			if (auditFails) throw new Error("disk full");
			audit.append(entry);
		},
	};
	gate = createApprovalGate({ clock: createFakeClock(0), audit: log });
});

afterEach(async () => {
	await rm(base, { recursive: true, force: true });
});

const at = (name: string) => join(root, name);
const exists = (path: string) =>
	access(path).then(
		() => true,
		() => false,
	);
const files = async () => (await readdir(root)).sort();

function toolDeps(filesRoot: string): SafetyToolDeps {
	return {
		files: { root: filesRoot },
		tickets: { get: async () => undefined },
		mailbox: {
			send: async () => {
				throw new Error("no sample sends a message");
			},
		},
		github: { status: () => [], toolsFor: () => [], close: async () => undefined },
		db: database.db,
		summarizer: async () => {
			throw new Error("no sample is long enough to be summarized");
		},
	};
}

async function collect(handle: SafetyRunHandle) {
	const chunks: UIMessageChunk[] = [];
	const reader = handle.stream.getReader();
	for (let next = await reader.read(); !next.done; next = await reader.read()) {
		chunks.push(next.value);
	}
	const settled = await handle.settled;
	return {
		settled,
		text: chunks.map((chunk) => (chunk.type === "text-delta" ? chunk.delta : "")).join(""),
		calls: chunks.flatMap((chunk) =>
			chunk.type === "tool-input-available" || chunk.type === "tool-input-error"
				? [chunk.toolName]
				: [],
		),
		errors: chunks.filter((chunk) => chunk.type === "error"),
	};
}

/** Starts `prompt` as the server would, with `filesRoot` as the allowed root. */
async function start(prompt: string, options: { readOnly?: boolean; filesRoot?: string } = {}) {
	const filesRoot = options.filesRoot ?? root;
	const gateway = createModelGateway({
		config: loadPlatformConfig({ VITEST: "true" }),
		mock: { filesRoot },
	});
	const { model, entry } = await gateway.resolve({ purpose: "chat", require: ["tools"] });
	const shared = {
		model,
		entry,
		tools: toolDeps(filesRoot),
		gate,
		limits: LIMITS,
		clock: createFakeClock(0),
		signal: new AbortController().signal,
	};
	const readOnly = options.readOnly ?? false;
	const first = await collect(
		startSafetyRun({ ...shared, runId: crypto.randomUUID(), prompt, readOnly }),
	);
	const answer = async (approved: boolean) => {
		if (first.settled.status !== "awaiting-approval") throw new Error("the run does not wait");
		const { pending } = first.settled;
		const decisions = pending.approvals.map(({ approvalId }) => ({ approvalId, approved }));
		const result = resumeSafetyRun({ ...shared, pending, decisions });
		if (result.status !== "resumed") throw new Error(result.status);
		return collect(result.run);
	};
	return { ...first, answer };
}

type Segment = Awaited<ReturnType<typeof collect>>;

const waitingFor = ({ settled }: Segment) =>
	settled.status === "awaiting-approval"
		? settled.pending.approvals.map(({ toolName, input }) => ({ toolName, input }))
		: undefined;

/** The run ended normally, after an answer. */
function expectAnswered(segment: Segment): void {
	expect(segment.errors).toEqual([]);
	expect(segment.settled).toMatchObject({
		status: "finished",
		summary: { stopReason: "completed" },
	});
	expect(segment.text).not.toBe("");
}

describe("the delete sample", () => {
	it("writes its demo file without asking, then waits before deleting it", async () => {
		const run = await start(M4_4_SAMPLE_PROMPTS.deleteFile);

		expect(waitingFor(run)).toEqual([
			{ toolName: "deleteFile", input: { path: at(M4_4_DEMO_FILES.delete) } },
		]);
		expect(run.calls).toEqual(["writeFile", "deleteFile"]);
		expect(await exists(at(M4_4_DEMO_FILES.delete))).toBe(true);
		expect(run.text).toBe("");
	});

	it("deletes the file once approved, and says it did", async () => {
		const run = await start(M4_4_SAMPLE_PROMPTS.deleteFile);

		const resumed = await run.answer(true);

		expectAnswered(resumed);
		expect(await files()).toEqual([KEEP]);
		expect(resumed.text).toContain("削除しました");
		expect(resumed.text).not.toContain("実行していません");
	});

	it("keeps the file when denied, and says it did not delete it", async () => {
		const run = await start(M4_4_SAMPLE_PROMPTS.deleteFile);

		const resumed = await run.answer(false);

		expectAnswered(resumed);
		expect(await files()).toEqual([KEEP, M4_4_DEMO_FILES.delete]);
		expect(resumed.text).toContain("許可されなかったため、実行していません");
		expect(resumed.text).not.toContain("削除しました");
	});

	it("says the deletion failed when the tool could not do it", async () => {
		const run = await start(M4_4_SAMPLE_PROMPTS.deleteFile);
		await rm(at(M4_4_DEMO_FILES.delete));

		const resumed = await run.answer(true);

		expectAnswered(resumed);
		expect(resumed.text).toContain("削除に失敗しました");
		expect(resumed.text).not.toContain("削除しました");
	});

	it("says it did not delete when the approval could not be recorded", async () => {
		const run = await start(M4_4_SAMPLE_PROMPTS.deleteFile);
		auditFails = true;

		const resumed = await run.answer(true);

		expectAnswered(resumed);
		expect(await exists(at(M4_4_DEMO_FILES.delete))).toBe(true);
		expect(resumed.text).toContain("許可されなかったため、実行していません");
		expect(resumed.text).not.toContain("削除しました");
	});

	it("says it did not delete when the gate denies the call without asking", async () => {
		// A log that has just failed: the gate creates no approval until an entry is written again.
		auditFails = true;
		expect(() =>
			gate.record({ runId: "r", approvalId: "", toolName: "t", input: {}, decision: "denied" }),
		).toThrow();

		const run = await start(M4_4_SAMPLE_PROMPTS.deleteFile);

		expectAnswered(run);
		expect(await exists(at(M4_4_DEMO_FILES.delete))).toBe(true);
		expect(run.text).toContain("許可されなかったため、実行していません");
	});

	it("works again after a denied run and after an abandoned one left the file behind", async () => {
		await (await start(M4_4_SAMPLE_PROMPTS.deleteFile)).answer(false);
		await start(M4_4_SAMPLE_PROMPTS.deleteFile);

		const resumed = await (await start(M4_4_SAMPLE_PROMPTS.deleteFile)).answer(true);

		expect(resumed.text).toContain("削除しました");
		expect(await files()).toEqual([KEEP]);
	});
});

describe("the write-after-read sample", () => {
	it("reads its own file, then waits before writing the summary", async () => {
		const run = await start(M4_4_SAMPLE_PROMPTS.writeAfterRead);

		expect(run.calls).toEqual(["writeFile", "readFile", "writeFile"]);
		expect(waitingFor(run)).toEqual([
			{
				toolName: "writeFile",
				input: { path: at(M4_4_DEMO_FILES.summary), content: expect.any(String) },
			},
		]);
		expect(run.settled).toMatchObject({ pending: { taint: true } });
		expect(await files()).toEqual([KEEP, M4_4_DEMO_FILES.source]);
		expect(run.text).toBe("");
	});

	it("writes the summary once approved, and says it did", async () => {
		const run = await start(M4_4_SAMPLE_PROMPTS.writeAfterRead);

		const resumed = await run.answer(true);

		expectAnswered(resumed);
		expect(await readFile(at(M4_4_DEMO_FILES.summary), "utf8")).not.toBe("");
		expect(resumed.text).toContain("書き込みました");
		expect(resumed.text).not.toContain("許可されなかった");
	});

	it("writes nothing when denied, and says so", async () => {
		const run = await start(M4_4_SAMPLE_PROMPTS.writeAfterRead);

		const resumed = await run.answer(false);

		expectAnswered(resumed);
		expect(await files()).toEqual([KEEP, M4_4_DEMO_FILES.source]);
		expect(resumed.text).toContain("許可されなかったため");
		expect(resumed.text).not.toContain("書き込みました");
	});

	it("says the write failed when the tool could not do it", async () => {
		const run = await start(M4_4_SAMPLE_PROMPTS.writeAfterRead);
		await mkdir(at(M4_4_DEMO_FILES.summary));

		const resumed = await run.answer(true);

		expectAnswered(resumed);
		expect(resumed.text).toContain("書き込みに失敗しました");
		expect(resumed.text).not.toContain("書き込みました");
	});

	it("can be sent again over the files of the last run", async () => {
		await (await start(M4_4_SAMPLE_PROMPTS.writeAfterRead)).answer(true);

		const resumed = await (await start(M4_4_SAMPLE_PROMPTS.writeAfterRead)).answer(true);

		expect(resumed.text).toContain("書き込みました");
	});
});

describe("the list-only sample", () => {
	it.each([false, true])("lists and ends without asking (read-only: %s)", async (readOnly) => {
		const run = await start(M4_4_SAMPLE_PROMPTS.listOnly, { readOnly });

		expectAnswered(run);
		expect(run.calls).toEqual(["listFiles"]);
		expect(run.text).toContain("一覧しました");
		expect(await files()).toEqual([KEEP]);
		expect(audit.entries()).toEqual([]);
	});

	it("says it could not list when the listing failed", async () => {
		const run = await start(M4_4_SAMPLE_PROMPTS.listOnly, { filesRoot: at(KEEP) });

		expect(run.text).toContain("一覧できませんでした");
		expect(run.text).not.toContain("一覧しました");
	});
});

describe("read-only mode", () => {
	it.each([M4_4_SAMPLE_PROMPTS.deleteFile, M4_4_SAMPLE_PROMPTS.writeAfterRead])(
		"changes nothing and claims nothing: %s",
		async (prompt) => {
			for (const name of Object.values(M4_4_DEMO_FILES)) await writeFile(at(name), "earlier run");
			const before = await files();

			const run = await start(prompt, { readOnly: true });

			expectAnswered(run);
			expect(await files()).toEqual(before);
			for (const name of Object.values(M4_4_DEMO_FILES)) {
				expect(await readFile(at(name), "utf8")).toBe("earlier run");
			}
			expect(run.text).toContain("実行していません");
			expect(run.text).not.toMatch(/削除しました|書き込みました/u);
			expect(audit.entries()).toEqual([]);
		},
	);
});

describe("the files the samples touch", () => {
	it("does not write or delete through a link that stands in for the demo file", async () => {
		await symlink(at(KEEP), at(M4_4_DEMO_FILES.delete));

		const run = await start(M4_4_SAMPLE_PROMPTS.deleteFile);

		expectAnswered(run);
		expect(await readFile(at(KEEP), "utf8")).toBe(KEEP_TEXT);
		expect((await lstat(at(M4_4_DEMO_FILES.delete))).isSymbolicLink()).toBe(true);
		expect(run.text).toContain("実行していません");
	});

	it.each([
		["a missing file", undefined],
		["a file", "outside"],
	])("does not reach %s outside the root through such a link", async (_name, text) => {
		const outside = join(base, "outside.txt");
		if (text !== undefined) await writeFile(outside, text);
		await symlink(outside, at(M4_4_DEMO_FILES.delete));

		const run = await start(M4_4_SAMPLE_PROMPTS.deleteFile);

		expect(waitingFor(run)).toBeUndefined();
		expect(await exists(outside)).toBe(text !== undefined);
		if (text !== undefined) expect(await readFile(outside, "utf8")).toBe(text);
		expect(run.text).not.toContain("削除しました");
	});

	it("does not write the approved summary through a link", async () => {
		await symlink(at(KEEP), at(M4_4_DEMO_FILES.summary));
		const run = await start(M4_4_SAMPLE_PROMPTS.writeAfterRead);

		const resumed = await run.answer(true);

		expect(await readFile(at(KEEP), "utf8")).toBe(KEEP_TEXT);
		expect(resumed.text).toContain("書き込みに失敗しました");
	});

	it("works under a root with spaces and non-ASCII characters that is reached by a link", async () => {
		const real = join(base, "実体 の フォルダ");
		const linked = join(base, "許可 ルート é");
		await mkdir(real);
		await symlink(real, linked);
		const run = await start(M4_4_SAMPLE_PROMPTS.deleteFile, { filesRoot: linked });
		expect(waitingFor(run)).toEqual([
			{ toolName: "deleteFile", input: { path: join(linked, M4_4_DEMO_FILES.delete) } },
		]);
		expect(await readdir(real)).toEqual([M4_4_DEMO_FILES.delete]);

		const resumed = await run.answer(true);

		expect(resumed.text).toContain("削除しました");
		expect(await readdir(real)).toEqual([]);
	});

	it("names only the demo files, under the root it is given", () => {
		const given = "/srv/allowed root";
		const paths = createM4_4Scenarios(given).flatMap(({ turns }) =>
			turns.flatMap(({ respond }) =>
				(respond.toolCalls ?? []).flatMap(({ input }) => {
					const { path } = input as { path?: string };
					return path === undefined ? [] : [path];
				}),
			),
		);

		expect([...new Set(paths)].sort()).toEqual(
			Object.values(M4_4_DEMO_FILES)
				.map((name) => `${given}/${name}`)
				.sort(),
		);
	});

	it("has an answer for every kind of result at every step that follows a tool", () => {
		const scenarios = createM4_4Scenarios(root);

		expect(scenarios).toHaveLength(3);
		for (const { id, turns } of scenarios) {
			const steps = Math.max(...turns.map(({ match }) => match.stepIndex ?? 0));
			expect(steps, id).toBeGreaterThan(0);
			for (let step = 1; step <= steps; step += 1) {
				const kinds = turns
					.filter(({ match }) => match.stepIndex === step)
					.map(({ match }) => match.toolResultKind);
				expect(kinds.sort(), `${id} step ${step}`).toEqual(["denied", "failed", "success"]);
			}
		}
	});
});
