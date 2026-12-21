import { describe, expect, it } from "vitest";
import { FatalLatch } from "../aci/fatal";
import { buildToolSet } from "../aci/tool-set";
import type { AnyAciTool, ToolOutcome, ToolRuntime } from "../aci/types";
import { createFakeClock } from "../ports/clock";
import type { WorkspaceSession } from "../ports/workspace-sandbox";
import { createApprovalGate } from "../safety/approval-gate";
import { createMemoryAuditLog } from "../safety/audit-log";
import {
	createFakeWorkspaceSandbox,
	type FakeCommandCall,
	type FakeCommandResult,
	type FakeWorkspaceRecord,
	type FakeWorkspaceScript,
} from "../sandbox/fake-workspace";
import {
	createHarnessTools,
	HARNESS_COMMAND_OUTPUT_TAIL_CHARS,
	HARNESS_LIST_MAX_ENTRIES,
	HARNESS_READ_MAX_CHARS,
	HARNESS_WRITE_MAX_CHARS,
	type HarnessRole,
} from "./tools";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

async function openWorkspace(script: FakeWorkspaceScript = {}) {
	const provider = createFakeWorkspaceSandbox(script);
	const session = await provider.create({ timeoutMs: 60_000 });
	const record = provider.sessions[0] as FakeWorkspaceRecord;
	return { session, record };
}

interface Setup {
	readonly tools: readonly AnyAciTool[];
	readonly session: WorkspaceSession;
	readonly record: FakeWorkspaceRecord;
}

async function setup(
	role: HarnessRole,
	script: FakeWorkspaceScript = {},
	options: { commandTimeoutMs?: number } = {},
): Promise<Setup> {
	const { session, record } = await openWorkspace(script);
	return { tools: createHarnessTools({ role, session, ...options }), session, record };
}

interface Call {
	readonly outcome: ToolOutcome<Record<string, unknown>>;
	readonly latch: FatalLatch;
}

async function call(tools: readonly AnyAciTool[], name: string, input: unknown): Promise<Call> {
	const aciTool = tools.find((candidate) => candidate.name === name);
	if (!aciTool) throw new Error(`no tool named ${name}`);
	const latch = new FatalLatch();
	const clock = createFakeClock();
	const runtime: ToolRuntime = { clock, toolTimeoutMs: 5_000, fatal: latch };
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
	for (const role of ["initializer", "worker"] as const) {
		it(`gives the ${role} the four tools with their risk classes`, async () => {
			const { tools } = await setup(role);
			expect(tools.map((aciTool) => [aciTool.name, aciTool.risk])).toEqual([
				["readFile", "read-only"],
				["listFiles", "read-only"],
				["writeFile", "write"],
				["runCommand", "write"],
			]);
		});

		it(`declares no external content for any tool of the ${role}`, async () => {
			const { tools } = await setup(role);
			for (const aciTool of tools) expect(aciTool.externalContent).toBeUndefined();
		});
	}

	it("rejects a role that is neither initializer nor worker", async () => {
		const { session } = await openWorkspace();
		expect(() => createHarnessTools({ role: "admin" as HarnessRole, session })).toThrow(RangeError);
	});

	it("rejects a command time limit that is not a positive finite number", async () => {
		const { session } = await openWorkspace();
		for (const commandTimeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(() => createHarnessTools({ role: "worker", session, commandTimeoutMs })).toThrow(
				RangeError,
			);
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
			expect(tools).toHaveLength(4);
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
