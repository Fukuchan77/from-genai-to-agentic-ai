import { describe, expect, it } from "vitest";
import { PlatformError } from "../errors";
import type { ExecResult, WorkspaceSession } from "../ports/workspace-sandbox";
import { createFakeWorkspaceSandbox, type FakeWorkspaceScript } from "../sandbox/fake-workspace";
import type { Feature } from "./feature-list";
import { CanonicalVerificationScripts, VerificationScriptError } from "./verification-scripts";
import { VERIFY_OUTPUT_TAIL_CHARS, verifyFeature } from "./verify";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const CANONICAL_TEXT = 'import test from "node:test";\ntest("works", () => {});\n';
const TIMEOUT_MS = 12_345;

const feature = (id: string): Feature => ({
	id,
	description: `feature ${id}`,
	verify: `tests/${id}.test.mjs`,
	passes: false,
});

async function openFake(script: FakeWorkspaceScript) {
	const provider = createFakeWorkspaceSandbox(script);
	const session = await provider.create({ timeoutMs: 60_000 });
	const record = provider.sessions[0];
	if (!record) throw new Error("the provider recorded no session");
	return { session, record };
}

function scriptsWith(...ids: string[]): CanonicalVerificationScripts {
	const scripts = new CanonicalVerificationScripts();
	for (const id of ids) scripts.register(id, encode(`${CANONICAL_TEXT}// ${id}\n`));
	return scripts;
}

/** A session whose exec answers with one fixed result; the file calls work in memory. */
function execStub(result: ExecResult) {
	const calls: string[] = [];
	const files = new Map<string, Uint8Array>();
	const session: WorkspaceSession = {
		async exec(argv) {
			calls.push(`exec:${argv.join(" ")}`);
			return result;
		},
		async writeFile(path, bytes) {
			calls.push(`write:${path}`);
			files.set(path, bytes);
		},
		async readFile(path) {
			calls.push(`read:${path}`);
			const content = files.get(path);
			if (content === undefined) throw new Error("ENOENT");
			return content;
		},
		exportFile: () => Promise.reject(new Error("unexpected call")),
		close: () => Promise.reject(new Error("unexpected call")),
	};
	return { session, calls };
}

describe("verifyFeature: what runs in the workspace", () => {
	it("writes the canonical test back, then runs node --test on it as an argv", async () => {
		const { session, record } = await openFake({ verify: { "login-form": { kind: "pass" } } });
		const scripts = scriptsWith("login-form");
		// The Worker left a different test behind.
		await session.writeFile("tests/login-form.test.mjs", encode("// weakened\n"));

		await verifyFeature(session, feature("login-form"), TIMEOUT_MS, scripts);

		const events = record.history.filter((event) => event.kind !== "export");
		// history: the Worker's own write, the canonical write, then the exec.
		expect(events.map((event) => event.kind)).toEqual(["write", "write", "exec"]);
		const exec = events[2];
		if (exec?.kind !== "exec") throw new Error("expected an exec event");
		expect(exec.argv).toEqual(["node", "--test", "tests/login-form.test.mjs"]);
		expect(exec.cwd).toBe("/work");
		expect(exec.timeoutMs).toBe(TIMEOUT_MS);
		expect(decode(record.files.get("tests/login-form.test.mjs") ?? new Uint8Array())).toBe(
			`${CANONICAL_TEXT}// login-form\n`,
		);
	});

	it("runs the canonical bytes: a test the Worker weakened does not decide the verdict", async () => {
		const canonicalBytes = `${CANONICAL_TEXT}// login-form\n`;
		const { session } = await openFake({
			verify: ({ file }) => {
				const content = file("tests/login-form.test.mjs");
				return content !== undefined && decode(content) === canonicalBytes
					? { kind: "fail", stdout: "the real test failed" }
					: { kind: "pass" };
			},
		});
		await session.writeFile("tests/login-form.test.mjs", encode("// always passes\n"));

		const result = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);

		expect(result.passed).toBe(false);
		expect(result.summary).toContain("the real test failed");
	});

	it("reports tampering found by the restore, and still verifies", async () => {
		const { session } = await openFake({ verify: { "login-form": { kind: "pass" } } });
		await session.writeFile("tests/login-form.test.mjs", encode("// weakened\n"));
		const tampered = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);
		expect(tampered).toMatchObject({ passed: true, tampered: true });

		const second = await openFake({ verify: { "login-form": { kind: "pass" } } });
		const scripts = scriptsWith("login-form");
		await second.session.writeFile(
			"tests/login-form.test.mjs",
			encode(`${CANONICAL_TEXT}// login-form\n`),
		);
		const untouched = await verifyFeature(
			second.session,
			feature("login-form"),
			TIMEOUT_MS,
			scripts,
		);
		expect(untouched).toMatchObject({ passed: true, tampered: false });
	});

	it("verifies the feature it was given when the features share a workspace", async () => {
		const { session } = await openFake({
			verify: { "a-1": { kind: "pass" }, "b-2": { kind: "fail", stdout: "b broke" } },
		});
		const scripts = scriptsWith("a-1", "b-2");
		expect((await verifyFeature(session, feature("a-1"), TIMEOUT_MS, scripts)).passed).toBe(true);
		expect((await verifyFeature(session, feature("b-2"), TIMEOUT_MS, scripts)).passed).toBe(false);
	});

	it("does not run anything when the feature has no registered test", async () => {
		const { session, record } = await openFake({ verify: { "login-form": { kind: "pass" } } });
		const failure = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("other"),
		).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(VerificationScriptError);
		expect(record.history).toHaveLength(0);
	});

	it("does not run anything when the canonical test cannot be written back", async () => {
		const calls: string[] = [];
		const session: WorkspaceSession = {
			exec: async (argv) => {
				calls.push(`exec:${argv.join(" ")}`);
				return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
			},
			writeFile: () => Promise.reject(new Error("disk full")),
			readFile: () => Promise.reject(new Error("ENOENT")),
			exportFile: () => Promise.reject(new Error("unexpected call")),
			close: () => Promise.reject(new Error("unexpected call")),
		};
		const failure = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(VerificationScriptError);
		expect(calls).toEqual([]);
	});

	it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
		"rejects the time limit %s before touching the workspace",
		async (timeoutMs) => {
			const { session, record } = await openFake({ verify: { "login-form": { kind: "pass" } } });
			const failure = await verifyFeature(
				session,
				feature("login-form"),
				timeoutMs,
				scriptsWith("login-form"),
			).catch((error: unknown) => error);
			expect(failure).toBeInstanceOf(PlatformError);
			expect((failure as PlatformError).code).toBe("invalid-request");
			expect(record.history).toHaveLength(0);
		},
	);
});

describe("verifyFeature: the verdict", () => {
	it("passes only on exit code 0, with an empty summary", async () => {
		const { session } = await openFake({
			verify: { "login-form": { kind: "pass", stdout: "# pass 1\n" } },
		});
		const result = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);
		expect(result).toMatchObject({
			featureId: "login-form",
			passed: true,
			outcome: "passed",
			exitCode: 0,
			timedOut: false,
			summary: "",
		});
	});

	it("fails on a non-zero exit code and returns the failing output", async () => {
		const { session } = await openFake({
			verify: { "login-form": { kind: "fail", stdout: "not ok 1 - works\n", exitCode: 3 } },
		});
		const result = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);
		expect(result).toMatchObject({
			passed: false,
			outcome: "failed",
			exitCode: 3,
			timedOut: false,
		});
		expect(result.summary).toContain("not ok 1 - works");
		expect(result.summary).toContain("3");
	});

	it("reports a timeout as its own outcome and keeps the output the run left", async () => {
		const { session } = await openFake({
			verify: { "login-form": { kind: "timeout", stderr: "still waiting for the server\n" } },
		});
		const result = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);
		expect(result).toMatchObject({ passed: false, outcome: "timeout", timedOut: true });
		expect(result.summary).toContain(String(TIMEOUT_MS));
		expect(result.summary).toContain("still waiting for the server");
	});

	it("is not a pass when the run timed out, even with exit code 0", async () => {
		const { session } = await execStub({
			exitCode: 0,
			stdout: "all ok",
			stderr: "",
			timedOut: true,
		});
		const result = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);
		expect(result.passed).toBe(false);
		expect(result.outcome).toBe("timeout");
	});

	it("does not treat a signal-style exit code such as 137 as a pass", async () => {
		const { session } = execStub({ exitCode: 137, stdout: "", stderr: "Killed", timedOut: false });
		const result = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);
		expect(result).toMatchObject({ passed: false, outcome: "failed", exitCode: 137 });
	});

	it("lets an exec failure (an abort, a closed workspace) propagate instead of reporting a verdict", async () => {
		const session: WorkspaceSession = {
			exec: () => Promise.reject(new Error("workspace gone")),
			writeFile: async () => {},
			readFile: () => Promise.reject(new Error("ENOENT")),
			exportFile: () => Promise.reject(new Error("unexpected call")),
			close: () => Promise.reject(new Error("unexpected call")),
		};
		await expect(
			verifyFeature(session, feature("login-form"), TIMEOUT_MS, scriptsWith("login-form")),
		).rejects.toThrow("workspace gone");
	});
});

describe("verifyFeature: the output summary", () => {
	it("keeps the end of a long output, where the failure is, and drops the start", async () => {
		const head = "HEAD-MARKER ".repeat(1);
		const tail = "TAIL-MARKER";
		const filler = "x".repeat(VERIFY_OUTPUT_TAIL_CHARS * 3);
		const { session } = execStub({
			exitCode: 1,
			stdout: `${head}${filler}${tail}`,
			stderr: "",
			timedOut: false,
		});
		const result = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);
		expect(result.summary).toContain(tail);
		expect(result.summary).not.toContain("HEAD-MARKER");
		// The cap covers the output; the header and truncation mark add a small fixed amount.
		expect(result.summary.length).toBeLessThan(VERIFY_OUTPUT_TAIL_CHARS + 200);
	});

	it("shows stderr after stdout, both inside the cap", async () => {
		const { session } = execStub({
			exitCode: 1,
			stdout: "out-line",
			stderr: "err-line",
			timedOut: false,
		});
		const result = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);
		expect(result.summary.indexOf("out-line")).toBeGreaterThanOrEqual(0);
		expect(result.summary.indexOf("err-line")).toBeGreaterThan(result.summary.indexOf("out-line"));
	});

	it("does not mark the output as cut when it fits the cap", async () => {
		const { session } = execStub({ exitCode: 1, stdout: "short", stderr: "", timedOut: false });
		const result = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);
		expect(result.summary).toContain("short");
		expect(result.summary).not.toContain("...");
	});

	it("never starts the kept tail in the middle of a surrogate pair", async () => {
		// The cut falls between the two halves of an emoji.
		const emoji = "\u{1F600}";
		const stdout = `${emoji}${"y".repeat(VERIFY_OUTPUT_TAIL_CHARS - 1)}`;
		const { session } = execStub({ exitCode: 1, stdout, stderr: "", timedOut: false });
		const result = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);
		expect(result.summary.isWellFormed()).toBe(true);
	});

	it("gives a failure with no output a summary that still names the exit code", async () => {
		const { session } = execStub({ exitCode: 2, stdout: "", stderr: "", timedOut: false });
		const result = await verifyFeature(
			session,
			feature("login-form"),
			TIMEOUT_MS,
			scriptsWith("login-form"),
		);
		expect(result.summary).toContain("2");
	});
});
