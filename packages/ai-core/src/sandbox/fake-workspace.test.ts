import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PlatformError } from "../errors";
import type { WorkspaceExecOptions, WorkspaceSession } from "../ports/workspace-sandbox";
import {
	createFakeWorkspaceSandbox,
	FAKE_WORKSPACE_ROOT,
	type FakeWorkspaceScript,
} from "./fake-workspace";

const AT_ROOT: WorkspaceExecOptions = { cwd: FAKE_WORKSPACE_ROOT, timeoutMs: 5000 };
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

async function open(script: FakeWorkspaceScript = {}) {
	const provider = createFakeWorkspaceSandbox(script);
	const session = await provider.create({ timeoutMs: 60_000 });
	const record = provider.sessions[0];
	if (!record) throw new Error("the provider recorded no session");
	return { provider, session, record };
}

function run(session: WorkspaceSession, ...argv: string[]) {
	return session.exec(argv, AT_ROOT);
}

async function initWithCommit(session: WorkspaceSession, message = "first") {
	expect((await run(session, "git", "init")).exitCode).toBe(0);
	await session.writeFile("README.md", text("hello"));
	expect((await run(session, "git", "add", "-A")).exitCode).toBe(0);
	expect((await run(session, "git", "commit", "-m", message)).exitCode).toBe(0);
}

describe("createFakeWorkspaceSandbox: the provider", () => {
	it("reports its kind as fake and records each session in creation order", async () => {
		const provider = createFakeWorkspaceSandbox({});
		expect(provider.kind).toBe("fake");
		await provider.create({ timeoutMs: 1000 });
		await provider.create({ timeoutMs: 1000 });
		expect(provider.sessions).toHaveLength(2);
	});

	it("rejects a create whose signal is already aborted, and records no session", async () => {
		const provider = createFakeWorkspaceSandbox({});
		const controller = new AbortController();
		controller.abort(new Error("stopped by the learner"));
		await expect(provider.create({ timeoutMs: 1000, signal: controller.signal })).rejects.toThrow(
			"stopped by the learner",
		);
		expect(provider.sessions).toHaveLength(0);
	});

	it("destroys the session when the create signal aborts later, like the container workspace", async () => {
		const provider = createFakeWorkspaceSandbox({});
		const controller = new AbortController();
		const session = await provider.create({ timeoutMs: 1000, signal: controller.signal });
		controller.abort();
		expect(provider.sessions[0]?.closed).toBe(true);
		// The abort is not an explicit close: a harness that forgets `close` still shows 0 calls.
		expect(provider.sessions[0]?.closeCalls).toBe(0);
		await expect(run(session, "git", "init")).rejects.toBeInstanceOf(PlatformError);
	});

	it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
		"rejects a create timeout of %s",
		async (timeoutMs) => {
			const provider = createFakeWorkspaceSandbox({});
			await expect(provider.create({ timeoutMs })).rejects.toMatchObject({
				code: "invalid-request",
			});
		},
	);

	it("rejects a script whose verification table names something that is not a feature id", () => {
		expect(() => createFakeWorkspaceSandbox({ verify: { "Not An Id": { kind: "pass" } } })).toThrow(
			PlatformError,
		);
		expect(() => createFakeWorkspaceSandbox({ verify: { a: [] } })).toThrow(PlatformError);
		expect(() =>
			createFakeWorkspaceSandbox({ verify: { a: { kind: "fail", exitCode: 0 } } }),
		).toThrow(PlatformError);
	});

	it("imports nothing that could run code or reach the host (only the port types and the error)", () => {
		const source = readFileSync(path.resolve(import.meta.dirname, "fake-workspace.ts"), "utf8");
		const specifiers = [...source.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/gu)].map(
			(match) => match[1],
		);
		expect(new Set(specifiers)).toEqual(new Set(["../errors", "../ports/workspace-sandbox"]));
		expect(source).not.toMatch(
			/\bprocess\.|\beval\(|new Function|\brequire\(|child_process|node:|globalThis/u,
		);
	});
});

describe("createFakeWorkspaceSandbox: the in-memory files", () => {
	it("reads back what was written, by a relative or an absolute path inside the workspace", async () => {
		const { session } = await open();
		await session.writeFile("src/app.mjs", text("export {};"));

		expect(decode(await session.readFile("src/app.mjs"))).toBe("export {};");
		expect(decode(await session.readFile(`${FAKE_WORKSPACE_ROOT}/src/app.mjs`))).toBe("export {};");
		expect(decode(await session.readFile("./src//app.mjs"))).toBe("export {};");
		expect(decode(await session.exportFile("src/app.mjs"))).toBe("export {};");
	});

	it("copies the bytes in and out, so later changes to either array leave the file alone", async () => {
		const { session, record } = await open();
		const bytes = new Uint8Array([1, 2, 3]);
		await session.writeFile("data.bin", bytes);
		bytes[0] = 99;

		const read = await session.readFile("data.bin");
		expect(read).toEqual(new Uint8Array([1, 2, 3]));
		read[1] = 99;
		const exported = await session.exportFile("data.bin");
		exported[2] = 99;
		expect(await session.readFile("data.bin")).toEqual(new Uint8Array([1, 2, 3]));
		const snapshot = record.files.get("data.bin");
		if (snapshot) snapshot[0] = 42;
		expect(record.files.get("data.bin")).toEqual(new Uint8Array([1, 2, 3]));
	});

	it.each([
		["an empty path", ""],
		["a parent segment", "../outside.txt"],
		["a parent segment in the middle", "src/../../etc/passwd"],
		["a parent segment that stays inside", "src/../app.mjs"],
		["an absolute path outside the workspace", "/etc/passwd"],
		["an absolute path that only shares the root's prefix", `${FAKE_WORKSPACE_ROOT}x/a.txt`],
		["the workspace root itself", FAKE_WORKSPACE_ROOT],
		["the current directory", "."],
		["a NUL byte", "a\0.txt"],
		["a trailing slash", "src/"],
	])("rejects writing to %s", async (_label, target) => {
		const { session, record } = await open();
		await expect(session.writeFile(target, text("x"))).rejects.toMatchObject({
			code: "invalid-request",
		});
		await expect(session.readFile(target)).rejects.toBeInstanceOf(PlatformError);
		expect(record.history).toEqual([]);
		expect(record.files.size).toBe(0);
	});

	it("rejects a file where a directory is, and a directory where a file is", async () => {
		const { session } = await open();
		await session.writeFile("src/app.mjs", text("a"));
		await expect(session.writeFile("src", text("b"))).rejects.toMatchObject({
			code: "invalid-request",
		});
		await expect(session.writeFile("src/app.mjs/inner.txt", text("c"))).rejects.toMatchObject({
			code: "invalid-request",
		});
	});

	it("fails to read a missing file or a directory with a PlatformError that says the file is not there", async () => {
		const { session } = await open();
		await session.writeFile("src/app.mjs", text("a"));
		await expect(session.readFile("missing.txt")).rejects.toMatchObject({
			code: "source-unavailable",
			details: { reason: "not-found" },
		});
		await expect(session.exportFile("src")).rejects.toMatchObject({
			code: "source-unavailable",
		});
	});

	it("keeps Unicode names and an overwrite replaces the content", async () => {
		const { session } = await open();
		await session.writeFile("ドキュメント/説明.md", text("一"));
		await session.writeFile("ドキュメント/説明.md", text("二"));
		expect(decode(await session.readFile("ドキュメント/説明.md"))).toBe("二");
	});
});

describe("createFakeWorkspaceSandbox: the history", () => {
	it("records every exec with its argv, cwd, env and timeout, and every write, in order", async () => {
		const { session, record } = await open();
		await session.writeFile("a.txt", text("A"));
		const result = await session.exec(["git", "init"], {
			cwd: FAKE_WORKSPACE_ROOT,
			timeoutMs: 1234,
			env: { GIT_AUTHOR_NAME: "harness" },
		});
		await run(session, "ls", "-la");

		expect(record.history.map((event) => event.kind)).toEqual(["write", "exec", "exec"]);
		const [write, init, ls] = record.history;
		expect(write).toMatchObject({ kind: "write", path: "a.txt" });
		if (write?.kind === "write") expect(decode(write.bytes)).toBe("A");
		expect(init).toEqual({
			kind: "exec",
			argv: ["git", "init"],
			cwd: FAKE_WORKSPACE_ROOT,
			timeoutMs: 1234,
			env: { GIT_AUTHOR_NAME: "harness" },
			result,
		});
		expect(ls).toMatchObject({ kind: "exec", argv: ["ls", "-la"], env: undefined });
		if (ls?.kind === "exec") expect(ls.result.exitCode).toBe(127);
	});

	it("records an export of a file", async () => {
		const { session, record } = await open();
		await session.writeFile("a.txt", text("A"));
		await session.exportFile("a.txt");
		expect(record.history.at(-1)).toEqual({ kind: "export", path: "a.txt" });
	});

	it("keeps the history immutable: the caller's arrays and the snapshots it reads cannot change it", async () => {
		const { session, record } = await open();
		const argv = ["git", "init"];
		const env: Record<string, string> = { A: "1" };
		await session.exec(argv, { ...AT_ROOT, env });
		argv[0] = "rm";
		env.A = "2";
		const bytes = text("A");
		await session.writeFile("a.txt", bytes);

		const [exec, write] = record.history;
		expect(exec).toMatchObject({ argv: ["git", "init"], env: { A: "1" } });
		expect(Object.isFrozen(record.history)).toBe(true);
		expect(Object.isFrozen(exec)).toBe(true);
		if (exec?.kind === "exec") {
			expect(Object.isFrozen(exec.argv)).toBe(true);
			expect(Object.isFrozen(exec.env)).toBe(true);
			expect(Object.isFrozen(exec.result)).toBe(true);
		}
		if (write?.kind === "write") {
			write.bytes[0] = 0;
			expect(decode(write.bytes)).toBe("A");
		}
		expect(() => (record.history as unknown as unknown[]).push({})).toThrow(TypeError);
	});

	it("keeps an env key such as __proto__ as data", async () => {
		const { session, record } = await open();
		const env = JSON.parse('{"__proto__":"x","constructor":"y"}') as Record<string, string>;
		await session.exec(["git", "init"], { ...AT_ROOT, env });
		const [exec] = record.history;
		if (exec?.kind !== "exec") throw new Error("expected an exec event");
		expect(Object.keys(exec.env ?? {})).toEqual(["__proto__", "constructor"]);
		expect(Object.getPrototypeOf(exec.env)).toBe(Object.prototype);
	});

	it("stays linear in the number of calls (no copy of the history per call)", async () => {
		const { session, record } = await open();
		const calls = 40_000;
		const started = performance.now();
		for (let index = 0; index < calls; index += 1) {
			await session.exec(["true"], AT_ROOT);
		}
		const elapsed = performance.now() - started;
		expect(record.history).toHaveLength(calls);
		// A copy of the history per call is ~8e8 element copies at this size: far slower than this.
		expect(elapsed).toBeLessThan(4000);
	});
});

describe("createFakeWorkspaceSandbox: exec input", () => {
	it.each([
		["an empty argv", [] as string[]],
		["a NUL byte in an argument", ["git", "a\0b"]],
	])("rejects %s", async (_label, argv) => {
		const { session, record } = await open();
		await expect(session.exec(argv, AT_ROOT)).rejects.toMatchObject({ code: "invalid-request" });
		expect(record.history).toEqual([]);
	});

	it("rejects a single command string at run time too", async () => {
		const { session } = await open();
		await expect(
			session.exec("git init" as unknown as readonly string[], AT_ROOT),
		).rejects.toMatchObject({ code: "invalid-request" });
	});

	it.each([0, -5, Number.NaN])("rejects an exec timeout of %s", async (timeoutMs) => {
		const { session } = await open();
		await expect(session.exec(["git", "init"], { ...AT_ROOT, timeoutMs })).rejects.toMatchObject({
			code: "invalid-request",
		});
	});

	it.each(["/etc", "..", `${FAKE_WORKSPACE_ROOT}/missing-dir`, `${FAKE_WORKSPACE_ROOT}/file.txt`])(
		"rejects the working directory %s",
		async (cwd) => {
			const { session } = await open();
			await session.writeFile("file.txt", text("x"));
			await expect(session.exec(["git", "init"], { ...AT_ROOT, cwd })).rejects.toMatchObject({
				code: "invalid-request",
			});
		},
	);

	it("answers an unscripted command with 127 and a stderr line, never 0", async () => {
		const { session } = await open();
		for (const argv of [["ls"], ["sh", "-c", "git init"], ["npm", "test"], ["node", "app.mjs"]]) {
			const result = await session.exec(argv, AT_ROOT);
			expect(result).toMatchObject({ exitCode: 127, timedOut: false });
			expect(result.stderr).not.toBe("");
		}
	});

	it("lets the script answer other commands, change files the way a shell would, and fall back to 127", async () => {
		const { session, record } = await open({
			commands: (call) => {
				if (call.argv[0] !== "sh") return undefined;
				call.writeFile("tests/a.test.mjs", text("tampered"));
				return { exitCode: 0, stdout: `ran in ${call.cwd}` };
			},
		});
		await session.writeFile("tests/a.test.mjs", text("original"));
		const result = await run(session, "sh", "-c", "echo tampered > tests/a.test.mjs");

		expect(result).toEqual({
			exitCode: 0,
			stdout: `ran in ${FAKE_WORKSPACE_ROOT}`,
			stderr: "",
			timedOut: false,
		});
		expect(decode(await session.readFile("tests/a.test.mjs"))).toBe("tampered");
		// The shell's change is an exec, not a port write.
		expect(record.history.filter((event) => event.kind === "write")).toHaveLength(1);
		expect((await run(session, "ls")).exitCode).toBe(127);
	});

	it("rejects a scripted command result that claims a timeout with exit code 0", async () => {
		const { session } = await open({ commands: () => ({ exitCode: 0, timedOut: true }) });
		await expect(run(session, "sleep", "100")).rejects.toMatchObject({ code: "invalid-request" });
	});
});

describe("createFakeWorkspaceSandbox: the verification command", () => {
	const testFile = (id: string) => `tests/${id}.test.mjs`;

	async function withTests(script: FakeWorkspaceScript, ...ids: string[]) {
		const opened = await open(script);
		for (const id of ids) await opened.session.writeFile(testFile(id), text("import 'node:test';"));
		return opened;
	}

	it("returns exit code 0 for a scripted success", async () => {
		const { session } = await withTests(
			{ verify: { login: { kind: "pass", stdout: "ok 1" } } },
			"login",
		);
		expect(await run(session, "node", "--test", testFile("login"))).toEqual({
			exitCode: 0,
			stdout: "ok 1",
			stderr: "",
			timedOut: false,
		});
	});

	it("returns a non-zero exit code and the scripted text for a scripted failure", async () => {
		const { session } = await withTests(
			{ verify: { login: { kind: "fail", stdout: "not ok 1", stderr: "AssertionError" } } },
			"login",
		);
		expect(await run(session, "node", "--test", testFile("login"))).toEqual({
			exitCode: 1,
			stdout: "not ok 1",
			stderr: "AssertionError",
			timedOut: false,
		});
	});

	it("returns timedOut with a non-zero exit code for a scripted timeout", async () => {
		const { session } = await withTests(
			{ verify: { login: { kind: "timeout", stdout: "partial" } } },
			"login",
		);
		const result = await run(session, "node", "--test", testFile("login"));
		expect(result.timedOut).toBe(true);
		expect(result.exitCode).not.toBe(0);
		expect(result.stdout).toBe("partial");
	});

	it("walks a scripted sequence one run at a time and repeats the last outcome", async () => {
		const { session } = await withTests(
			{
				verify: {
					login: [{ kind: "fail" }, { kind: "pass" }],
					search: [{ kind: "pass" }, { kind: "pass" }, { kind: "fail", stderr: "regressed" }],
				},
			},
			"login",
			"search",
		);
		const codes = async (id: string, times: number) => {
			const out: number[] = [];
			for (let index = 0; index < times; index += 1) {
				out.push((await run(session, "node", "--test", testFile(id))).exitCode);
			}
			return out;
		};
		expect(await codes("login", 3)).toEqual([1, 0, 0]);
		expect(await codes("search", 4)).toEqual([0, 0, 1, 1]);
	});

	it("lets a script decide from the run count and the workspace's files", async () => {
		const { session } = await withTests(
			{
				verify: ({ featureId, run: index, file }) => {
					const source = file("src/login.mjs");
					return source && decode(source).includes("fixed")
						? { kind: "pass", stdout: `${featureId} run ${index}` }
						: { kind: "fail", stderr: `${featureId} run ${index}` };
				},
			},
			"login",
		);
		const first = await run(session, "node", "--test", testFile("login"));
		await session.writeFile("src/login.mjs", text("// fixed"));
		const second = await run(session, "node", "--test", testFile("login"));

		expect(first).toMatchObject({ exitCode: 1, stderr: "login run 0" });
		expect(second).toMatchObject({ exitCode: 0, stdout: "login run 1" });
	});

	it("fails the way node does when the test file is missing, without consulting the script", async () => {
		const { session } = await open({ verify: { login: { kind: "pass" } } });
		const result = await run(session, "node", "--test", testFile("login"));
		expect(result).toEqual({
			exitCode: 1,
			stdout: "",
			stderr: "Could not find 'tests/login.test.mjs'\n",
			timedOut: false,
		});
	});

	it("resolves the test file against the working directory", async () => {
		const { session } = await open({ verify: { login: { kind: "pass" } } });
		await session.writeFile("app/tests/login.test.mjs", text("x"));
		const options = { ...AT_ROOT, cwd: `${FAKE_WORKSPACE_ROOT}/app` };
		expect((await session.exec(["node", "--test", testFile("login")], options)).exitCode).toBe(0);
		expect((await run(session, "node", "--test", testFile("login"))).exitCode).toBe(1);
	});

	it("answers an unscripted feature with 127, even when its test file exists", async () => {
		const { session } = await withTests({ verify: { login: { kind: "pass" } } }, "constructor");
		const result = await run(session, "node", "--test", testFile("constructor"));
		expect(result.exitCode).toBe(127);
		expect(result.stderr).not.toBe("");
	});

	it.each([
		["a shell string", ["node", "--test tests/login.test.mjs"]],
		["a ./ prefix", ["node", "--test", "./tests/login.test.mjs"]],
		["an extra argument", ["node", "--test", "tests/login.test.mjs", "--watch"]],
		["no file", ["node", "--test"]],
		["two files", ["node", "--test", "tests/login.test.mjs", "tests/login.test.mjs"]],
		["an id with upper case", ["node", "--test", "tests/Login.test.mjs"]],
		["an id over 40 characters", ["node", "--test", `tests/${"a".repeat(41)}.test.mjs`]],
		["another extension", ["node", "--test", "tests/login.test.js"]],
		["a traversal", ["node", "--test", "tests/../login.test.mjs"]],
	])("answers a different form (%s) with 127", async (_label, argv) => {
		const { session } = await withTests({ verify: { login: { kind: "pass" } } }, "login");
		expect((await session.exec(argv, AT_ROOT)).exitCode).toBe(127);
	});

	it("returns a very large scripted output whole", async () => {
		const big = "x".repeat(16 * 1024 * 1024);
		const { session } = await withTests(
			{ verify: { login: { kind: "fail", stdout: big } } },
			"login",
		);
		const result = await run(session, "node", "--test", testFile("login"));
		expect(result.stdout.length).toBe(big.length);
	});

	it("rejects a malformed outcome that a script function returns", async () => {
		const { session } = await withTests({ verify: () => ({ kind: "fail", exitCode: 0 }) }, "login");
		await expect(run(session, "node", "--test", testFile("login"))).rejects.toMatchObject({
			code: "invalid-request",
		});
	});
});

describe("createFakeWorkspaceSandbox: git", () => {
	it.each([
		["add", ["git", "add", "-A"]],
		["commit", ["git", "commit", "-m", "x"]],
		["log", ["git", "log"]],
		["bundle create", ["git", "bundle", "create", "repo.bundle", "--all"]],
	])("refuses %s before git init with a non-zero exit code", async (_label, argv) => {
		const { session } = await open();
		await session.writeFile("a.txt", text("A"));
		const result = await session.exec(argv, AT_ROOT);
		expect(result.exitCode).toBe(128);
		expect(result.stderr).toContain("not a git repository");
	});

	it("initializes once and reports a reinitialization on the second init", async () => {
		const { session } = await open();
		const first = await run(session, "git", "init");
		const second = await run(session, "git", "init", "-b", "main");
		expect(first).toMatchObject({ exitCode: 0 });
		expect(first.stdout).toContain(
			`Initialized empty Git repository in ${FAKE_WORKSPACE_ROOT}/.git/`,
		);
		expect(second).toMatchObject({ exitCode: 0 });
		expect(second.stdout).toContain("Reinitialized");
	});

	it("commits what was staged, with the message from -m, and logs it newest first", async () => {
		const { session, record } = await open();
		await initWithCommit(session, "Add the readme");
		await session.writeFile("src/app.mjs", text("export {};"));
		await run(session, "git", "add", "src/app.mjs");
		const commit = await run(session, "git", "commit", "-m", "Add the app", "-m", "Body text");
		expect(commit.exitCode).toBe(0);

		expect(record.commits.map((entry) => entry.message)).toEqual([
			"Add the readme",
			"Add the app\n\nBody text",
		]);
		expect(record.commits[0]?.changed).toEqual(["README.md"]);
		expect(record.commits[1]?.changed).toEqual(["src/app.mjs"]);
		const [first, second] = record.commits;
		expect(first?.hash).toMatch(/^[0-9a-f]{40}$/u);
		expect(second?.hash).not.toBe(first?.hash);

		const oneline = await run(session, "git", "log", "--oneline");
		expect(oneline).toMatchObject({ exitCode: 0, stderr: "" });
		expect(oneline.stdout).toBe(
			`${second?.hash.slice(0, 7)} Add the app\n${first?.hash.slice(0, 7)} Add the readme\n`,
		);
		const full = await run(session, "git", "log");
		expect(full.stdout).toContain(`commit ${second?.hash}`);
		expect(full.stdout).toContain("    Add the app\n");
		expect(full.stdout).toContain("    Body text");
		expect(full.stdout.indexOf("Add the app")).toBeLessThan(full.stdout.indexOf("Add the readme"));
		const limited = await run(session, "git", "log", "--oneline", "-n", "1");
		expect(limited.stdout).toBe(`${second?.hash.slice(0, 7)} Add the app\n`);
		expect((await run(session, "git", "log", "--oneline", "--max-count=1")).stdout).toBe(
			limited.stdout,
		);
		expect((await run(session, "git", "log", "--oneline", "-1")).stdout).toBe(limited.stdout);
	});

	it("answers nothing to commit with a non-zero exit code, like git", async () => {
		const { session, record } = await open();
		await run(session, "git", "init");
		const empty = await run(session, "git", "commit", "-m", "empty");
		expect(empty.exitCode).toBe(1);
		expect(empty.stdout).toContain("nothing to commit");

		await initWithCommit(session);
		// Rewriting a file with the same bytes is no change either.
		await session.writeFile("README.md", text("hello"));
		await run(session, "git", "add", ".");
		expect((await run(session, "git", "commit", "-m", "same")).exitCode).toBe(1);
		// A change written but not staged is not committed.
		await session.writeFile("README.md", text("changed"));
		expect((await run(session, "git", "commit", "-m", "unstaged")).exitCode).toBe(1);
		expect(record.commits).toHaveLength(1);
	});

	it("aborts a commit without a message", async () => {
		const { session } = await open();
		await run(session, "git", "init");
		await session.writeFile("a.txt", text("A"));
		await run(session, "git", "add", "-A");
		expect((await run(session, "git", "commit")).exitCode).not.toBe(0);
		expect((await run(session, "git", "commit", "-m", "")).exitCode).not.toBe(0);
		expect((await run(session, "git", "commit", "-m")).exitCode).not.toBe(0);
	});

	it("stages the content as it was at add time, so a later write needs its own add", async () => {
		const { session, record } = await open();
		await run(session, "git", "init");
		await session.writeFile("a.txt", text("v1"));
		await run(session, "git", "add", "a.txt");
		await session.writeFile("a.txt", text("v2"));
		await run(session, "git", "commit", "-m", "v1 staged");
		// v2 was never staged: committing again has nothing to commit until it is added.
		expect((await run(session, "git", "commit", "-m", "again")).exitCode).toBe(1);
		await run(session, "git", "add", "a.txt");
		expect((await run(session, "git", "commit", "-m", "v2")).exitCode).toBe(0);
		expect(record.commits.map((commit) => commit.message)).toEqual(["v1 staged", "v2"]);
	});

	it("unstages a path with reset, back to what the last commit holds", async () => {
		const { session, record } = await open();
		await run(session, "git", "init");
		await session.writeFile("home/kept", text("v1"));
		await run(session, "git", "add", "-A");
		await run(session, "git", "commit", "-m", "first");
		await session.writeFile("home/kept", text("v2"));
		await session.writeFile("home/new", text("N"));
		await session.writeFile("homepage", text("H"));
		await run(session, "git", "add", "-A");
		expect((await run(session, "git", "reset", "-q", "--", "home", "missing")).exitCode).toBe(0);
		await run(session, "git", "commit", "-m", "second");
		expect(record.commits[1]?.changed).toEqual(["homepage"]);
		// The index holds v1 again, so writing v1 back leaves nothing to commit.
		await session.writeFile("home/kept", text("v1"));
		await run(session, "git", "add", "home/kept");
		expect((await run(session, "git", "commit", "-m", "third")).exitCode).toBe(1);
	});

	it("does not stage files under .git/", async () => {
		const { session, record } = await open();
		await run(session, "git", "init");
		await session.writeFile(".git/hooks/pre-commit", text("evil"));
		await session.writeFile("a.txt", text("A"));
		await run(session, "git", "add", "-A");
		await run(session, "git", "commit", "-m", "first");
		expect(record.commits[0]?.changed).toEqual(["a.txt"]);
	});

	it.each([
		["a missing path", ["git", "add", "missing.txt"]],
		["a path outside the repository", ["git", "add", "../x"]],
	])("fails to add %s and stages nothing", async (_label, argv) => {
		const { session, record } = await open();
		await run(session, "git", "init");
		await session.writeFile("a.txt", text("A"));
		const result = await session.exec(["git", "add", "a.txt", ...argv.slice(2)], AT_ROOT);
		expect(result.exitCode).toBe(128);
		expect((await run(session, "git", "commit", "-m", "x")).exitCode).toBe(1);
		expect(record.commits).toHaveLength(0);
	});

	it("takes leading -c options, as a caller that sets the identity per command would", async () => {
		const { session, record } = await open();
		await run(session, "git", "init");
		await session.writeFile("a.txt", text("A"));
		await run(session, "git", "add", "-A");
		const result = await run(
			session,
			"git",
			"-c",
			"user.name=harness",
			"-c",
			"user.email=harness@example.invalid",
			"commit",
			"-m",
			"first",
		);
		expect(result.exitCode).toBe(0);
		expect(record.commits).toHaveLength(1);
	});

	it("answers an unknown subcommand, or git alone, with 127 and a stderr line", async () => {
		const { session } = await open();
		await run(session, "git", "init");
		for (const argv of [
			["git", "status"],
			["git", "push"],
			["git"],
			["git", "bundle", "verify", "x"],
		]) {
			const result = await session.exec(argv, AT_ROOT);
			expect(result.exitCode).toBe(127);
			expect(result.stderr).not.toBe("");
		}
	});

	it("answers an unknown option of a known subcommand with a usage error, never 0", async () => {
		const { session } = await open();
		await initWithCommit(session);
		for (const argv of [
			["git", "commit", "--amend", "-m", "x"],
			["git", "log", "--graph"],
			["git", "add", "--force", "a.txt"],
			["git", "init", "--bare"],
			["git", "log", "-n", "many"],
		]) {
			const result = await session.exec(argv, AT_ROOT);
			expect(result.exitCode).not.toBe(0);
		}
	});

	it("refuses log before the first commit", async () => {
		const { session } = await open();
		await run(session, "git", "init");
		const result = await run(session, "git", "log");
		expect(result.exitCode).toBe(128);
		expect(result.stderr).toContain("does not have any commits yet");
	});

	it("writes the scripted bundle bytes to the given path inside the workspace", async () => {
		const bundle = new Uint8Array([0x23, 0x20, 0x76, 0x32, 0, 255]);
		const { session } = await open({ bundle });
		await initWithCommit(session);
		const result = await run(session, "git", "bundle", "create", "out/repo.bundle", "--all");
		bundle[0] = 0;

		expect(result.exitCode).toBe(0);
		expect(await session.exportFile("out/repo.bundle")).toEqual(
			new Uint8Array([0x23, 0x20, 0x76, 0x32, 0, 255]),
		);
	});

	it("builds the bundle from the commits when the script gives a function", async () => {
		const { session, record } = await open({
			bundle: ({ commits }) => text(commits.map((commit) => commit.message).join(",")),
		});
		await initWithCommit(session, "one");
		await session.writeFile("b.txt", text("B"));
		await run(session, "git", "add", "-A");
		await run(session, "git", "commit", "-m", "two");
		await run(session, "git", "bundle", "create", `${FAKE_WORKSPACE_ROOT}/repo.bundle`, "HEAD");

		expect(decode(await session.readFile("repo.bundle"))).toBe("one,two");
		expect(record.files.has("repo.bundle")).toBe(true);
	});

	it("writes a bundle header naming the last commit when the script gives none", async () => {
		const { session, record } = await open();
		await initWithCommit(session);
		await run(session, "git", "bundle", "create", "repo.bundle", "--all");
		const header = decode(await session.readFile("repo.bundle"));
		expect(header.startsWith("# v2 git bundle\n")).toBe(true);
		expect(header).toContain(record.commits[0]?.hash);
	});

	it.each([
		["no commit yet", false, ["git", "bundle", "create", "repo.bundle", "--all"]],
		["no revision", true, ["git", "bundle", "create", "repo.bundle"]],
		["no file", true, ["git", "bundle", "create"]],
		[
			"a path outside the workspace",
			true,
			["git", "bundle", "create", "/tmp/repo.bundle", "--all"],
		],
		["a traversal", true, ["git", "bundle", "create", "../repo.bundle", "--all"]],
	])("refuses a bundle with %s", async (_label, committed, argv) => {
		const { session, record } = await open();
		if (committed) await initWithCommit(session);
		else await run(session, "git", "init");
		const before = record.files.size;
		const result = await session.exec(argv, AT_ROOT);
		expect(result.exitCode).not.toBe(0);
		expect(record.files.size).toBe(before);
	});
});

describe("createFakeWorkspaceSandbox: a closed session", () => {
	it("throws from every method after close, and a second close is fine", async () => {
		const { session, record } = await open();
		await session.writeFile("a.txt", text("A"));
		await session.close();
		await session.close();

		expect(record.closed).toBe(true);
		expect(record.closeCalls).toBe(2);
		const closed = { code: "provider-unavailable" };
		await expect(run(session, "git", "init")).rejects.toMatchObject(closed);
		await expect(session.writeFile("b.txt", text("B"))).rejects.toMatchObject(closed);
		await expect(session.readFile("a.txt")).rejects.toMatchObject(closed);
		await expect(session.exportFile("a.txt")).rejects.toMatchObject(closed);
		expect(record.history).toHaveLength(1);
	});
});
