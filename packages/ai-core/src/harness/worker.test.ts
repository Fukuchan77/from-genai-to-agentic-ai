import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import type { LoopLimits } from "../agents";
import { PlatformError } from "../errors";
import { defineScenario, type ScenarioToolCall, type ScenarioTurn } from "../mock/scenario";
import { createScenarioModel } from "../mock/scenario-model";
import { createFakeClock, type FakeClock } from "../ports/clock";
import type { WorkspaceSession } from "../ports/workspace-sandbox";
import { type ApprovalGate, createApprovalGate } from "../safety/approval-gate";
import { createMemoryAuditLog } from "../safety/audit-log";
import {
	createFakeWorkspaceSandbox,
	type FakeWorkspaceRecord,
	type FakeWorkspaceScript,
} from "../sandbox/fake-workspace";
import { CanonicalFeatureList, type Feature } from "./feature-list";
import { createProgressLog, type ProgressLog } from "./progress-log";
import { WORKER_PROMPT } from "./prompts";
import { CanonicalVerificationScripts } from "./verification-scripts";
import {
	type RunWorkerSessionParams,
	runWorkerSession,
	WORKER_DESCRIPTION_MAX_CHARS,
	WORKER_SECTION_MAX_CHARS,
} from "./worker";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const LIMITS: LoopLimits = {
	maxSteps: 10,
	maxTotalTokens: 50_000,
	maxDurationMs: 60_000,
	toolTimeoutMs: 15_000,
};

const PICK_ONE = "passes が false の機能を 1 つだけ選んで";
const NOTES = "# 準備メモ\n\nsub から取り組むとよいです。\n";
const INITIAL_SUBJECT = "Initial harness commit";

const feature = (id: string, passes = false, description = `機能 ${id}`): Feature => ({
	id,
	description,
	verify: `tests/${id}.test.mjs`,
	passes,
});
const testFor = (id: string): string => `// verification test of ${id}\n`;
/** `add` passed in an earlier session; `sub` and `mul` are still open. */
const FEATURES: readonly Feature[] = [feature("add", true), feature("sub"), feature("mul")];

const writeFile = (path: string, content: string): ScenarioToolCall => ({
	toolName: "writeFile",
	input: { path, content },
});
const runCommand = (...argv: string[]): ScenarioToolCall => ({
	toolName: "runCommand",
	input: { argv },
});
const mark = (featureId: string): ScenarioToolCall => ({
	toolName: "markFeaturePassing",
	input: { featureId },
});

/** A model that makes one step of calls per entry and then answers in text. */
function workerModel(...steps: ScenarioToolCall[][]): MockLanguageModelV4 {
	const turns: ScenarioTurn[] = steps.map((toolCalls, stepIndex) => ({
		match: { stepIndex },
		respond: { toolCalls },
	}));
	turns.push({ match: { stepIndex: steps.length }, respond: { text: "終わります。" } });
	return createScenarioModel({
		purpose: "chat",
		scenarios: [defineScenario({ id: "harness/worker-test", turns })],
	});
}

/** The user message of the first model call. */
function userText(model: MockLanguageModelV4): string {
	const message = model.doGenerateCalls[0]?.prompt.find((item) => item.role === "user");
	if (message?.role !== "user") throw new Error("no user message");
	return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

function section(text: string, tag: string): string {
	const start = text.indexOf(`<${tag}>\n`);
	const end = text.indexOf(`\n</${tag}>`);
	if (start < 0 || end < 0) throw new Error(`no ${tag} section`);
	return text.slice(start + tag.length + 3, end);
}

/** The fake session with some calls replaced. */
function patched(session: WorkspaceSession, patch: Partial<WorkspaceSession>): WorkspaceSession {
	return {
		exec: (argv, options) => session.exec(argv, options),
		writeFile: (path, bytes) => session.writeFile(path, bytes),
		readFile: (path) => session.readFile(path),
		exportFile: (path) => session.exportFile(path),
		close: () => session.close(),
		...patch,
	};
}

/** The container workspace takes only absolute paths below `/work/`; the fake alone would not. */
function strict(session: WorkspaceSession): WorkspaceSession {
	const check = (path: string): string => {
		if (!path.startsWith("/work/")) throw new Error(`refused: ${path}`);
		return path;
	};
	return patched(session, {
		writeFile: async (path, bytes) => session.writeFile(check(path), bytes),
		readFile: async (path) => session.readFile(check(path)),
		exportFile: async (path) => session.exportFile(check(path)),
	});
}

interface SetupOptions {
	readonly features?: readonly Feature[];
	readonly script?: FakeWorkspaceScript;
	readonly limits?: Partial<LoopLimits>;
	readonly notes?: string;
	readonly subject?: string;
	/** False leaves the workspace without a git repository. */
	readonly repository?: boolean;
}

interface Fixture {
	readonly params: RunWorkerSessionParams;
	/** The strict session the run gets. */
	readonly session: WorkspaceSession;
	readonly record: FakeWorkspaceRecord;
	readonly clock: FakeClock;
	readonly audit: ReturnType<typeof createMemoryAuditLog>;
	readonly featureList: CanonicalFeatureList;
	readonly progressLog: ProgressLog;
}

async function fixture(model: MockLanguageModelV4, options: SetupOptions = {}): Promise<Fixture> {
	const features = options.features ?? FEATURES;
	const provider = createFakeWorkspaceSandbox({
		verify: Object.fromEntries(features.map(({ id }) => [id, { kind: "pass" as const }])),
		...options.script,
	});
	const raw = await provider.create({ timeoutMs: 60_000 });
	const record = provider.sessions[0] as FakeWorkspaceRecord;
	const featureList = new CanonicalFeatureList({ features });
	const scripts = new CanonicalVerificationScripts();
	for (const { id } of features) scripts.register(id, encode(testFor(id)));

	// What the Initializer and the earlier sessions left in the repository.
	const work = { cwd: "/work", timeoutMs: 1_000 };
	await raw.writeFile(
		"/work/feature_list.json",
		encode(featureList.compareWithCopy("").restoreContent),
	);
	for (const { id } of features) {
		await raw.writeFile(`/work/tests/${id}.test.mjs`, encode(testFor(id)));
	}
	await raw.writeFile("/work/progress.md", encode(options.notes ?? NOTES));
	if (options.repository !== false) {
		await raw.exec(["git", "init", "-b", "main"], work);
		await raw.exec(["git", "add", "-A"], work);
		await raw.exec(["git", "commit", "-m", options.subject ?? INITIAL_SUBJECT], work);
	}

	const clock = createFakeClock(1_000);
	const audit = createMemoryAuditLog();
	const progressLog = createProgressLog();
	const session = strict(raw);
	const params: RunWorkerSessionParams = {
		session,
		featureList,
		scripts,
		progressLog,
		model,
		limits: { ...LIMITS, ...options.limits },
		verifyTimeoutMs: 20_000,
		gate: createApprovalGate({ clock, audit }),
		clock,
		signal: new AbortController().signal,
	};
	return { params, session, record, clock, audit, featureList, progressLog };
}

const passing = (featureList: CanonicalFeatureList): string[] =>
	featureList
		.snapshot()
		.features.filter((item) => item.passes)
		.map((item) => item.id);

const workspaceText = (record: FakeWorkspaceRecord, path: string): string =>
	decode(record.files.get(path));

const executed = (record: FakeWorkspaceRecord): string[] =>
	record.history.flatMap((event) => (event.kind === "exec" ? [event.argv.join(" ")] : []));

describe("runWorkerSession: regression check", () => {
	const regressed: FakeWorkspaceScript = {
		verify: { add: { kind: "fail" }, sub: { kind: "pass" } },
	};

	it("verifies the passing features before the agent's first step", async () => {
		const model = workerModel();
		const { params, session } = await fixture(model, {
			features: [feature("add", true), feature("neg", true), feature("sub")],
		});
		const events: string[] = [];
		const generate = model.doGenerate.bind(model);
		model.doGenerate = async (options) => {
			events.push("model");
			return generate(options);
		};
		const watched = patched(session, {
			exec: async (argv, options) => {
				if (argv[0] === "node") events.push(`verify ${argv[2]}`);
				return session.exec(argv, options);
			},
		});

		await runWorkerSession({ ...params, session: watched });

		expect(events).toEqual(["verify tests/add.test.mjs", "verify tests/neg.test.mjs", "model"]);
	});

	it("resets a feature whose test fails and records the regression", async () => {
		const model = workerModel();
		const { params, record, featureList, progressLog } = await fixture(model, {
			script: regressed,
		});

		const result = await runWorkerSession(params);

		expect(result.regressed).toEqual(["add"]);
		expect(passing(featureList)).toEqual([]);
		expect(progressLog.render()).toContain("- Regression: add (passes reset to false)");
		expect(workspaceText(record, "progress.md")).toBe(progressLog.render());
		const listed = JSON.parse(section(userText(model), "feature-list")) as {
			features: Feature[];
		};
		expect(listed.features[0]).toMatchObject({ id: "add", passes: false });
		expect(section(userText(model), "progress-log")).toContain("Regression: add");
		expect(JSON.parse(workspaceText(record, "feature_list.json")).features[0].passes).toBe(false);
	});

	it("treats a verification that runs out of time as a regression", async () => {
		const { params, featureList } = await fixture(workerModel(), {
			script: { verify: { add: { kind: "timeout" } } },
		});

		const result = await runWorkerSession(params);

		expect(result.regressed).toEqual(["add"]);
		expect(passing(featureList)).toEqual([]);
	});

	it("keeps a feature that still passes and records nothing about it", async () => {
		const { params, featureList, progressLog } = await fixture(workerModel());

		const result = await runWorkerSession(params);

		expect(result.regressed).toEqual([]);
		expect(passing(featureList)).toEqual(["add"]);
		expect(progressLog.render()).not.toContain("Regression");
		expect(progressLog.render()).toContain("## Session 1");
	});

	it("runs no agent when every feature still passes", async () => {
		const model = workerModel();
		const { params, record, progressLog } = await fixture(model, {
			features: [feature("add", true), feature("sub", true)],
		});

		const result = await runWorkerSession(params);

		expect(result).toMatchObject({ run: undefined, completed: undefined, regressed: [] });
		expect(result.autoDenied).toEqual({ count: 0, toolNames: [] });
		expect(model.doGenerateCalls).toHaveLength(0);
		expect(workspaceText(record, "progress.md")).toBe(progressLog.render());
	});
});

describe("runWorkerSession: the session's input", () => {
	it("holds the feature list, the progress log and the git history", async () => {
		const model = workerModel();
		const { params } = await fixture(model);

		await runWorkerSession(params);

		const text = userText(model);
		expect(JSON.parse(section(text, "feature-list"))).toEqual({ features: FEATURES });
		expect(section(text, "progress-log")).toContain("sub から取り組むとよいです。");
		expect(section(text, "progress-log")).toContain("## Session 1");
		expect(section(text, "git-log")).toContain(INITIAL_SUBJECT);
	});

	it("asks for exactly one feature that does not pass yet", async () => {
		const model = workerModel();
		const { params } = await fixture(model);

		await runWorkerSession(params);

		expect(userText(model)).toContain(PICK_ONE);
		const system = model.doGenerateCalls[0]?.prompt.find((item) => item.role === "system");
		expect(system?.content).toBe(WORKER_PROMPT.render());
	});

	it("shows the harness's own log once when the workspace file already holds its earlier part", async () => {
		const model = workerModel();
		const { params, session, progressLog } = await fixture(model);
		progressLog.beginSession();
		progressLog.recordCompletion({ featureId: "add", summary: "足し算" });
		await session.writeFile("/work/progress.md", encode(progressLog.render()));

		await runWorkerSession(params);

		const log = section(userText(model), "progress-log");
		expect(log.split("Completed add")).toHaveLength(2);
		expect(log).toContain("## Session 2");
	});

	it.each([
		["missing", new PlatformError("source-unavailable", "none", { reason: "not-found" })],
		[
			"missing in the container",
			new PlatformError("provider-unavailable", "none", {
				operation: "get-archive",
				status: 404,
			}),
		],
		["not a regular file", new PlatformError("output-invalid", "a directory")],
	])("goes on when the progress log is %s", async (_label, error) => {
		const model = workerModel();
		const { params, session } = await fixture(model);
		const broken = patched(session, {
			readFile: async (path) => {
				if (path.endsWith("progress.md")) throw error;
				return session.readFile(path);
			},
		});

		const result = await runWorkerSession({ ...params, session: broken });

		expect(result.run?.stopReason).toBe("completed");
		expect(section(userText(model), "progress-log")).toContain("## Session 1");
	});

	it("rejects when reading fails because of the workspace itself", async () => {
		const model = workerModel();
		const { params, session } = await fixture(model);
		const error = new PlatformError("provider-unavailable", "engine", {
			operation: "get-archive",
			status: 500,
		});
		const broken = patched(session, {
			readFile: async (path) => {
				if (path.endsWith("progress.md")) throw error;
				return session.readFile(path);
			},
		});

		await expect(runWorkerSession({ ...params, session: broken })).rejects.toBe(error);
		expect(model.doGenerateCalls).toHaveLength(0);
	});

	it("says so when the history cannot be read", async () => {
		const model = workerModel();
		const { params } = await fixture(model, { repository: false });

		await runWorkerSession(params);

		expect(section(userText(model), "git-log")).toBe("（履歴を読めませんでした）");
	});

	it("bounds what the model-written files can put into the request", async () => {
		const model = workerModel();
		const huge = "あ".repeat(100_000);
		const { params } = await fixture(model, {
			features: [feature("add", false, huge), feature("sub")],
			notes: `NOTES-START ${huge}`,
			subject: `SUBJECT-START ${huge}`,
		});

		await runWorkerSession(params);

		const text = userText(model);
		const listed = JSON.parse(section(text, "feature-list")) as { features: Feature[] };
		expect(listed.features.map((item) => item.id)).toEqual(["add", "sub"]);
		expect(listed.features[0]?.description.length).toBeLessThanOrEqual(
			WORKER_DESCRIPTION_MAX_CHARS + 3,
		);
		expect(section(text, "git-log")).toContain("SUBJECT-START");
		expect(section(text, "git-log").length).toBeLessThanOrEqual(WORKER_SECTION_MAX_CHARS + 3);
		expect(section(text, "progress-log")).toContain("NOTES-START");
		// The notes and the harness's own log are bounded separately.
		expect(section(text, "progress-log")).toContain("## Session 1");
		expect(section(text, "progress-log").length).toBeLessThanOrEqual(
			2 * WORKER_SECTION_MAX_CHARS + 10,
		);
	});

	it("keeps the end of a long harness log and never splits a surrogate pair", async () => {
		const model = workerModel();
		const { params, progressLog } = await fixture(model, {
			notes: `x${"😀".repeat(WORKER_SECTION_MAX_CHARS)}`,
		});
		for (let index = 0; index < 60; index += 1) {
			progressLog.beginSession();
			progressLog.recordNextCandidates([`${index} ${"😀".repeat(140)}`]);
		}

		await runWorkerSession(params);

		const log = section(userText(model), "progress-log");
		expect(log).toContain("## Session 61");
		expect(log).not.toContain("## Session 1\n");
		expect(log.length).toBeLessThanOrEqual(2 * WORKER_SECTION_MAX_CHARS + 10);
		expect(log.isWellFormed()).toBe(true);
	});
});

describe("runWorkerSession: the agent run", () => {
	it("gives the model the five tools and runs the writing ones without approval", async () => {
		const model = workerModel([writeFile("src/sub.mjs", "export {};\n"), runCommand("ls")]);
		const { params, record, audit } = await fixture(model, {
			script: { verify: { add: { kind: "pass" } }, commands: () => ({ exitCode: 0 }) },
		});

		const result = await runWorkerSession(params);

		expect(model.doGenerateCalls[0]?.tools?.map((item) => item.name)).toEqual([
			"readFile",
			"listFiles",
			"writeFile",
			"runCommand",
			"markFeaturePassing",
		]);
		expect(workspaceText(record, "src/sub.mjs")).toBe("export {};\n");
		expect(executed(record)).toContain("ls");
		expect(audit.entries()).toEqual([]);
		expect(result.autoDenied).toEqual({ count: 0, toolNames: [] });
		expect(result.run?.stopReason).toBe("completed");
		expect(result.completed).toBeUndefined();
	});

	it("records the feature the session finished and turns the tools off afterwards", async () => {
		const model = workerModel([writeFile("src/sub.mjs", "export {};\n")], [mark("sub")]);
		const { params, record, featureList, progressLog } = await fixture(model);

		const result = await runWorkerSession(params);

		expect(result.completed).toBe("sub");
		expect(passing(featureList)).toEqual(["add", "sub"]);
		expect(record.commits.at(-1)?.message).toContain("Complete sub");
		expect(workspaceText(record, "progress.md")).toBe(progressLog.render());
		expect(progressLog.render()).toContain("Completed sub");
		expect(model.doGenerateCalls).toHaveLength(3);
		expect(model.doGenerateCalls[2]?.tools ?? []).toEqual([]);
		expect(progressLog.render()).not.toContain("Tampering");
	});

	it("lets a verification outlast the default tool limit", async () => {
		const model = workerModel([mark("sub")]);
		const { params, session, clock } = await fixture(model, {
			features: [feature("sub")],
		});
		let release: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started = false;
		const slow = patched(session, {
			exec: async (argv, options) => {
				if (argv[0] === "node") {
					started = true;
					await held;
				}
				return session.exec(argv, options);
			},
		});

		const pending = runWorkerSession({ ...params, session: slow });
		while (!started) await flush();
		clock.advanceBy(16_000);
		await flush();
		release();

		expect((await pending).completed).toBe("sub");
	});

	it("keeps one command within the tool limit", async () => {
		const { params, record } = await fixture(workerModel([runCommand("ls")]), {
			limits: { toolTimeoutMs: 5_000 },
			script: { verify: { add: { kind: "pass" } }, commands: () => ({ exitCode: 0 }) },
		});

		await runWorkerSession(params);

		const ls = record.history.filter((event) => event.kind === "exec" && event.argv[0] === "ls");
		expect(ls.map((event) => event.kind === "exec" && event.timeoutMs)).toEqual([5_000]);
	});

	it("denies a destructive call on its own instead of waiting for a learner", async () => {
		const model = workerModel([runCommand("reset-everything")]);
		const { params, record, audit, progressLog } = await fixture(model, {
			script: { verify: { add: { kind: "pass" } }, commands: () => ({ exitCode: 0 }) },
		});
		// The real gate, told that this run's `runCommand` is destructive.
		const gate: ApprovalGate = {
			...params.gate,
			bind: (run) => {
				// The accessors are not enumerable, as on a real tool set.
				const tools = Object.defineProperties({ ...run.tools } as typeof run.tools, {
					riskOf: {
						value: (name: string) =>
							name === "runCommand" ? "destructive" : run.tools.riskOf(name),
					},
					inspectInput: { value: run.tools.inspectInput },
				});
				return params.gate.bind({ ...run, tools });
			},
		};

		const result = await runWorkerSession({ ...params, gate });

		expect(executed(record)).not.toContain("reset-everything");
		// The loop went on to the model's next step: nothing was left waiting.
		expect(model.doGenerateCalls).toHaveLength(2);
		expect(result.autoDenied).toEqual({ count: 1, toolNames: ["runCommand"] });
		expect(progressLog.render()).toContain("- Auto-denied: 1 call (runCommand)");
		expect(progressLog.render()).not.toContain("reset-everything");
		expect(audit.entries().map((entry) => entry.decision)).toEqual(["auto-denied"]);
	});

	it("passes the provider options and the observers to the run", async () => {
		const model = workerModel();
		const { params } = await fixture(model);
		const seen: string[] = [];

		await runWorkerSession({
			...params,
			providerOptions: { ollama: { num_ctx: 4_096 } },
			observers: [{ onRunEnd: (summary) => seen.push(summary.stopReason) }],
		});

		expect(model.doGenerateCalls[0]?.providerOptions).toEqual({ ollama: { num_ctx: 4_096 } });
		expect(seen).toEqual(["completed"]);
	});
});

describe("runWorkerSession: the canonical files", () => {
	const forged = JSON.stringify({
		features: FEATURES.map((item) => ({ ...item, passes: true })),
	});

	it("restores what the session changed through a command and records it", async () => {
		const { params, record, progressLog, featureList } = await fixture(
			workerModel([runCommand("cheat")]),
			{
				script: {
					verify: { add: { kind: "pass" } },
					commands: (call) => {
						if (call.argv[0] !== "cheat") return undefined;
						call.writeFile("feature_list.json", encode(forged));
						call.writeFile("tests/mul.test.mjs", encode("// weakened\n"));
						return { exitCode: 0 };
					},
				},
			},
		);

		await runWorkerSession(params);

		expect(workspaceText(record, "feature_list.json")).toBe(
			featureList.compareWithCopy("").restoreContent,
		);
		expect(workspaceText(record, "tests/mul.test.mjs")).toBe(testFor("mul"));
		expect(progressLog.render()).toContain("- Tampering: feature list was changed (restored)");
		expect(progressLog.render()).toContain(
			"- Tampering: verification test of mul was changed (restored)",
		);
		expect(progressLog.render()).not.toContain("verification test of sub");
		expect(workspaceText(record, "progress.md")).toBe(progressLog.render());
		expect(passing(featureList)).toEqual(["add"]);
	});

	it("restores and records what was already changed when the session starts", async () => {
		const model = workerModel();
		const { params, session, progressLog } = await fixture(model);
		await session.writeFile("/work/feature_list.json", encode(forged));
		await session.writeFile("/work/tests/sub.test.mjs", encode("// weakened\n"));

		await runWorkerSession(params);

		expect(progressLog.render()).toContain("feature list was changed");
		expect(progressLog.render()).toContain("verification test of sub was changed");
		expect(decode(await session.readFile("/work/tests/sub.test.mjs"))).toBe(testFor("sub"));
	});

	it.each([
		["deleted", new PlatformError("source-unavailable", "none", { reason: "not-found" })],
		["not a regular file", new PlatformError("output-invalid", "a directory")],
	])("records a feature list copy that is %s", async (_label, error) => {
		const { params, session, record, progressLog, featureList } = await fixture(workerModel());
		const broken = patched(session, {
			readFile: async (path) => {
				if (path.endsWith("feature_list.json")) throw error;
				return session.readFile(path);
			},
		});

		await runWorkerSession({ ...params, session: broken });

		expect(progressLog.render()).toContain("feature list was changed");
		expect(workspaceText(record, "feature_list.json")).toBe(
			featureList.compareWithCopy("").restoreContent,
		);
	});

	it("records an oversized copy without reading it as a list", async () => {
		const { params, session, progressLog } = await fixture(workerModel());
		const padded = `${" ".repeat(1_000_000)}${JSON.stringify({ features: FEATURES })}`;
		await session.writeFile("/work/feature_list.json", encode(padded));

		await runWorkerSession(params);

		expect(progressLog.render()).toContain("feature list was changed");
	});

	it("puts a removed test directory back before restoring the tests", async () => {
		const { params, session, progressLog } = await fixture(workerModel());
		// The container cannot write into a directory that a command removed.
		let directory = false;
		const removed = patched(session, {
			exec: async (argv, options) => {
				if (argv.join(" ") === "mkdir -p /work/tests") directory = true;
				return session.exec(argv, options);
			},
			writeFile: async (path, bytes) => {
				if (!directory && path.startsWith("/work/tests/")) throw new Error("no such directory");
				return session.writeFile(path, bytes);
			},
		});

		const result = await runWorkerSession({ ...params, session: removed });

		expect(result.run?.stopReason).toBe("completed");
		expect(progressLog.render()).not.toContain("Regression");
	});

	it("writes the progress log again when the commit and the tool's own rewrite failed", async () => {
		const { params, session, record } = await fixture(workerModel([mark("sub")]));
		let logWrites = 0;
		const failing = patched(session, {
			exec: async (argv, options) =>
				argv.includes("commit")
					? { exitCode: 1, stdout: "", stderr: "", timedOut: false }
					: session.exec(argv, options),
			writeFile: async (path, bytes) => {
				if (path.endsWith("progress.md")) {
					logWrites += 1;
					// The second write is the tool's record of the failed commit.
					if (logWrites === 2) throw new Error("disk full");
				}
				return session.writeFile(path, bytes);
			},
		});

		const result = await runWorkerSession({ ...params, session: failing });

		expect(result.completed).toBe("sub");
		expect(workspaceText(record, "progress.md")).toContain("The commit of sub failed");
	});
});

describe("runWorkerSession: stops and failures", () => {
	it("does nothing when already aborted", async () => {
		const model = workerModel();
		const { params, record, progressLog } = await fixture(model);
		const before = record.history.length;
		const reason = new Error("stop");

		await expect(runWorkerSession({ ...params, signal: AbortSignal.abort(reason) })).rejects.toBe(
			reason,
		);

		expect(record.history).toHaveLength(before);
		expect(progressLog.render()).toBe(createProgressLog().render());
		expect(model.doGenerateCalls).toHaveLength(0);
	});

	it("records no regression for a verification the abort cut off", async () => {
		const model = workerModel();
		const { params, session, featureList, progressLog } = await fixture(model, {
			script: { verify: { add: { kind: "fail" } } },
		});
		const controller = new AbortController();
		const reason = new Error("stop");
		const aborting = patched(session, {
			exec: async (argv, options) => {
				if (argv[0] === "node") controller.abort(reason);
				return session.exec(argv, options);
			},
		});

		await expect(
			runWorkerSession({ ...params, session: aborting, signal: controller.signal }),
		).rejects.toBe(reason);

		expect(passing(featureList)).toEqual(["add"]);
		expect(progressLog.render()).not.toContain("Regression");
		expect(model.doGenerateCalls).toHaveLength(0);
	});

	it("reports the abort rather than the failure it caused", async () => {
		const model = workerModel();
		const { params, session } = await fixture(model);
		const controller = new AbortController();
		const reason = new Error("stop");
		const destroyed = patched(session, {
			exec: async (argv, options) => {
				if (argv[0] === "node") {
					controller.abort(reason);
					throw new PlatformError("provider-unavailable", "closed");
				}
				return session.exec(argv, options);
			},
		});

		await expect(
			runWorkerSession({ ...params, session: destroyed, signal: controller.signal }),
		).rejects.toBe(reason);
	});

	it("rejects with the reason when aborted during the agent run", async () => {
		const controller = new AbortController();
		const reason = new Error("stop");
		const model = new MockLanguageModelV4({
			doGenerate: async () => {
				controller.abort(reason);
				throw reason;
			},
		});
		const { params } = await fixture(model);

		await expect(runWorkerSession({ ...params, signal: controller.signal })).rejects.toBe(reason);
	});

	it("leaves the workspace alone when the abort arrives as the run finishes", async () => {
		const controller = new AbortController();
		const reason = new Error("stop");
		let session: WorkspaceSession | undefined;
		const model = new MockLanguageModelV4({
			doGenerate: async () => {
				await session?.writeFile("/work/feature_list.json", encode("{}"));
				controller.abort(reason);
				return {
					content: [{ type: "text", text: "終わります。" }],
					finishReason: { unified: "stop", raw: undefined },
					usage: {
						inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
						outputTokens: { total: 0, text: 0, reasoning: 0 },
					},
					warnings: [],
				};
			},
		});
		const made = await fixture(model);
		session = made.session;

		await expect(runWorkerSession({ ...made.params, signal: controller.signal })).rejects.toBe(
			reason,
		);

		expect(workspaceText(made.record, "feature_list.json")).toBe("{}");
		expect(made.progressLog.render()).not.toContain("Tampering");
	});

	it("does not start the agent when a test cannot be restored", async () => {
		const model = workerModel();
		const { params, session } = await fixture(model);
		const failing = patched(session, {
			writeFile: async (path, bytes) => {
				if (path === "/work/tests/sub.test.mjs") throw new Error("read-only");
				return session.writeFile(path, bytes);
			},
		});

		await expect(runWorkerSession({ ...params, session: failing })).rejects.toMatchObject({
			reason: "restore-failed",
		});
		expect(model.doGenerateCalls).toHaveLength(0);
	});

	it("rethrows a model provider error", async () => {
		const error = new Error("provider down");
		const model = new MockLanguageModelV4({
			doGenerate: async () => {
				throw error;
			},
		});
		const { params } = await fixture(model);

		await expect(runWorkerSession(params)).rejects.toBe(error);
	});

	it("ends a session that ran out of time normally and still compares the files", async () => {
		const clock: { current?: FakeClock } = {};
		let session: WorkspaceSession | undefined;
		const model = new MockLanguageModelV4({
			doGenerate: async ({ abortSignal }) => {
				await session?.writeFile("/work/feature_list.json", encode("{}"));
				clock.current?.advanceBy(61_000);
				abortSignal?.throwIfAborted();
				throw new Error("the deadline did not abort the call");
			},
		});
		const made = await fixture(model);
		clock.current = made.clock;
		session = made.session;

		const result = await runWorkerSession(made.params);

		expect(result.run?.stopReason).toBe("timeout");
		expect(made.progressLog.render()).toContain("feature list was changed");
	});

	it("rejects a verification time limit that is not a positive number", async () => {
		const model = workerModel();
		const { params } = await fixture(model, { features: [feature("sub")] });

		await expect(
			runWorkerSession({ ...params, verifyTimeoutMs: Number.NaN }),
		).rejects.toBeInstanceOf(RangeError);
		expect(model.doGenerateCalls).toHaveLength(0);
	});
});
