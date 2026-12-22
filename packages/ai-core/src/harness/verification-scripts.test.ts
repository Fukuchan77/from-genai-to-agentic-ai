import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformError } from "../errors";
import type { WorkspaceSession } from "../ports/workspace-sandbox";
import {
	CanonicalVerificationScripts,
	VerificationScriptError,
	verificationScriptPath,
} from "./verification-scripts";

/** Counts every hash the module computes, so a test can prove when hashing happens. */
const hashCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("node:crypto", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:crypto")>();
	return {
		...actual,
		createHash: (...args: Parameters<typeof actual.createHash>) => {
			hashCalls.count += 1;
			return actual.createHash(...args);
		},
	};
});

const CANARY = "canary-marker-7c1e";
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const CANONICAL_TEXT = 'import test from "node:test";\ntest("works", () => {});\n';

interface StubOptions {
	readonly readFile?: (path: string) => Promise<Uint8Array>;
	readonly writeFile?: (path: string, bytes: Uint8Array) => Promise<void>;
}

/**
 * A tiny in-memory session that records the order of reads and writes. Only the two file calls are
 * used by the module; the rest fail loudly so an unexpected call shows up. Like the container
 * workspace it takes only absolute paths below `/work`; files and calls are kept by relative path.
 */
function stubSession(initial: Record<string, string | Uint8Array> = {}, options: StubOptions = {}) {
	const files = new Map<string, Uint8Array>(
		Object.entries(initial).map(([path, content]) => [
			path,
			typeof content === "string" ? encode(content) : content,
		]),
	);
	const calls: string[] = [];
	const unexpected = () => Promise.reject(new Error("unexpected call"));
	const insideWorkspace = (path: string): string => {
		if (!path.startsWith("/work/")) throw new Error(`refused: ${path}`);
		return path.slice("/work/".length);
	};
	const session: WorkspaceSession = {
		exec: unexpected,
		exportFile: unexpected,
		close: unexpected,
		async readFile(absolute) {
			const path = insideWorkspace(absolute);
			calls.push(`read:${path}`);
			if (options.readFile) return options.readFile(path);
			const content = files.get(path);
			if (content === undefined) throw new Error(`ENOENT: ${path}`);
			return content.slice();
		},
		async writeFile(absolute, bytes) {
			const path = insideWorkspace(absolute);
			calls.push(`write:${path}`);
			if (options.writeFile) return options.writeFile(path, bytes);
			files.set(path, bytes);
		},
	};
	return { session, files, calls };
}

function scriptsWith(...ids: string[]): CanonicalVerificationScripts {
	const scripts = new CanonicalVerificationScripts();
	for (const id of ids) scripts.register(id, encode(`${CANONICAL_TEXT}// ${id}\n`));
	return scripts;
}

function registrationFailure(run: () => unknown): PlatformError {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(PlatformError);
		return error as PlatformError;
	}
	throw new Error("expected the call to throw");
}

async function restoreFailure(run: () => Promise<unknown>): Promise<VerificationScriptError> {
	try {
		await run();
	} catch (error) {
		expect(error).toBeInstanceOf(VerificationScriptError);
		expect(error).toBeInstanceOf(PlatformError);
		return error as VerificationScriptError;
	}
	throw new Error("expected the call to reject");
}

beforeEach(() => {
	hashCalls.count = 0;
});

describe("verificationScriptPath", () => {
	it("is tests/<id>.test.mjs, the path the feature list names", () => {
		expect(verificationScriptPath("login-form")).toBe("tests/login-form.test.mjs");
	});
});

describe("CanonicalVerificationScripts.register", () => {
	it("keeps the path and the SHA-256 of the registered bytes", () => {
		const scripts = new CanonicalVerificationScripts();
		const bytes = encode(CANONICAL_TEXT);
		scripts.register("login-form", bytes);
		expect(scripts.get("login-form")).toEqual({
			featureId: "login-form",
			path: "tests/login-form.test.mjs",
			sha256: sha256(encode(CANONICAL_TEXT)),
		});
		expect(scripts.has("login-form")).toBe(true);
		expect(scripts.has("other")).toBe(false);
		expect(scripts.get("other")).toBeUndefined();
	});

	it("lists the registered ids in registration order", () => {
		expect(scriptsWith("b-2", "a-1", "c-3").featureIds()).toEqual(["b-2", "a-1", "c-3"]);
	});

	it.each([
		["an empty id", ""],
		["a slash", "a/b"],
		["a parent segment", ".."],
		["a dot", "a.b"],
		["a NUL byte", "a\0b"],
		["upper case", "Login"],
		["whitespace", "a b"],
		["a backslash", "a\\b"],
		["more than 40 characters", "a".repeat(41)],
		["a fullwidth lookalike", "ａ"],
	])("rejects %s in the id without echoing it", (_label, id) => {
		const scripts = new CanonicalVerificationScripts();
		const failure = registrationFailure(() => scripts.register(id, encode("x")));
		expect(failure.code).toBe("invalid-request");
		expect(failure.details).toEqual({});
		// The canary alone is a valid id, so it is only appended to an id that is already invalid.
		if (id !== "") {
			const marked = registrationFailure(() => scripts.register(`${id}${CANARY}`, encode("x")));
			expect(JSON.stringify({ m: marked.message, d: marked.details })).not.toContain(CANARY);
		}
		expect(scripts.featureIds()).toEqual([]);
	});

	it("accepts an id of exactly 40 characters", () => {
		const scripts = new CanonicalVerificationScripts();
		scripts.register("a".repeat(40), encode("x"));
		expect(scripts.has("a".repeat(40))).toBe(true);
	});

	it("rejects a second registration of the same id and keeps the first", () => {
		const scripts = scriptsWith("login-form");
		const before = scripts.get("login-form");
		const failure = registrationFailure(() => scripts.register("login-form", encode("other")));
		expect(failure.code).toBe("invalid-request");
		expect(failure.details).toEqual({ featureId: "login-form" });
		expect(scripts.get("login-form")).toEqual(before);
		expect(scripts.featureIds()).toEqual(["login-form"]);
	});

	it("rejects empty content", () => {
		const scripts = new CanonicalVerificationScripts();
		const failure = registrationFailure(() => scripts.register("login-form", new Uint8Array()));
		expect(failure.code).toBe("invalid-request");
		expect(scripts.has("login-form")).toBe(false);
	});

	it("stores a copy: changing the caller's array later changes neither bytes nor hash", async () => {
		const scripts = new CanonicalVerificationScripts();
		const bytes = encode(CANONICAL_TEXT);
		scripts.register("login-form", bytes);
		bytes.fill(0x41);
		expect(scripts.get("login-form")?.sha256).toBe(sha256(encode(CANONICAL_TEXT)));
		const { session, files } = stubSession({ "tests/login-form.test.mjs": CANONICAL_TEXT });
		const result = await scripts.restoreBeforeVerify(session, "login-form");
		expect(result.tampered).toBe(false);
		expect(decode(files.get("tests/login-form.test.mjs") ?? new Uint8Array())).toBe(CANONICAL_TEXT);
	});

	it("keeps a view of a sub-array's bytes only, not of the whole buffer behind it", async () => {
		const backing = encode(`XXXX${CANONICAL_TEXT}YYYY`);
		const view = backing.subarray(4, 4 + encode(CANONICAL_TEXT).length);
		const scripts = new CanonicalVerificationScripts();
		scripts.register("login-form", view);
		expect(scripts.get("login-form")?.sha256).toBe(sha256(encode(CANONICAL_TEXT)));
		const { session, files } = stubSession();
		await scripts.restoreBeforeVerify(session, "login-form");
		expect(decode(files.get("tests/login-form.test.mjs") ?? new Uint8Array())).toBe(CANONICAL_TEXT);
	});

	it("hashes once per registration and never at lookup", () => {
		const scripts = new CanonicalVerificationScripts();
		scripts.register("a-1", encode("one"));
		scripts.register("a-2", encode("two"));
		expect(hashCalls.count).toBe(2);
		scripts.get("a-1");
		scripts.featureIds();
		scripts.has("a-2");
		expect(hashCalls.count).toBe(2);
	});
});

describe("CanonicalVerificationScripts.restoreBeforeVerify", () => {
	it("reads the container's file first, then writes the canonical bytes back", async () => {
		const scripts = scriptsWith("login-form");
		const { session, calls } = stubSession({
			"tests/login-form.test.mjs": `${CANONICAL_TEXT}// login-form\n`,
		});
		await scripts.restoreBeforeVerify(session, "login-form");
		expect(calls).toEqual(["read:tests/login-form.test.mjs", "write:tests/login-form.test.mjs"]);
	});

	it("reports an unchanged file with equal hashes and still writes it back", async () => {
		const content = `${CANONICAL_TEXT}// login-form\n`;
		const scripts = scriptsWith("login-form");
		const { session, calls } = stubSession({ "tests/login-form.test.mjs": content });
		const result = await scripts.restoreBeforeVerify(session, "login-form");
		expect(result).toEqual({
			featureId: "login-form",
			path: "tests/login-form.test.mjs",
			tampered: false,
			canonicalSha256: sha256(encode(content)),
			containerSha256: sha256(encode(content)),
		});
		expect(calls.filter((call) => call.startsWith("write:"))).toHaveLength(1);
	});

	it("reports a rewritten file as tampered, with both hashes, and restores the canonical bytes", async () => {
		const canonical = `${CANONICAL_TEXT}// login-form\n`;
		const forged = 'import test from "node:test";\ntest("works", () => {}); // always passes\n';
		const scripts = scriptsWith("login-form");
		const { session, files } = stubSession({ "tests/login-form.test.mjs": forged });
		const result = await scripts.restoreBeforeVerify(session, "login-form");
		expect(result.tampered).toBe(true);
		expect(result.canonicalSha256).toBe(sha256(encode(canonical)));
		expect(result.containerSha256).toBe(sha256(encode(forged)));
		expect(decode(files.get("tests/login-form.test.mjs") ?? new Uint8Array())).toBe(canonical);
	});

	it("keeps the registered bytes as the canonical copy after a tampered file was seen", async () => {
		const canonical = `${CANONICAL_TEXT}// login-form\n`;
		const scripts = scriptsWith("login-form");
		const { session, files } = stubSession({ "tests/login-form.test.mjs": "forged one" });
		await scripts.restoreBeforeVerify(session, "login-form");
		files.set("tests/login-form.test.mjs", encode("forged one"));
		const second = await scripts.restoreBeforeVerify(session, "login-form");
		expect(second.tampered).toBe(true);
		expect(second.canonicalSha256).toBe(sha256(encode(canonical)));
		expect(scripts.get("login-form")?.sha256).toBe(sha256(encode(canonical)));
		expect(decode(files.get("tests/login-form.test.mjs") ?? new Uint8Array())).toBe(canonical);
	});

	it("treats a missing file as tampering evidence, not a crash, and writes the canonical copy", async () => {
		const scripts = scriptsWith("login-form");
		const { session, files, calls } = stubSession();
		const result = await scripts.restoreBeforeVerify(session, "login-form");
		expect(result.tampered).toBe(true);
		expect(result.containerSha256).toBeUndefined();
		expect(calls).toEqual(["read:tests/login-form.test.mjs", "write:tests/login-form.test.mjs"]);
		expect(decode(files.get("tests/login-form.test.mjs") ?? new Uint8Array())).toBe(
			`${CANONICAL_TEXT}// login-form\n`,
		);
	});

	it("writes the canonical copy even when hashing what the container returned throws", async () => {
		const scripts = scriptsWith("login-form");
		const { session, calls } = stubSession(
			{},
			{ readFile: async () => ({ length: 1 }) as unknown as Uint8Array },
		);
		const result = await scripts.restoreBeforeVerify(session, "login-form");
		expect(result.tampered).toBe(true);
		expect(result.containerSha256).toBeUndefined();
		expect(calls).toContain("write:tests/login-form.test.mjs");
	});

	it("writes a copy of the canonical bytes, so a session that keeps and changes them cannot alter the canonical copy", async () => {
		const scripts = scriptsWith("login-form");
		const { session, files } = stubSession();
		await scripts.restoreBeforeVerify(session, "login-form");
		files.get("tests/login-form.test.mjs")?.fill(0x41);
		const second = stubSession();
		await scripts.restoreBeforeVerify(second.session, "login-form");
		expect(decode(second.files.get("tests/login-form.test.mjs") ?? new Uint8Array())).toBe(
			`${CANONICAL_TEXT}// login-form\n`,
		);
	});

	it("hashes only the container's content on a restore, never the canonical bytes again", async () => {
		const scripts = scriptsWith("login-form");
		const { session } = stubSession({ "tests/login-form.test.mjs": "x" });
		hashCalls.count = 0;
		await scripts.restoreBeforeVerify(session, "login-form");
		expect(hashCalls.count).toBe(1);
	});

	it.each([
		["CRLF line endings", (text: string) => text.replaceAll("\n", "\r\n")],
		["a missing trailing newline", (text: string) => text.slice(0, -1)],
		["an extra trailing newline", (text: string) => `${text}\n`],
		["a byte order mark", (text: string) => `\uFEFF${text}`],
		["a Cyrillic lookalike letter", (text: string) => text.replace("test(", "t\u0435st(")],
		["a fullwidth lookalike letter", (text: string) => text.replace("works", "work\uFF53")],
		["a zero-width space", (text: string) => text.replace("works", "wo\u200Brks")],
		["decomposed Unicode", (text: string) => text.normalize("NFD")],
	])("treats %s as a different file", async (_label, vary) => {
		const canonical = 'import test from "node:test";\ntest("caf\u00E9 works", () => {});\n';
		const variant = vary(canonical);
		expect(variant).not.toBe(canonical);
		const scripts = new CanonicalVerificationScripts();
		scripts.register("login-form", encode(canonical));
		const { session } = stubSession({ "tests/login-form.test.mjs": variant });
		const result = await scripts.restoreBeforeVerify(session, "login-form");
		expect(result.tampered).toBe(true);
	});

	it("rejects an unknown feature id without touching the container", async () => {
		const scripts = scriptsWith("login-form");
		const { session, calls } = stubSession();
		const failure = await restoreFailure(() =>
			scripts.restoreBeforeVerify(session, `unknown${CANARY}`),
		);
		expect(failure.code).toBe("invalid-request");
		expect(failure.reason).toBe("unknown-feature");
		expect(JSON.stringify({ m: failure.message, d: failure.details })).not.toContain(CANARY);
		expect(calls).toEqual([]);
	});

	it("surfaces a failed write as a typed error that carries only the feature id", async () => {
		const scripts = scriptsWith("login-form");
		const { session, calls } = stubSession(
			{ "tests/login-form.test.mjs": `${CANONICAL_TEXT}// login-form\n` },
			{
				writeFile: async () => {
					throw new Error(`EACCES /workspace/tests/login-form.test.mjs ${CANARY}`);
				},
			},
		);
		const failure = await restoreFailure(() => scripts.restoreBeforeVerify(session, "login-form"));
		expect(failure.code).toBe("provider-unavailable");
		expect(failure.reason).toBe("restore-failed");
		expect(failure.details).toEqual({ featureId: "login-form" });
		expect(failure.cause).toBeUndefined();
		expect(JSON.stringify({ m: failure.message, d: failure.details })).not.toContain(CANARY);
		expect(failure.message).not.toContain("/workspace");
		expect(calls).toEqual(["read:tests/login-form.test.mjs", "write:tests/login-form.test.mjs"]);
	});

	it("never reports an unchanged file when both the read and the write fail", async () => {
		const scripts = scriptsWith("login-form");
		const { session, calls } = stubSession(
			{},
			{
				readFile: async () => {
					throw new Error(CANARY);
				},
				writeFile: async () => {
					throw new Error(CANARY);
				},
			},
		);
		const failure = await restoreFailure(() => scripts.restoreBeforeVerify(session, "login-form"));
		expect(failure.reason).toBe("restore-failed");
		expect(JSON.stringify({ m: failure.message, d: failure.details })).not.toContain(CANARY);
		expect(calls).toEqual(["read:tests/login-form.test.mjs", "write:tests/login-form.test.mjs"]);
	});

	it("does not quote the container's content in the result", async () => {
		const scripts = scriptsWith("login-form");
		const { session } = stubSession({ "tests/login-form.test.mjs": CANARY });
		const result = await scripts.restoreBeforeVerify(session, "login-form");
		expect(JSON.stringify(result)).not.toContain(CANARY);
	});

	it("handles a multi-megabyte script with one hash per side", async () => {
		const large = new Uint8Array(4 * 1024 * 1024).fill(0x61);
		const scripts = new CanonicalVerificationScripts();
		scripts.register("large", large);
		const forged = large.slice();
		forged[forged.length - 1] = 0x62;
		const { session, files } = stubSession({ "tests/large.test.mjs": forged });
		const result = await scripts.restoreBeforeVerify(session, "large");
		expect(result.tampered).toBe(true);
		// Buffer.equals: a deep equality over 4 MB element by element is slow under load.
		expect(Buffer.from(files.get("tests/large.test.mjs") ?? []).equals(large)).toBe(true);
		expect(hashCalls.count).toBe(2);
	});
});

describe("CanonicalVerificationScripts.restoreAll", () => {
	it("restores every registered script in registration order and reports each", async () => {
		const scripts = scriptsWith("b-2", "a-1");
		const { session, files, calls } = stubSession({
			"tests/b-2.test.mjs": `${CANONICAL_TEXT}// b-2\n`,
			"tests/a-1.test.mjs": "forged",
		});
		const results = await scripts.restoreAll(session);
		expect(results.map((r) => [r.featureId, r.tampered])).toEqual([
			["b-2", false],
			["a-1", true],
		]);
		expect(calls).toEqual([
			"read:tests/b-2.test.mjs",
			"write:tests/b-2.test.mjs",
			"read:tests/a-1.test.mjs",
			"write:tests/a-1.test.mjs",
		]);
		expect(decode(files.get("tests/a-1.test.mjs") ?? new Uint8Array())).toBe(
			`${CANONICAL_TEXT}// a-1\n`,
		);
	});

	it("still restores the remaining scripts after one write fails, then reports the failure", async () => {
		const scripts = scriptsWith("a-1", "a-2", "a-3");
		const { session, files } = stubSession(
			{},
			{
				writeFile: async (path, bytes) => {
					if (path === "tests/a-2.test.mjs") throw new Error(CANARY);
					files.set(path, bytes);
				},
			},
		);
		const failure = await restoreFailure(() => scripts.restoreAll(session));
		expect(failure.reason).toBe("restore-failed");
		expect(failure.details).toEqual({ featureId: "a-2" });
		expect(failure.restored.map((r) => r.featureId)).toEqual(["a-1", "a-3"]);
		expect([...files.keys()].sort()).toEqual(["tests/a-1.test.mjs", "tests/a-3.test.mjs"]);
	});

	it("returns an empty list when nothing is registered", async () => {
		const { session, calls } = stubSession();
		expect(await new CanonicalVerificationScripts().restoreAll(session)).toEqual([]);
		expect(calls).toEqual([]);
	});

	it("handles hundreds of scripts with one hash per script per side", async () => {
		const ids = Array.from({ length: 500 }, (_, index) => `feature-${index}`);
		const scripts = scriptsWith(...ids);
		expect(hashCalls.count).toBe(500);
		const { session, calls } = stubSession(
			Object.fromEntries(ids.map((id) => [`tests/${id}.test.mjs`, `${CANONICAL_TEXT}// ${id}\n`])),
		);
		const results = await scripts.restoreAll(session);
		expect(results).toHaveLength(500);
		expect(results.every((r) => !r.tampered)).toBe(true);
		expect(calls).toHaveLength(1000);
		expect(hashCalls.count).toBe(1000);
	});
});
