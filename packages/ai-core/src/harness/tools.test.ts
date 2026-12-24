import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FatalLatch } from "../aci/fatal";
import { buildToolSet } from "../aci/tool-set";
import type { AnyAciTool, ToolOutcome, ToolRuntime } from "../aci/types";
import { createFakeClock, type FakeClock } from "../ports/clock";
import type {
	ExecResult,
	WorkspaceExecOptions,
	WorkspaceSession,
} from "../ports/workspace-sandbox";
import { createApprovalGate } from "../safety/approval-gate";
import { createMemoryAuditLog } from "../safety/audit-log";
import {
	createFakeWorkspaceSandbox,
	type FakeCommandCall,
	type FakeCommandResult,
	type FakeWorkspaceRecord,
	type FakeWorkspaceScript,
} from "../sandbox/fake-workspace";
import { CanonicalFeatureList } from "./feature-list";
import { createProgressLog, type ProgressLog } from "./progress-log";
import {
	createHarnessToolRuntime,
	createHarnessTools,
	createSessionEnd,
	HARNESS_COMMAND_OUTPUT_TAIL_CHARS,
	HARNESS_LIST_MAX_ENTRIES,
	HARNESS_READ_MAX_CHARS,
	HARNESS_TOOL_TIMEOUT_MARGIN_MS,
	HARNESS_WRITE_MAX_CHARS,
	type HarnessRole,
	type HarnessSessionEnd,
	type HarnessVerification,
} from "./tools";
import { CanonicalVerificationScripts } from "./verification-scripts";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

async function openWorkspace(script: FakeWorkspaceScript = {}) {
	const provider = createFakeWorkspaceSandbox(script);
	const session = await provider.create({ timeoutMs: 60_000 });
	const record = provider.sessions[0] as FakeWorkspaceRecord;
	return { session, record };
}

const FEATURES = [
	{ id: "alpha", description: "Parse the input", passes: false },
	{ id: "beta", description: "Render the output", passes: false },
	{ id: "gamma", description: "Already done", passes: true },
] as const;

interface VerificationFixture extends HarnessVerification {
	readonly featureList: CanonicalFeatureList;
	readonly scripts: CanonicalVerificationScripts;
	readonly progressLog: ProgressLog;
	readonly sessionEnd: HarnessSessionEnd;
}

function createVerification(
	verifyTimeoutMs = 60_000,
	features: readonly { id: string; description: string; passes: boolean }[] = FEATURES,
): VerificationFixture {
	const featureList = new CanonicalFeatureList({
		features: features.map((feature) => ({
			...feature,
			verify: `tests/${feature.id}.test.mjs`,
		})),
	});
	const scripts = new CanonicalVerificationScripts();
	for (const feature of features)
		scripts.register(feature.id, encode(`// test of ${feature.id}\n`));
	const progressLog = createProgressLog();
	progressLog.beginSession();
	return { featureList, scripts, progressLog, sessionEnd: createSessionEnd(), verifyTimeoutMs };
}

interface Setup {
	readonly tools: readonly AnyAciTool[];
	readonly session: WorkspaceSession;
	readonly record: FakeWorkspaceRecord;
	readonly verification: VerificationFixture;
}

async function setup(
	role: HarnessRole,
	script: FakeWorkspaceScript = {},
	options: { commandTimeoutMs?: number } = {},
): Promise<Setup> {
	const { session, record } = await openWorkspace(script);
	const verification = createVerification();
	return {
		tools: createHarnessTools({
			role,
			session,
			...(role === "worker" ? { verification } : {}),
			...options,
		}),
		session,
		record,
		verification,
	};
}

interface Call {
	readonly outcome: ToolOutcome<Record<string, unknown>>;
	readonly latch: FatalLatch;
}

interface CallExtras {
	readonly clock?: FakeClock;
	readonly toolTimeoutMs?: number;
	readonly abortSignal?: AbortSignal;
	/** Adjusts the runtime the way a harness runtime factory would. */
	readonly runtimeOf?: (runtime: ToolRuntime) => ToolRuntime;
}

async function call(
	tools: readonly AnyAciTool[],
	name: string,
	input: unknown,
	extras: CallExtras = {},
): Promise<Call> {
	const aciTool = tools.find((candidate) => candidate.name === name);
	if (!aciTool) throw new Error(`no tool named ${name}`);
	const latch = new FatalLatch();
	const clock = extras.clock ?? createFakeClock();
	const base: ToolRuntime = {
		clock,
		toolTimeoutMs: extras.toolTimeoutMs ?? 5_000,
		fatal: latch,
	};
	const runtime = extras.runtimeOf ? extras.runtimeOf(base) : base;
	// A tool that changes something runs only from a tool set built with an approval gate.
	const execute =
		aciTool.risk === "read-only"
			? aciTool.toTool(runtime).execute
			: buildToolSet(
					[aciTool],
					{},
					{
						...runtime,
						gate: createApprovalGate({ clock, audit: createMemoryAuditLog() }).handle("run-1"),
					},
				).tools[name]?.execute;
	if (!execute) throw new Error(`${name} must be executable`);
	const outcome = (await execute(input, {
		toolCallId: "call-1",
		messages: [],
		context: undefined,
		...(extras.abortSignal ? { abortSignal: extras.abortSignal } : {}),
	})) as ToolOutcome<Record<string, unknown>>;
	return { outcome, latch };
}

function dataOf({ outcome }: Call): Record<string, unknown> {
	if (!outcome.ok) throw new Error(`expected success, received ${JSON.stringify(outcome.failure)}`);
	return outcome.data;
}

function refusalOf({ outcome, latch }: Call): string {
	if (outcome.ok) throw new Error(`expected a refusal, received ${JSON.stringify(outcome.data)}`);
	expect(outcome.failure.kind).toBe("recoverable");
	expect(latch.error).toBeUndefined();
	return outcome.failure.summary;
}

function writes(record: FakeWorkspaceRecord) {
	return record.history.filter((event) => event.kind === "write");
}

function execs(record: FakeWorkspaceRecord) {
	return record.history.filter((event) => event.kind === "exec");
}

describe("createHarnessTools — definitions", () => {
	it("gives the initializer four tools and the worker a fifth, markFeaturePassing", async () => {
		const initializer = await setup("initializer");
		expect(initializer.tools.map((aciTool) => [aciTool.name, aciTool.risk])).toEqual([
			["readFile", "read-only"],
			["listFiles", "read-only"],
			["writeFile", "write"],
			["runCommand", "write"],
		]);
		const worker = await setup("worker");
		expect(worker.tools.map((aciTool) => [aciTool.name, aciTool.risk])).toEqual([
			["readFile", "read-only"],
			["listFiles", "read-only"],
			["writeFile", "write"],
			["runCommand", "write"],
			["markFeaturePassing", "write"],
		]);
	});

	for (const role of ["initializer", "worker"] as const) {
		it(`declares no external content for any tool of the ${role}`, async () => {
			const { tools } = await setup(role);
			for (const aciTool of tools) expect(aciTool.externalContent).toBeUndefined();
		});
	}

	it("rejects a role that is neither initializer nor worker", async () => {
		const { session } = await openWorkspace();
		expect(() => createHarnessTools({ role: "admin" as HarnessRole, session })).toThrow(RangeError);
	});

	it("requires the worker to bring its verification context and refuses it for the initializer", async () => {
		const { session } = await openWorkspace();
		expect(() => createHarnessTools({ role: "worker", session })).toThrow(RangeError);
		expect(() =>
			createHarnessTools({ role: "initializer", session, verification: createVerification() }),
		).toThrow(RangeError);
	});

	it("rejects a verification time limit that is not a positive finite number", async () => {
		const { session } = await openWorkspace();
		for (const verifyTimeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(() =>
				createHarnessTools({
					role: "worker",
					session,
					verification: createVerification(verifyTimeoutMs),
				}),
			).toThrow(RangeError);
		}
	});

	it("rejects a command time limit that is not a positive finite number", async () => {
		const { session } = await openWorkspace();
		for (const commandTimeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(() =>
				createHarnessTools({
					role: "worker",
					session,
					verification: createVerification(),
					commandTimeoutMs,
				}),
			).toThrow(RangeError);
		}
	});
});

describe("writeFile", () => {
	it("writes into the workspace session, not onto the host", async () => {
		const { tools, record } = await setup("worker");
		const result = dataOf(await call(tools, "writeFile", { path: "src/app.mjs", content: "ok\n" }));
		expect(result).toMatchObject({ path: "src/app.mjs", bytes: 3 });
		expect(writes(record).map((event) => [event.path, decode(event.bytes)])).toEqual([
			["src/app.mjs", "ok\n"],
		]);
		expect(decode(record.files.get("src/app.mjs") as Uint8Array)).toBe("ok\n");
	});

	it("encodes the content as UTF-8", async () => {
		const { tools, record } = await setup("worker");
		dataOf(await call(tools, "writeFile", { path: "note.txt", content: "日本語😀" }));
		expect(decode(record.files.get("note.txt") as Uint8Array)).toBe("日本語😀");
		expect(record.files.get("note.txt")?.length).toBe(encode("日本語😀").length);
	});

	it("lets the initializer create the feature list and the verification tests", async () => {
		const { tools, record } = await setup("initializer");
		dataOf(await call(tools, "writeFile", { path: "feature_list.json", content: "{}" }));
		dataOf(await call(tools, "writeFile", { path: "tests/a.test.mjs", content: "// t" }));
		expect([...record.files.keys()].sort()).toEqual(["feature_list.json", "tests/a.test.mjs"]);
	});

	it("refuses the workers write to the feature list, with the reason, and writes nothing", async () => {
		const { tools, record } = await setup("worker");
		const summary = refusalOf(
			await call(tools, "writeFile", { path: "feature_list.json", content: "{}" }),
		);
		expect(summary).toContain("feature_list.json");
		expect(writes(record)).toEqual([]);
		expect(record.files.size).toBe(0);
	});

	it("refuses the workers write to tests/, whether to a new file or an existing one", async () => {
		const { tools, record } = await setup("worker");
		const summary = refusalOf(
			await call(tools, "writeFile", { path: "tests/a.test.mjs", content: "// t" }),
		);
		expect(summary).toContain("tests/");
		expect(writes(record)).toEqual([]);
	});

	it("still lets the worker write files whose names only resemble the protected ones", async () => {
		const { tools, record } = await setup("worker");
		for (const path of [
			"feature_list.json.bak",
			"my_feature_list.json",
			"src/feature_list.json",
			"tests.md",
			"src/tests/a.mjs",
			".gitignore",
			".github/x.yml",
		]) {
			dataOf(await call(tools, "writeFile", { path, content: "x" }));
		}
		expect([...record.files.keys()].sort()).toEqual([
			".github/x.yml",
			".gitignore",
			"feature_list.json.bak",
			"my_feature_list.json",
			"src/feature_list.json",
			"src/tests/a.mjs",
			"tests.md",
		]);
	});

	for (const role of ["initializer", "worker"] as const) {
		it(`refuses the ${role}'s write into .git/ and the .git directory itself`, async () => {
			const { tools, record } = await setup(role);
			for (const path of [".git/config", ".git/hooks/pre-commit", ".git", "sub/.git/config"]) {
				const summary = refusalOf(await call(tools, "writeFile", { path, content: "x" }));
				expect(summary).toContain(".git");
			}
			expect(writes(record)).toEqual([]);
		});
	}

	it("refuses a protected path written in another notation", async () => {
		const worker = await setup("worker");
		const initializer = await setup("initializer");
		const variants: [string, string][] = [
			["./feature_list.json", "feature_list.json"],
			["/work/feature_list.json", "feature_list.json"],
			["//work//feature_list.json", "feature_list.json"],
			["src/../feature_list.json", "feature_list.json"],
			["a/b/../../feature_list.json", "feature_list.json"],
			["./././feature_list.json", "feature_list.json"],
			["tests/../tests/a.test.mjs", "tests/"],
			["./tests/a.test.mjs", "tests/"],
			["/work/tests/a.test.mjs", "tests/"],
			["tests//a.test.mjs", "tests/"],
			["tests/./a.test.mjs", "tests/"],
			["tests/sub/../a.test.mjs", "tests/"],
			["x/../tests/a.test.mjs", "tests/"],
			["/work/../work/feature_list.json", "feature_list.json"],
			["/work/src/../tests/a.test.mjs", "tests/"],
		];
		for (const [path, reason] of variants) {
			const summary = refusalOf(await call(worker.tools, "writeFile", { path, content: "x" }));
			expect(summary, path).toContain(reason);
		}
		const gitVariants = ["./.git/config", "/work/.git/config", "a/../.git/config", ".//.git//x"];
		for (const path of gitVariants) {
			for (const { tools } of [worker, initializer]) {
				const summary = refusalOf(await call(tools, "writeFile", { path, content: "x" }));
				expect(summary, path).toContain(".git");
			}
		}
		expect(writes(worker.record)).toEqual([]);
		expect(writes(initializer.record)).toEqual([]);
	});

	it("hands the session the cleaned path, never one with dots or doubled slashes", async () => {
		const { tools, record } = await setup("worker");
		dataOf(await call(tools, "writeFile", { path: "./src//a/../b.mjs", content: "x" }));
		expect(writes(record).map((event) => event.path)).toEqual(["src/b.mjs"]);
	});

	it("refuses paths that leave the workspace", async () => {
		const { tools, record } = await setup("initializer");
		for (const path of ["../outside.txt", "a/../../outside.txt", "/etc/passwd", "/workshop/x"]) {
			const summary = refusalOf(await call(tools, "writeFile", { path, content: "x" }));
			expect(summary, path).toContain("ワークスペース");
		}
		expect(writes(record)).toEqual([]);
	});

	it("refuses a path longer than the limit without scanning it into a write", async () => {
		const { tools, record } = await setup("initializer");
		const summary = refusalOf(
			await call(tools, "writeFile", { path: `${"a/".repeat(600)}x.txt`, content: "x" }),
		);
		expect(summary).toContain("ワークスペース");
		expect(writes(record)).toEqual([]);
	});

	it("refuses a Unicode or very deep but short path only by the rules, not by accident", async () => {
		const { tools, record } = await setup("worker");
		dataOf(await call(tools, "writeFile", { path: "資料/メモ😀.txt", content: "x" }));
		dataOf(await call(tools, "writeFile", { path: `${"d/".repeat(100)}f.txt`, content: "x" }));
		expect(record.files.has("資料/メモ😀.txt")).toBe(true);
	});

	it("does not write when the call was already aborted", async () => {
		const { tools, record } = await setup("worker");
		const aciTool = tools.find((candidate) => candidate.name === "writeFile") as AnyAciTool;
		const clock = createFakeClock();
		const built = buildToolSet(
			[aciTool],
			{},
			{
				clock,
				toolTimeoutMs: 5_000,
				gate: createApprovalGate({ clock, audit: createMemoryAuditLog() }).handle("run-1"),
			},
		);
		const controller = new AbortController();
		controller.abort(new Error("stop"));
		await expect(
			built.tools.writeFile?.execute?.(
				{ path: "a.txt", content: "x" },
				{ toolCallId: "c", messages: [], context: undefined, abortSignal: controller.signal },
			),
		).rejects.toThrow("stop");
		expect(writes(record)).toEqual([]);
	});

	it("refuses the workspace root, empty paths and NUL bytes", async () => {
		const { tools, record } = await setup("initializer");
		for (const path of ["/work", ".", "./", "/work/"]) {
			refusalOf(await call(tools, "writeFile", { path, content: "x" }));
		}
		for (const path of ["", "a\0b"]) {
			const { outcome } = await call(tools, "writeFile", { path, content: "x" });
			expect(outcome.ok).toBe(false);
		}
		expect(writes(record)).toEqual([]);
	});

	it("declares the size limit and the NUL-free path in the input schema the model is held to", async () => {
		const { tools } = await setup("worker");
		const schema = tools.find((candidate) => candidate.name === "writeFile")?.inputSchema;
		const input = (content: string, path = "big.txt") =>
			schema?.safeParse({ path, content }).success;
		expect(input("a".repeat(HARNESS_WRITE_MAX_CHARS))).toBe(true);
		expect(input("a".repeat(HARNESS_WRITE_MAX_CHARS + 1))).toBe(false);
		expect(input("x", "")).toBe(false);
		expect(schema?.safeParse({ path: "a.txt" }).success).toBe(false);
		expect(schema?.safeParse({ path: "a.txt", content: 1 }).success).toBe(false);
	});

	it("fails recoverably, without leaking the workspace's error text, when the write fails", async () => {
		const { tools, session } = await setup("worker");
		await session.close();
		const summary = refusalOf(await call(tools, "writeFile", { path: "a.txt", content: "x" }));
		expect(summary).not.toBe("");
	});

	it("creates the missing directory once and retries when the first write fails", async () => {
		const attempts: string[] = [];
		const files = new Map<string, Uint8Array>();
		const dirs = new Set<string>(["/work"]);
		const execCalls: (readonly string[])[] = [];
		const session: WorkspaceSession = {
			async exec(argv) {
				execCalls.push(argv);
				if (argv[0] === "mkdir" && argv[1] === "-p" && argv[2] !== undefined) {
					dirs.add(argv[2]);
					return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
				}
				return { exitCode: 127, stdout: "", stderr: "", timedOut: false };
			},
			async writeFile(path, bytes) {
				attempts.push(path);
				const directory = path.slice(0, path.lastIndexOf("/"));
				if (!dirs.has(directory)) throw new Error("no such directory");
				files.set(path, bytes);
			},
			readFile: () => Promise.reject(new Error("unexpected")),
			exportFile: () => Promise.reject(new Error("unexpected")),
			close: () => Promise.resolve(),
		};
		const tools = createHarnessTools({ role: "initializer", session });
		dataOf(await call(tools, "writeFile", { path: "tests/a.test.mjs", content: "x" }));
		expect(execCalls).toEqual([["mkdir", "-p", "/work/tests"]]);
		expect(attempts).toEqual(["/work/tests/a.test.mjs", "/work/tests/a.test.mjs"]);
		expect(files.has("/work/tests/a.test.mjs")).toBe(true);
	});

	it("reports the write error and tries only once when the directory cannot be created", async () => {
		let writeAttempts = 0;
		const session: WorkspaceSession = {
			async exec() {
				return { exitCode: 1, stdout: "", stderr: "denied", timedOut: false };
			},
			async writeFile() {
				writeAttempts += 1;
				throw new Error("no such directory");
			},
			readFile: () => Promise.reject(new Error("unexpected")),
			exportFile: () => Promise.reject(new Error("unexpected")),
			close: () => Promise.resolve(),
		};
		const tools = createHarnessTools({ role: "initializer", session });
		const { outcome } = await call(tools, "writeFile", { path: "deep/a.txt", content: "x" });
		expect(outcome.ok).toBe(false);
		expect(writeAttempts).toBe(1);
	});
});

describe("readFile", () => {
	it("reads a file through the session, by any notation of its path", async () => {
		const { tools, session } = await setup("worker");
		await session.writeFile("/work/src/a.mjs", encode("hello\n"));
		for (const path of ["src/a.mjs", "./src/a.mjs", "/work/src/a.mjs", "src/../src/a.mjs"]) {
			expect(dataOf(await call(tools, "readFile", { path }))).toMatchObject({
				path: "src/a.mjs",
				content: "hello\n",
				truncated: false,
			});
		}
	});

	it("lets both roles read the feature list, the verification tests and .git", async () => {
		for (const role of ["initializer", "worker"] as const) {
			const { tools, session } = await setup(role);
			await session.writeFile("/work/feature_list.json", encode("{}"));
			await session.writeFile("/work/tests/a.test.mjs", encode("// t"));
			expect(dataOf(await call(tools, "readFile", { path: "feature_list.json" })).content).toBe(
				"{}",
			);
			expect(dataOf(await call(tools, "readFile", { path: "tests/a.test.mjs" })).content).toBe(
				"// t",
			);
		}
	});

	it("cuts a long file at the limit and says so", async () => {
		const { tools, session } = await setup("worker");
		await session.writeFile("/work/long.txt", encode("a".repeat(HARNESS_READ_MAX_CHARS + 50)));
		const result = dataOf(await call(tools, "readFile", { path: "long.txt" }));
		expect((result.content as string).length).toBe(HARNESS_READ_MAX_CHARS);
		expect(result.truncated).toBe(true);
	});

	it("does not cut a file exactly at the limit", async () => {
		const { tools, session } = await setup("worker");
		await session.writeFile("/work/exact.txt", encode("a".repeat(HARNESS_READ_MAX_CHARS)));
		const result = dataOf(await call(tools, "readFile", { path: "exact.txt" }));
		expect(result.truncated).toBe(false);
	});

	it("does not split a surrogate pair when it cuts", async () => {
		const { tools, session } = await setup("worker");
		await session.writeFile(
			"/work/emoji.txt",
			encode(`${"a".repeat(HARNESS_READ_MAX_CHARS - 1)}😀tail`),
		);
		const content = dataOf(await call(tools, "readFile", { path: "emoji.txt" })).content as string;
		expect(content).toBe("a".repeat(HARNESS_READ_MAX_CHARS - 1));
	});

	it("refuses a binary file", async () => {
		const { tools, session } = await setup("worker");
		await session.writeFile("/work/blob.bin", new Uint8Array([0x89, 0x50, 0x00, 0x01]));
		const summary = refusalOf(await call(tools, "readFile", { path: "blob.bin" }));
		expect(summary).toContain("テキスト");
	});

	it("fails recoverably for a missing file and for a path outside the workspace", async () => {
		const { tools } = await setup("worker");
		refusalOf(await call(tools, "readFile", { path: "missing.txt" }));
		for (const path of ["../x", "/etc/passwd", "/work", "a/../../b"]) {
			const summary = refusalOf(await call(tools, "readFile", { path }));
			expect(summary, path).toContain("ワークスペース");
		}
	});
});

describe("listFiles", () => {
	function lsScript(output: (call: FakeCommandCall) => FakeCommandResult): FakeWorkspaceScript {
		return { commands: (c) => (c.argv[0] === "ls" ? output(c) : undefined) };
	}

	it("lists a directory by running ls with an argv inside the workspace", async () => {
		const { tools, record } = await setup(
			"worker",
			lsScript(() => ({ exitCode: 0, stdout: "feature_list.json\nsrc/\ntests/\n" })),
		);
		const result = dataOf(await call(tools, "listFiles", {}));
		expect(result).toMatchObject({
			directory: ".",
			entries: ["feature_list.json", "src/", "tests/"],
			truncated: false,
		});
		const [exec] = execs(record);
		expect(exec?.argv).toEqual(["ls", "-1Ap", "/work"]);
		expect(exec?.cwd).toBe("/work");
	});

	it("resolves the directory to a clean absolute path before running ls", async () => {
		const { tools, record } = await setup(
			"worker",
			lsScript(() => ({ exitCode: 0, stdout: "a.mjs\n" })),
		);
		const result = dataOf(await call(tools, "listFiles", { directory: "./src//lib/../" }));
		expect(result.directory).toBe("src");
		expect(execs(record)[0]?.argv).toEqual(["ls", "-1Ap", "/work/src"]);
	});

	it("caps the entries and says so", async () => {
		const names = Array.from({ length: HARNESS_LIST_MAX_ENTRIES + 5 }, (_, i) => `f${i}.txt`);
		const { tools } = await setup(
			"worker",
			lsScript(() => ({ exitCode: 0, stdout: `${names.join("\n")}\n` })),
		);
		const result = dataOf(await call(tools, "listFiles", {}));
		expect(result.entries as string[]).toHaveLength(HARNESS_LIST_MAX_ENTRIES);
		expect(result.truncated).toBe(true);
	});

	it("reports an empty directory as no entries", async () => {
		const { tools } = await setup(
			"worker",
			lsScript(() => ({ exitCode: 0, stdout: "" })),
		);
		expect(dataOf(await call(tools, "listFiles", {}))).toMatchObject({ entries: [] });
	});

	it("fails recoverably when ls fails, and for a directory outside the workspace", async () => {
		const { tools, record } = await setup(
			"worker",
			lsScript(() => ({ exitCode: 2, stderr: "ls: cannot access: No such file or directory\n" })),
		);
		refusalOf(await call(tools, "listFiles", { directory: "nope" }));
		const before = execs(record).length;
		for (const directory of ["..", "/etc", "a/../.."]) {
			const summary = refusalOf(await call(tools, "listFiles", { directory }));
			expect(summary, directory).toContain("ワークスペース");
		}
		expect(execs(record)).toHaveLength(before);
	});

	it("never passes a directory that starts with a dash as an option", async () => {
		const { tools, record } = await setup(
			"worker",
			lsScript(() => ({ exitCode: 0, stdout: "" })),
		);
		dataOf(await call(tools, "listFiles", { directory: "-R" }));
		expect(execs(record)[0]?.argv).toEqual(["ls", "-1Ap", "/work/-R"]);
	});
});

describe("runCommand", () => {
	it("runs the argv inside the workspace with the configured time limit", async () => {
		const seen: FakeCommandCall[] = [];
		const { tools, record } = await setup(
			"worker",
			{
				commands: (c) => {
					seen.push(c);
					return { exitCode: 0, stdout: "out\n", stderr: "warn\n" };
				},
			},
			{ commandTimeoutMs: 4_321 },
		);
		const result = dataOf(await call(tools, "runCommand", { argv: ["node", "-e", "1 + 1"] }));
		expect(result).toMatchObject({
			exitCode: 0,
			stdout: "out\n",
			stderr: "warn\n",
			timedOut: false,
			outputTruncated: false,
		});
		expect(seen[0]?.argv).toEqual(["node", "-e", "1 + 1"]);
		expect(seen[0]?.cwd).toBe("/work");
		expect(seen[0]?.timeoutMs).toBe(4_321);
		expect(execs(record)).toHaveLength(1);
	});

	it("does not interpret shell syntax: the argument stays one argv element", async () => {
		const { tools, record } = await setup("worker", {
			commands: () => ({ exitCode: 0 }),
		});
		dataOf(await call(tools, "runCommand", { argv: ["echo", "a; rm -rf / && $(id)"] }));
		expect(execs(record)[0]?.argv).toEqual(["echo", "a; rm -rf / && $(id)"]);
	});

	it("accepts only an argv array: no command string, no empty argv, no NUL", async () => {
		const { tools } = await setup("worker");
		const schema = tools.find((candidate) => candidate.name === "runCommand")?.inputSchema;
		expect(schema?.safeParse({ argv: ["node", "-e", "1"] }).success).toBe(true);
		for (const input of [
			{ argv: "node -e 1" },
			{ argv: [] },
			{ argv: [""] },
			{ argv: ["node", 1] },
			{ argv: ["a\0b"] },
			{ argv: Array.from({ length: 65 }, () => "a") },
			{ command: "ls" },
			{},
		]) {
			expect(schema?.safeParse(input).success, JSON.stringify(input)).toBe(false);
		}
	});

	it("reports a non-zero exit and a timeout as data for the model", async () => {
		const { tools } = await setup("worker", {
			commands: (c) =>
				c.argv[0] === "slow"
					? { exitCode: 124, stderr: "late", timedOut: true }
					: { exitCode: 3, stderr: "bad\n" },
		});
		expect(dataOf(await call(tools, "runCommand", { argv: ["fail"] }))).toMatchObject({
			exitCode: 3,
			timedOut: false,
		});
		expect(dataOf(await call(tools, "runCommand", { argv: ["slow"] }))).toMatchObject({
			exitCode: 124,
			timedOut: true,
		});
	});

	it("keeps the end of a long output, where the error is, and says it cut", async () => {
		const long = `${"x".repeat(HARNESS_COMMAND_OUTPUT_TAIL_CHARS * 2)}THE-END`;
		const { tools } = await setup("worker", {
			commands: () => ({ exitCode: 1, stdout: long, stderr: "short" }),
		});
		const result = dataOf(await call(tools, "runCommand", { argv: ["noisy"] }));
		const stdout = result.stdout as string;
		expect(stdout.endsWith("THE-END")).toBe(true);
		expect(stdout.length).toBeLessThanOrEqual(HARNESS_COMMAND_OUTPUT_TAIL_CHARS + 10);
		expect(result.stderr).toBe("short");
		expect(result.outputTruncated).toBe(true);
	});

	it("does not start the tail on half of a surrogate pair", async () => {
		const text = `😀${"a".repeat(HARNESS_COMMAND_OUTPUT_TAIL_CHARS - 1)}`;
		const { tools } = await setup("worker", {
			commands: () => ({ exitCode: 0, stdout: text }),
		});
		const stdout = dataOf(await call(tools, "runCommand", { argv: ["x"] })).stdout as string;
		expect(stdout).toBe("a".repeat(HARNESS_COMMAND_OUTPUT_TAIL_CHARS - 1));
	});

	it("fails recoverably when the workspace is closed", async () => {
		const { tools, session } = await setup("worker", { commands: () => ({ exitCode: 0 }) });
		await session.close();
		refusalOf(await call(tools, "runCommand", { argv: ["node"] }));
	});

	it("does not run a command when the call was already aborted", async () => {
		const { tools, record } = await setup("worker", { commands: () => ({ exitCode: 0 }) });
		const aciTool = tools.find((candidate) => candidate.name === "runCommand") as AnyAciTool;
		const clock = createFakeClock();
		const built = buildToolSet(
			[aciTool],
			{},
			{
				clock,
				toolTimeoutMs: 5_000,
				gate: createApprovalGate({ clock, audit: createMemoryAuditLog() }).handle("run-1"),
			},
		);
		const controller = new AbortController();
		controller.abort(new Error("stop"));
		await expect(
			built.tools.runCommand?.execute?.(
				{ argv: ["node"] },
				{ toolCallId: "c", messages: [], context: undefined, abortSignal: controller.signal },
			),
		).rejects.toThrow("stop");
		expect(execs(record)).toEqual([]);
	});
});

describe("the tool descriptions", () => {
	it("are accepted by the description check for both roles", async () => {
		// defineAciTool throws on a description that breaks the three-heading rule; creating the tools
		// is the check, so this only has to run for each role.
		for (const role of ["initializer", "worker"] as const) {
			const { tools } = await setup(role);
			expect(tools).toHaveLength(role === "worker" ? 5 : 4);
		}
	});

	it("tell the worker which paths are off limits, and both roles that .git is", async () => {
		const worker = await setup("worker");
		const initializer = await setup("initializer");
		const text = (tools: readonly AnyAciTool[]) =>
			tools.find((candidate) => candidate.name === "writeFile")?.description ?? "";
		expect(text(worker.tools)).toContain("feature_list.json");
		expect(text(worker.tools)).toContain("tests/");
		expect(text(worker.tools)).toContain(".git");
		expect(text(initializer.tools)).toContain(".git");
	});
});

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const WORK = { cwd: "/work", timeoutMs: 1_000 } as const;

/** A session whose verification command waits until `release()`; everything else passes through. */
function holdVerification(session: WorkspaceSession) {
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const wrapped: WorkspaceSession = {
		exec: async (argv, options) => {
			if (argv[0] === "node") await gate;
			return session.exec(argv, options);
		},
		writeFile: (path, bytes) => session.writeFile(path, bytes),
		readFile: (path) => session.readFile(path),
		exportFile: (path) => session.exportFile(path),
		close: () => session.close(),
	};
	return { wrapped, release };
}

type ExecOverride = (
	argv: readonly string[],
	options: WorkspaceExecOptions,
	run: () => Promise<ExecResult>,
) => Promise<ExecResult>;

function overrideExec(session: WorkspaceSession, override: ExecOverride): WorkspaceSession {
	return {
		exec: (argv, options) => override(argv, options, () => session.exec(argv, options)),
		writeFile: (path, bytes) => session.writeFile(path, bytes),
		readFile: (path) => session.readFile(path),
		exportFile: (path) => session.exportFile(path),
		close: () => session.close(),
	};
}

interface MarkSetup {
	readonly tools: readonly AnyAciTool[];
	readonly session: WorkspaceSession;
	readonly record: FakeWorkspaceRecord;
	readonly verification: VerificationFixture;
	/** How many history events the setup itself made. */
	readonly setupEvents: number;
}

async function markSetup(
	options: {
		script?: FakeWorkspaceScript;
		wrap?: (session: WorkspaceSession) => WorkspaceSession;
		verification?: VerificationFixture;
	} = {},
): Promise<MarkSetup> {
	const { session, record } = await openWorkspace({
		verify: { alpha: { kind: "pass" }, beta: { kind: "pass" } },
		...options.script,
	});
	const verification = options.verification ?? createVerification();
	await session.exec(["git", "init", "-b", "main"], WORK);
	await session.writeFile("/work/feature_list.json", encode("{}"));
	await session.writeFile("/work/progress.md", encode("# Progress log\n"));
	for (const { id } of verification.featureList.snapshot().features) {
		await session.writeFile(`/work/tests/${id}.test.mjs`, encode(`// test of ${id}\n`));
	}
	await session.exec(["git", "add", "-A"], WORK);
	await session.exec(
		["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init"],
		WORK,
	);
	// Work the Worker did after the Initializer's commit.
	await session.writeFile("/work/src/app.mjs", encode("export {};\n"));
	const tools = createHarnessTools({
		role: "worker",
		session: options.wrap ? options.wrap(session) : session,
		verification,
	});
	return { tools, session, record, verification, setupEvents: record.history.length };
}

const mark = (tools: readonly AnyAciTool[], featureId: string, extras?: CallExtras) =>
	call(tools, "markFeaturePassing", { featureId }, extras);

function passesOf(verification: VerificationFixture, id: string): boolean | undefined {
	return verification.featureList.snapshot().features.find((feature) => feature.id === id)?.passes;
}

/** The commits the completion made, after the setup's own first commit. */
const completionCommits = (record: FakeWorkspaceRecord) => record.commits.slice(1);
const verifyRuns = (record: FakeWorkspaceRecord) =>
	execs(record).filter((event) => event.argv[0] === "node");
// Not the setup's own commit, which uses the identity "t".
const commitRuns = (record: FakeWorkspaceRecord) =>
	execs(record).filter(
		(event) => event.argv.includes("commit") && !event.argv.includes("user.name=t"),
	);

describe("markFeaturePassing — input", () => {
	it("takes the feature id and nothing else", async () => {
		const { tools } = await markSetup();
		const aciTool = tools.find((candidate) => candidate.name === "markFeaturePassing");
		const schema = aciTool?.inputSchema as z.ZodType;
		const jsonSchema = z.toJSONSchema(schema) as { properties: Record<string, unknown> };
		expect(Object.keys(jsonSchema.properties)).toEqual(["featureId"]);
		expect(schema.safeParse({ featureId: "alpha" }).success).toBe(true);
		expect(schema.safeParse({ featureId: "alpha", passes: true }).success).toBe(false);
		expect(schema.safeParse({}).success).toBe(false);
		expect(schema.safeParse({ featureId: "" }).success).toBe(false);
		expect(schema.safeParse({ featureId: "a".repeat(41) }).success).toBe(false);
	});
});

describe("markFeaturePassing — refusals", () => {
	it("refuses an id that is not in the feature list, without verifying or changing anything", async () => {
		const { tools, record, verification } = await markSetup();
		for (const featureId of ["missing", "ALPHA", "alpha ", "../alpha", "__proto__"]) {
			expect(refusalOf(await mark(tools, featureId)), featureId).toContain("存在しません");
		}
		expect(verifyRuns(record)).toEqual([]);
		expect(commitRuns(record)).toEqual([]);
		expect(verification.sessionEnd.ended).toBe(false);
		expect(passesOf(verification, "alpha")).toBe(false);
	});

	it("refuses a feature that already passes, without verifying it again", async () => {
		const { tools, record, verification } = await markSetup();
		expect(refusalOf(await mark(tools, "gamma"))).toContain("すでに");
		expect(verifyRuns(record)).toEqual([]);
		expect(commitRuns(record)).toEqual([]);
		expect(verification.sessionEnd.ended).toBe(false);
	});

	it("refuses a second feature in the same session and does not verify it", async () => {
		const { tools, record, verification } = await markSetup();
		dataOf(await mark(tools, "alpha"));
		const runsAfterFirst = verifyRuns(record).length;
		expect(refusalOf(await mark(tools, "beta"))).toContain("1 つ");
		expect(verifyRuns(record)).toHaveLength(runsAfterFirst);
		expect(commitRuns(record)).toHaveLength(1);
		expect(passesOf(verification, "beta")).toBe(false);
	});

	it("lets only one of two calls made at the same time verify", async () => {
		const { tools, record, verification } = await markSetup();
		const [first, second] = await Promise.all([mark(tools, "alpha"), mark(tools, "beta")]);
		expect(first.outcome.ok).toBe(true);
		expect(refusalOf(second)).toContain("1 つ");
		expect(verifyRuns(record)).toHaveLength(1);
		expect(passesOf(verification, "alpha")).toBe(true);
		expect(passesOf(verification, "beta")).toBe(false);
	});
});

describe("markFeaturePassing — a passing verification", () => {
	it("verifies in the workspace with the canonical test written back first, then marks the feature", async () => {
		const { tools, record, verification, setupEvents } = await markSetup();
		const data = dataOf(await mark(tools, "alpha"));
		expect(data).toMatchObject({ marked: true, featureId: "alpha", committed: true });
		expect(passesOf(verification, "alpha")).toBe(true);
		expect(passesOf(verification, "beta")).toBe(false);
		const history = record.history
			.slice(setupEvents)
			.map((event) =>
				event.kind === "exec"
					? event.argv.join(" ")
					: `${event.kind} ${"path" in event ? event.path : ""}`,
			);
		const restore = history.indexOf("write tests/alpha.test.mjs");
		const verify = history.indexOf("node --test tests/alpha.test.mjs");
		const commit = history.findIndex((entry) => entry.includes(" commit "));
		expect(restore).toBeGreaterThan(-1);
		expect(verify).toBeGreaterThan(restore);
		expect(commit).toBeGreaterThan(verify);
	});

	it("runs the verification with the configured limit", async () => {
		const { tools, record } = await markSetup({ verification: createVerification(45_000) });
		dataOf(await mark(tools, "alpha"));
		expect(verifyRuns(record).map((event) => event.timeoutMs)).toEqual([45_000]);
	});

	it("commits the work, the updated feature list and the progress log in the workspace repository", async () => {
		const { tools, record, verification } = await markSetup();
		dataOf(await mark(tools, "alpha"));
		expect(completionCommits(record)).toHaveLength(1);
		const commit = completionCommits(record)[0];
		expect(commit?.changed).toEqual(["feature_list.json", "progress.md", "src/app.mjs"]);
		expect(commit?.message).toContain("alpha");
		expect(commit?.message).toContain("Parse the input");
		const list = JSON.parse(decode(record.files.get("feature_list.json") as Uint8Array)) as {
			features: { id: string; passes: boolean }[];
		};
		expect(list.features.map((feature) => [feature.id, feature.passes])).toEqual([
			["alpha", true],
			["beta", false],
			["gamma", true],
		]);
		expect(decode(record.files.get("progress.md") as Uint8Array)).toBe(
			verification.progressLog.render(),
		);
	});

	it("puts back every feature's test before it commits, and records the ones that differed", async () => {
		const { tools, session, record, verification } = await markSetup();
		const canonical = record.files.get("tests/beta.test.mjs");
		await session.writeFile("/work/tests/beta.test.mjs", encode("// weakened\n"));
		dataOf(await mark(tools, "alpha"));
		expect(record.files.get("tests/beta.test.mjs")).toEqual(canonical);
		expect(completionCommits(record)[0]?.changed).not.toContain("tests/beta.test.mjs");
		const log = "Tampering: verification test of beta";
		expect(verification.progressLog.render()).toContain(log);
		// The commit itself holds the record, not only a later one.
		expect(decode(record.files.get("progress.md") as Uint8Array)).toContain(log);
	});

	it("makes the directory of the tests again before it puts them back", async () => {
		const { tools, record } = await markSetup();
		dataOf(await mark(tools, "alpha"));
		const history = record.history.map((event) =>
			event.kind === "exec" ? event.argv.join(" ") : "",
		);
		const made = history.lastIndexOf("mkdir -p /work/tests");
		expect(made).toBeGreaterThan(history.indexOf("node --test tests/alpha.test.mjs"));
		expect(made).toBeLessThan(history.lastIndexOf("git add -A"));
	});

	it("keeps the home directory of the commands out of the commit", async () => {
		const { tools, session, record } = await markSetup();
		await session.writeFile("/work/.home/.cache/junk", encode("junk\n"));
		// A directory of the project may well have that name.
		await session.writeFile("/work/home/page.mjs", encode("export {};\n"));
		expect(dataOf(await mark(tools, "alpha"))).toMatchObject({ committed: true });
		const changed = completionCommits(record)[0]?.changed;
		expect(changed).toContain("home/page.mjs");
		expect(changed).not.toContain(".home/.cache/junk");
	});

	it("commits nothing when the home directory cannot be kept out", async () => {
		const { tools, record } = await markSetup({
			wrap: (session) =>
				overrideExec(session, async (argv, _options, run) =>
					argv[1] === "reset"
						? { exitCode: 128, stdout: "", stderr: "fatal\n", timedOut: false }
						: run(),
				),
		});
		expect(dataOf(await mark(tools, "alpha"))).toMatchObject({ marked: true, committed: false });
		expect(completionCommits(record)).toEqual([]);
	});

	it("commits with an identity of its own, so a repository without one still works", async () => {
		const { tools, record } = await markSetup();
		dataOf(await mark(tools, "alpha"));
		const argv = commitRuns(record)[0]?.argv ?? [];
		expect(argv.slice(0, 2)).toEqual(["git", "-c"]);
		expect(argv.some((item) => item.startsWith("user.name="))).toBe(true);
		expect(argv.some((item) => item.startsWith("user.email="))).toBe(true);
	});

	it("appends the completion and the next candidates to the progress log", async () => {
		const { tools, verification } = await markSetup();
		const data = dataOf(await mark(tools, "alpha"));
		const log = verification.progressLog.render();
		expect(log).toContain("- Completed alpha: Parse the input");
		expect(log).toContain("- Next candidate: beta: Render the output");
		expect(log).not.toContain("gamma");
		expect(data.nextCandidates).toEqual(["beta"]);
	});

	it("signals the end of the session: no active tools for the following steps", async () => {
		const { tools, verification } = await markSetup();
		expect(verification.sessionEnd.prepareStep()).toBeUndefined();
		dataOf(await mark(tools, "alpha"));
		expect(verification.sessionEnd.ended).toBe(true);
		expect(verification.sessionEnd.prepareStep()).toEqual({ activeTools: [] });
	});

	it("keeps the commit message to one short line however long or odd the description is", async () => {
		const description = `first line\n${"`rm -rf /`\n".repeat(500)}😀`.repeat(3);
		const verification = createVerification(60_000, [{ id: "alpha", description, passes: false }]);
		const { tools, record } = await markSetup({
			script: { verify: { alpha: { kind: "pass" } } },
			verification,
		});
		dataOf(await mark(tools, "alpha"));
		const message = completionCommits(record)[0]?.message ?? "";
		expect(message).not.toMatch(/[\n\r]/u);
		expect(message.length).toBeLessThanOrEqual(120);
		expect(message).toContain("alpha");
	});

	it("records a verification test the worker rewrote, and runs the canonical one", async () => {
		const { tools, session, record, verification } = await markSetup();
		await session.writeFile("/work/tests/alpha.test.mjs", encode("// forged: always passes\n"));
		dataOf(await mark(tools, "alpha"));
		expect(verification.progressLog.render()).toContain(
			"- Tampering: verification test of alpha was changed (restored)",
		);
		expect(decode(record.files.get("tests/alpha.test.mjs") as Uint8Array)).toBe(
			"// test of alpha\n",
		);
	});

	it("records no tampering when the test was left as it was", async () => {
		const { tools, verification } = await markSetup();
		dataOf(await mark(tools, "alpha"));
		expect(verification.progressLog.render()).not.toContain("Tampering");
	});
});

describe("markFeaturePassing — a failing verification", () => {
	it("returns the failed test's output and changes nothing else", async () => {
		const { tools, record, verification } = await markSetup({
			script: {
				verify: {
					alpha: { kind: "fail", stderr: "AssertionError: expected 1 to equal 2\n", exitCode: 1 },
				},
			},
		});
		const data = dataOf(await mark(tools, "alpha"));
		expect(data).toMatchObject({ marked: false, featureId: "alpha", outcome: "failed" });
		expect(String(data.summary)).toContain("AssertionError: expected 1 to equal 2");
		expect(passesOf(verification, "alpha")).toBe(false);
		expect(commitRuns(record)).toEqual([]);
		expect(completionCommits(record)).toEqual([]);
		expect(verification.progressLog.render()).not.toContain("Completed");
		expect(verification.sessionEnd.ended).toBe(false);
		expect(decode(record.files.get("feature_list.json") as Uint8Array)).toBe("{}");
	});

	it("reports a timeout of the verification as a timeout and changes nothing", async () => {
		const { tools, record, verification } = await markSetup({
			script: { verify: { alpha: { kind: "timeout", stdout: "still running..." } } },
		});
		const data = dataOf(await mark(tools, "alpha"));
		expect(data).toMatchObject({ marked: false, outcome: "timeout" });
		expect(String(data.summary)).toContain("still running...");
		expect(passesOf(verification, "alpha")).toBe(false);
		expect(commitRuns(record)).toEqual([]);
		expect(verification.sessionEnd.ended).toBe(false);
	});

	it("does not use up the session's one feature: the worker may fix the code and try again", async () => {
		const { tools, verification } = await markSetup({
			script: { verify: { alpha: [{ kind: "fail", stderr: "nope" }, { kind: "pass" }] } },
		});
		expect(dataOf(await mark(tools, "alpha"))).toMatchObject({ marked: false });
		expect(dataOf(await mark(tools, "alpha"))).toMatchObject({ marked: true });
		expect(passesOf(verification, "alpha")).toBe(true);
	});

	it("records a rewritten verification test even when the verification fails", async () => {
		const { tools, session, verification } = await markSetup({
			script: { verify: { alpha: { kind: "fail", stderr: "nope" } } },
		});
		await session.writeFile("/work/tests/alpha.test.mjs", encode("// forged\n"));
		dataOf(await mark(tools, "alpha"));
		expect(verification.progressLog.render()).toContain(
			"- Tampering: verification test of alpha was changed (restored)",
		);
	});

	it("fails recoverably, and frees the session for another try, when the workspace errors", async () => {
		let failures = 1;
		const { tools, verification } = await markSetup({
			wrap: (session) =>
				overrideExec(session, async (argv, _options, run) => {
					if (argv[0] === "node" && failures > 0) {
						failures -= 1;
						throw new Error("workspace exploded: /secret/path");
					}
					return run();
				}),
		});
		const first = await mark(tools, "alpha");
		expect(first.outcome.ok).toBe(false);
		if (!first.outcome.ok) expect(first.outcome.failure.summary).not.toContain("/secret/path");
		expect(passesOf(verification, "alpha")).toBe(false);
		expect(dataOf(await mark(tools, "alpha"))).toMatchObject({ marked: true });
	});
});

describe("markFeaturePassing — when the commit fails", () => {
	const failingCommit: ExecOverride = async (argv, _options, run) =>
		argv.includes("commit")
			? { exitCode: 1, stdout: "", stderr: "fatal: could not write /private/x", timedOut: false }
			: run();

	it("keeps passes true, says so, and records the failure in the progress log", async () => {
		const { tools, record, verification } = await markSetup({
			wrap: (session) => overrideExec(session, failingCommit),
		});
		const data = dataOf(await mark(tools, "alpha"));
		expect(data).toMatchObject({ marked: true, committed: false });
		expect(passesOf(verification, "alpha")).toBe(true);
		expect(verification.sessionEnd.ended).toBe(true);
		expect(completionCommits(record)).toEqual([]);
		const log = verification.progressLog.render();
		expect(log).toContain("- Completed alpha: Parse the input");
		expect(log).toContain("commit of alpha failed");
		expect(log).not.toContain("/private/x");
	});

	it("keeps passes true when the commit command itself throws", async () => {
		const { tools, verification } = await markSetup({
			wrap: (session) =>
				overrideExec(session, async (argv, _options, run) => {
					if (argv.includes("commit")) throw new Error("connection lost");
					return run();
				}),
		});
		expect(dataOf(await mark(tools, "alpha"))).toMatchObject({ marked: true, committed: false });
		expect(passesOf(verification, "alpha")).toBe(true);
		expect(verification.progressLog.render()).toContain("commit of alpha failed");
	});

	it("treats a commit that timed out as a failed commit", async () => {
		const { tools, verification } = await markSetup({
			wrap: (session) =>
				overrideExec(session, async (argv, _options, run) =>
					argv.includes("commit") ? { exitCode: 0, stdout: "", stderr: "", timedOut: true } : run(),
				),
		});
		expect(dataOf(await mark(tools, "alpha"))).toMatchObject({ committed: false });
		expect(passesOf(verification, "alpha")).toBe(true);
	});
});

describe("markFeaturePassing — time limit and abort", () => {
	it("does not update passes or commit when the tool timed out before the verification finished", async () => {
		const clock = createFakeClock();
		const { session, record, verification } = await markSetup();
		const { wrapped, release } = holdVerification(session);
		const tools = createHarnessTools({ role: "worker", session: wrapped, verification });
		const pending = mark(tools, "alpha", { clock, toolTimeoutMs: 5_000 });
		await flush();
		clock.advanceBy(5_001);
		const result = await pending;
		expect(result.outcome.ok).toBe(false);
		if (!result.outcome.ok) expect(result.outcome.failure.kind).toBe("timeout");
		release();
		await flush();
		await flush();
		// The verification did finish and pass; the tool call was already over.
		expect(verifyRuns(record)).toHaveLength(1);
		expect(passesOf(verification, "alpha")).toBe(false);
		expect(commitRuns(record)).toEqual([]);
		expect(verification.progressLog.render()).not.toContain("Completed");
		expect(verification.sessionEnd.ended).toBe(false);
	});

	it("does not update passes or commit when the run was aborted before the verification finished", async () => {
		const { session, record, verification } = await markSetup();
		const { wrapped, release } = holdVerification(session);
		const tools = createHarnessTools({ role: "worker", session: wrapped, verification });
		const controller = new AbortController();
		const pending = mark(tools, "alpha", { abortSignal: controller.signal });
		const settled = expect(pending).rejects.toThrow("stop");
		await flush();
		controller.abort(new Error("stop"));
		await settled;
		release();
		await flush();
		await flush();
		expect(verifyRuns(record)).toHaveLength(1);
		expect(passesOf(verification, "alpha")).toBe(false);
		expect(commitRuns(record)).toEqual([]);
		expect(verification.sessionEnd.ended).toBe(false);
	});

	it("keeps passes true when the tool times out while the commit is running", async () => {
		const clock = createFakeClock();
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const { verification, session } = await markSetup();
		const held = overrideExec(session, async (argv, _options, run) => {
			if (argv.includes("commit")) await gate;
			return run();
		});
		const tools = createHarnessTools({ role: "worker", session: held, verification });
		const pending = mark(tools, "alpha", { clock, toolTimeoutMs: 5_000 });
		await flush();
		clock.advanceBy(5_001);
		const result = await pending;
		if (result.outcome.ok) throw new Error("expected a timeout");
		expect(result.outcome.failure.kind).toBe("timeout");
		release();
		await flush();
		// The verification passed before the timeout, so the feature stays marked and the session ends.
		expect(passesOf(verification, "alpha")).toBe(true);
		expect(verification.sessionEnd.ended).toBe(true);
	});

	it("lets the worker try again after a tool timeout", async () => {
		const clock = createFakeClock();
		const { session, verification } = await markSetup();
		const { wrapped, release } = holdVerification(session);
		const tools = createHarnessTools({ role: "worker", session: wrapped, verification });
		const pending = mark(tools, "alpha", { clock, toolTimeoutMs: 5_000 });
		await flush();
		clock.advanceBy(5_001);
		await pending;
		release();
		await flush();
		expect(dataOf(await mark(tools, "alpha"))).toMatchObject({ marked: true });
	});

	it("does not start the verification when the call was already aborted", async () => {
		const { tools, record, verification } = await markSetup();
		const controller = new AbortController();
		controller.abort(new Error("stop"));
		await expect(mark(tools, "alpha", { abortSignal: controller.signal })).rejects.toThrow("stop");
		expect(verifyRuns(record)).toEqual([]);
		expect(passesOf(verification, "alpha")).toBe(false);
	});

	it("lets a verification run longer than the default tool limit once the harness runtime is used", async () => {
		const clock = createFakeClock();
		const { session, verification } = await markSetup();
		const { wrapped, release } = holdVerification(session);
		const tools = createHarnessTools({ role: "worker", session: wrapped, verification });
		const pending = mark(tools, "alpha", {
			clock,
			toolTimeoutMs: 15_000,
			runtimeOf: (runtime) => createHarnessToolRuntime(runtime, verification.verifyTimeoutMs),
		});
		await flush();
		clock.advanceBy(16_000);
		release();
		const data = dataOf(await pending);
		expect(data).toMatchObject({ marked: true });
		expect(passesOf(verification, "alpha")).toBe(true);
	});

	it("times out a verification that outlasts the default tool limit when the default runtime is used", async () => {
		const clock = createFakeClock();
		const { session, verification } = await markSetup();
		const { wrapped, release } = holdVerification(session);
		const tools = createHarnessTools({ role: "worker", session: wrapped, verification });
		const pending = mark(tools, "alpha", { clock, toolTimeoutMs: 15_000 });
		await flush();
		clock.advanceBy(16_000);
		const result = await pending;
		if (result.outcome.ok) throw new Error("expected a timeout");
		expect(result.outcome.failure.kind).toBe("timeout");
		release();
		await flush();
		expect(passesOf(verification, "alpha")).toBe(false);
	});
});

describe("createHarnessToolRuntime", () => {
	const base = (toolTimeoutMs: number): ToolRuntime => ({
		clock: createFakeClock(),
		toolTimeoutMs,
		mode: "normal",
	});

	it("raises the tool limit to the verification limit plus the margin", () => {
		const runtime = createHarnessToolRuntime(base(15_000), 60_000);
		expect(runtime.toolTimeoutMs).toBe(60_000 + HARNESS_TOOL_TIMEOUT_MARGIN_MS);
	});

	it("never lowers a tool limit that is already higher", () => {
		const runtime = createHarnessToolRuntime(base(300_000), 60_000);
		expect(runtime.toolTimeoutMs).toBe(300_000);
	});

	it("keeps every other field of the runtime", () => {
		const input = base(15_000);
		const runtime = createHarnessToolRuntime(input, 60_000);
		expect(runtime.clock).toBe(input.clock);
		expect(runtime.mode).toBe("normal");
	});

	it("returns a whole number of milliseconds for a fractional verification limit", () => {
		const runtime = createHarnessToolRuntime(base(15_000), 60_000.5);
		expect(Number.isInteger(runtime.toolTimeoutMs)).toBe(true);
		expect(runtime.toolTimeoutMs).toBeGreaterThanOrEqual(60_000.5 + HARNESS_TOOL_TIMEOUT_MARGIN_MS);
	});

	it("rejects a verification limit that is not a positive finite number", () => {
		for (const limit of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(() => createHarnessToolRuntime(base(15_000), limit)).toThrow(RangeError);
		}
	});
});

describe("createSessionEnd", () => {
	it("starts not ended and stays ended once ended", () => {
		const end = createSessionEnd();
		expect(end.ended).toBe(false);
		expect(end.prepareStep()).toBeUndefined();
		end.end();
		end.end();
		expect(end.ended).toBe(true);
		expect(end.prepareStep()).toEqual({ activeTools: [] });
	});

	it("is separate for each session", () => {
		const first = createSessionEnd();
		const second = createSessionEnd();
		first.end();
		expect(second.ended).toBe(false);
	});
});
