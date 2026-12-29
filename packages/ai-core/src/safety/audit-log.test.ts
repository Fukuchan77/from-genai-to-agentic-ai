import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformError } from "../errors";
import { REDACTION_MARKER } from "../helpdesk/credentials";
import {
	type ApprovalAuditEntry,
	AUDIT_DECISIONS,
	type AuditLog,
	createJsonlAuditLog,
	createMemoryAuditLog,
} from "./audit-log";

// The real file system, with hooks on the calls whose failure a test cannot cause otherwise (a
// full disk, a short write) and a count of descriptors opened and closed.
const fsHooks = vi.hoisted(() => ({
	write: undefined as
		| undefined
		| ((real: (...args: never[]) => number, ...args: unknown[]) => number),
	opened: 0,
	closed: 0,
}));
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		writeSync: (...args: Parameters<typeof actual.writeSync>) =>
			fsHooks.write ? fsHooks.write(actual.writeSync as never, ...args) : actual.writeSync(...args),
		openSync: (...args: Parameters<typeof actual.openSync>) => {
			const fd = actual.openSync(...args);
			fsHooks.opened += 1;
			return fd;
		},
		closeSync: (...args: Parameters<typeof actual.closeSync>) => {
			fsHooks.closed += 1;
			return actual.closeSync(...args);
		},
	};
});

// Obviously fake placeholders, assembled so that no secret scanner matches this file.
const FAKE = {
	password: "Fake-Pw-0001",
	apiKey: ["sk", "fake", "0000000000000000"].join("-"),
	token: ["ghp", "FAKE0000000000000000000000000000000000"].join("_"),
	token2: ["ghp", "FAKE1111111111111111111111111111111111"].join("_"),
};

const AT = "2026-12-16T09:30:00.000Z";

// Every character that a line reader (JavaScript, Python's splitlines, a terminal) may end a line at.
const LINE_BREAKS = [
	"\n",
	"\r",
	"\u2028",
	"\u2029",
	"\u0085",
	"\u000b",
	"\u000c",
	"\u001c",
	"\u001d",
	"\u001e",
];

function entry(overrides: Partial<ApprovalAuditEntry> = {}): ApprovalAuditEntry {
	return {
		at: AT,
		runId: "run-1",
		approvalId: "appr-1",
		toolName: "sendHelpdeskReply",
		input: { ticketId: "T-1", body: "hello" },
		decision: "approved",
		...overrides,
	};
}

// An array with two empty slots, which `[1, , 3]` cannot say without a lint error.
const holey: number[] = [];
holey[2] = 3;

function recorded(input: unknown, overrides: Partial<ApprovalAuditEntry> = {}): unknown {
	const log = createMemoryAuditLog();
	log.append(entry({ ...overrides, input }));
	return log.entries()[0]?.input;
}

let directory: string;
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "audit-log-"));
	fsHooks.write = undefined;
	fsHooks.opened = 0;
	fsHooks.closed = 0;
});
afterEach(() => {
	for (const entryName of ["locked"]) {
		// A test may leave a directory unreadable; restore it so the cleanup can remove it.
		try {
			chmodSync(join(directory, entryName), 0o700);
		} catch {}
	}
	rmSync(directory, { recursive: true, force: true });
});

function lines(path: string): string[] {
	const text = readFileSync(path, "utf8");
	expect(text.endsWith("\n")).toBe(true);
	return text.slice(0, -1).split("\n");
}

function mode(path: string): number {
	return statSync(path).mode & 0o777;
}

describe("memory audit log", () => {
	it("records every field of an entry", () => {
		const log = createMemoryAuditLog();
		log.append(entry({ decision: "denied", reason: "taint" }));
		expect(log.entries()).toEqual([
			{
				at: AT,
				runId: "run-1",
				approvalId: "appr-1",
				toolName: "sendHelpdeskReply",
				input: { ticketId: "T-1", body: "hello" },
				decision: "denied",
				reason: "taint",
			},
		]);
	});

	it.each(AUDIT_DECISIONS)("records the decision %s", (decision) => {
		const log = createMemoryAuditLog();
		log.append(entry({ decision }));
		expect(log.entries()[0]?.decision).toBe(decision);
	});

	it("knows exactly the five decisions", () => {
		expect([...AUDIT_DECISIONS]).toEqual([
			"approved",
			"denied",
			"auto-denied",
			"rejected",
			"expired",
		]);
	});

	it("leaves out a reason that was not given", () => {
		const log = createMemoryAuditLog();
		log.append(entry());
		expect(Object.hasOwn(log.entries()[0] ?? {}, "reason")).toBe(false);
	});

	it("appends synchronously and returns nothing", () => {
		const log = createMemoryAuditLog();
		const result: unknown = log.append(entry());
		expect(result).toBeUndefined();
		expect(log.entries()).toHaveLength(1);
	});

	it("keeps entries in append order", () => {
		const log = createMemoryAuditLog();
		log.append(entry({ approvalId: "a" }));
		log.append(entry({ approvalId: "b" }));
		expect(log.entries().map((item) => item.approvalId)).toEqual(["a", "b"]);
	});

	it("does not share entries between two logs", () => {
		const first = createMemoryAuditLog();
		const second = createMemoryAuditLog();
		first.append(entry());
		expect(second.entries()).toEqual([]);
	});

	it("records only the known fields", () => {
		const log = createMemoryAuditLog();
		log.append({ ...entry(), extra: FAKE.password } as ApprovalAuditEntry);
		expect(Object.keys(log.entries()[0] ?? {}).sort()).toEqual(
			["approvalId", "at", "decision", "input", "runId", "toolName"].sort(),
		);
	});

	describe("snapshots", () => {
		it("is not changed by a later change to the appended input", () => {
			const input = { list: [{ n: 1 }], text: "a" };
			const log = createMemoryAuditLog();
			log.append(entry({ input }));
			input.list[0] = { n: 2 };
			input.list.push({ n: 3 });
			input.text = "changed";
			expect(log.entries()[0]?.input).toEqual({ list: [{ n: 1 }], text: "a" });
		});

		it("is not changed by a change to what entries() returned", () => {
			const log = createMemoryAuditLog();
			log.append(entry({ input: { list: [1] } }));
			const first = log.entries() as ApprovalAuditEntry[];
			first.push(entry());
			const head = first[0] as { input: { list: number[] }; decision: string };
			head.input.list.push(2);
			head.decision = "denied";
			expect(log.entries()).toHaveLength(1);
			expect(log.entries()[0]?.input).toEqual({ list: [1] });
			expect(log.entries()[0]?.decision).toBe("approved");
		});

		it("returns separate copies on every call", () => {
			const log = createMemoryAuditLog();
			log.append(entry());
			expect(log.entries()).not.toBe(log.entries());
			expect(log.entries()[0]).not.toBe(log.entries()[0]);
		});
	});

	describe("redaction", () => {
		it("replaces only the credential value in a string and keeps the rest", () => {
			expect(recorded({ body: `パスワードは ${FAKE.password} です` })).toEqual({
				body: `パスワードは ${REDACTION_MARKER} です`,
			});
		});

		it("redacts credentials at any depth of nested objects and arrays", () => {
			const input = {
				a: { b: { c: [`k=${FAKE.apiKey}`, { d: `Bearer ${FAKE.token}` }] } },
				list: [[`x ${FAKE.token}`]],
			};
			const result = JSON.stringify(recorded(input));
			expect(result).not.toContain(FAKE.apiKey);
			expect(result).not.toContain(FAKE.token);
			expect(result).toContain("Bearer");
		});

		it("redacts a credential in a root string input", () => {
			expect(recorded(`token ${FAKE.token}`)).toBe(`token ${REDACTION_MARKER}`);
		});

		it("redacts a credential inside an object key and keeps the value", () => {
			expect(recorded({ [FAKE.apiKey]: 1, other: 2 })).toEqual({
				[REDACTION_MARKER]: 1,
				other: 2,
			});
		});

		it("keeps both members when two keys redact to the same text", () => {
			const result = recorded({ [FAKE.token]: "first", [FAKE.token2]: "second" }) as Record<
				string,
				string
			>;
			expect(Object.values(result).sort()).toEqual(["first", "second"]);
			expect(Object.keys(result).join("")).not.toContain("ghp_");
		});

		it("keeps a real member whose key equals the marker next to a redacted key", () => {
			const result = recorded({ [REDACTION_MARKER]: "real", [FAKE.token]: "secret-key" }) as Record<
				string,
				string
			>;
			expect(Object.values(result).sort()).toEqual(["real", "secret-key"]);
		});

		it("judges a value by the name of the property that holds it", () => {
			const result = recorded({
				password: FAKE.password,
				api_key: "fake0000value0000",
				"x-access-token": "fake0000value0000",
				note: FAKE.password,
				name: "required",
				password_hint: "required",
			});
			expect(result).toEqual({
				password: REDACTION_MARKER,
				api_key: REDACTION_MARKER,
				"x-access-token": REDACTION_MARKER,
				// the value alone has no label and no known prefix
				note: FAKE.password,
				name: "required",
				password_hint: "required",
			});
		});

		it("keeps the label of a property out of the replacement", () => {
			expect(recorded({ password: `${FAKE.password} and more` })).toEqual({
				password: `${REDACTION_MARKER} and more`,
			});
		});

		it("applies the property name to every string of an array under it", () => {
			expect(recorded({ password: [FAKE.password, "required", ["Other-Pw-0002"]] })).toEqual({
				password: [REDACTION_MARKER, "required", [REDACTION_MARKER]],
			});
		});

		it("does not apply a property name to the members of an object under it", () => {
			expect(recorded({ password: { note: FAKE.password } })).toEqual({
				password: { note: FAKE.password },
			});
		});

		it("redacts a number under a secret-looking name, as its digits would be", () => {
			expect(
				recorded({ password: 1234567, token: 123456789012, count: 1234567, ok: true }),
			).toEqual({
				password: REDACTION_MARKER,
				token: REDACTION_MARKER,
				count: 1234567,
				ok: true,
			});
		});

		it("redacts the reason, the tool name and the identifiers", () => {
			const log = createMemoryAuditLog();
			log.append(
				entry({
					reason: `field contained password: ${FAKE.password}`,
					toolName: `tool ${FAKE.apiKey}`,
					runId: `run ${FAKE.token}`,
					approvalId: `appr ${FAKE.token2}`,
				}),
			);
			const serialized = JSON.stringify(log.entries());
			for (const value of Object.values(FAKE)) expect(serialized).not.toContain(value);
			expect(log.entries()[0]?.reason).toBe(`field contained password: ${REDACTION_MARKER}`);
		});

		it("does not change the object the caller passed in", () => {
			const input = Object.freeze({
				list: Object.freeze([Object.freeze({ password: FAKE.password })]),
				[FAKE.apiKey]: `Bearer ${FAKE.token}`,
			});
			const before = structuredClone(input);
			const log = createMemoryAuditLog();
			log.append(entry({ input }));
			expect(input).toEqual(before);
		});
	});

	describe("input that JSON cannot hold", () => {
		function mustThrow(input: unknown, error: unknown = PlatformError): void {
			const log = createMemoryAuditLog();
			expect(() => log.append(entry({ input }))).toThrow(error as never);
			expect(log.entries()).toEqual([]);
		}

		it("refuses a circular input", () => {
			const input: Record<string, unknown> = { a: 1 };
			input.self = { back: input };
			mustThrow(input);
			const list: unknown[] = [];
			list.push(list);
			mustThrow(list);
		});

		it("accepts the same object twice when it is not a cycle", () => {
			const shared = { n: 1 };
			expect(recorded({ a: shared, b: shared, c: [shared, shared] })).toEqual({
				a: { n: 1 },
				b: { n: 1 },
				c: [{ n: 1 }, { n: 1 }],
			});
		});

		it.each([
			["undefined", undefined],
			["a bigint", 10n],
			["a function", () => 1],
			["a symbol", Symbol("x")],
			["NaN", Number.NaN],
			["Infinity", Number.POSITIVE_INFINITY],
			["a Map", new Map([["a", 1]])],
			["a Set", new Set([1])],
			["a RegExp", /x/],
			["an Error", new Error("x")],
			["a typed array", new Uint8Array(2)],
			[
				"a class instance",
				new (class Box {
					value = 1;
				})(),
			],
			["a boxed string", Object.assign(Object.create(String.prototype), {})],
			["an invalid Date", new Date(Number.NaN)],
			["a Promise", Promise.resolve(1)],
		])("refuses %s at the top level", (_name, input) => {
			mustThrow(input);
		});

		it.each([
			["a bigint", { a: 10n }],
			["a function", { a: () => 1 }],
			["a symbol", { a: Symbol("x") }],
			["NaN", { a: [Number.NaN] }],
			["a Map", { a: { b: new Map() } }],
			["an undefined array element", { a: [1, undefined] }],
			["a hole in an array", { a: holey }],
			["a negative infinity", { a: Number.NEGATIVE_INFINITY }],
		])("refuses %s inside the input", (_name, input) => {
			mustThrow(input);
		});

		it("passes on the error of a toJSON or a getter that throws", () => {
			mustThrow(
				{
					toJSON() {
						throw new Error("boom");
					},
				},
				"boom",
			);
			mustThrow(
				{
					get a(): string {
						throw new Error("boom");
					},
				},
				"boom",
			);
		});

		it("refuses a toJSON that leads back to itself", () => {
			const loop: { toJSON(): unknown } = {
				toJSON() {
					return { again: loop };
				},
			};
			mustThrow(loop);
		});

		it("refuses nesting that is too deep, however it is built, without overflowing the stack", () => {
			let deep: unknown = "x";
			for (let i = 0; i < 100_000; i += 1) deep = [deep];
			mustThrow(deep);
			let objects: unknown = "x";
			for (let i = 0; i < 100_000; i += 1) objects = { a: objects };
			mustThrow(objects);
		});

		it("accepts nesting up to a reasonable depth", () => {
			let deep: unknown = "leaf";
			for (let i = 0; i < 40; i += 1) deep = { a: [deep] };
			expect(JSON.stringify(recorded(deep))).toContain("leaf");
		});

		it("refuses an array too large to walk", () => {
			mustThrow(new Array(2 ** 31));
			mustThrow({ list: new Array(1_000_000) });
		});

		it("does not record an entry that is refused", () => {
			const log = createMemoryAuditLog();
			log.append(entry({ approvalId: "ok-1" }));
			expect(() => log.append(entry({ input: 1n }))).toThrow();
			log.append(entry({ approvalId: "ok-2" }));
			expect(log.entries().map((item) => item.approvalId)).toEqual(["ok-1", "ok-2"]);
		});

		it("records a Date as its ISO text, like JSON does", () => {
			expect(recorded({ when: new Date("2026-12-16T00:00:00.000Z") })).toEqual({
				when: "2026-12-16T00:00:00.000Z",
			});
		});

		it("records what toJSON returns, redacted like any other value", () => {
			expect(recorded({ toJSON: () => ({ body: `token: ${FAKE.token}` }) })).toEqual({
				body: `token: ${REDACTION_MARKER}`,
			});
		});

		it("omits an undefined member, like JSON does, and keeps null and false", () => {
			expect(recorded({ a: undefined, b: null, c: false, d: 0, e: "" })).toEqual({
				b: null,
				c: false,
				d: 0,
				e: "",
			});
		});

		it("keeps a __proto__ key as plain data and does not change any prototype", () => {
			const input = JSON.parse('{"__proto__": {"polluted": "yes"}, "constructor": {"a": 1}}');
			const result = recorded(input) as Record<string, unknown>;
			expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
			expect(Object.hasOwn(result, "__proto__")).toBe(true);
			expect(Object.getOwnPropertyDescriptor(result, "__proto__")?.value).toEqual({
				polluted: "yes",
			});
			expect(({} as Record<string, unknown>).polluted).toBeUndefined();
			expect(Object.hasOwn(result, "constructor")).toBe(true);
		});

		it("accepts an object with no prototype", () => {
			const input = Object.create(null) as Record<string, unknown>;
			input.a = FAKE.password;
			input.password = FAKE.password;
			expect(recorded(input)).toEqual({ a: FAKE.password, password: REDACTION_MARKER });
		});
	});

	it("names no value and no key of the input when it refuses one", () => {
		const log = createMemoryAuditLog();
		let message = "";
		try {
			log.append(
				entry({ input: { [FAKE.apiKey]: FAKE.password, password: FAKE.password, n: 1n } }),
			);
		} catch (error) {
			message = String(error instanceof Error ? error.message : error);
		}
		expect(message).toContain("bigint");
		expect(message).not.toContain(FAKE.apiKey);
		expect(message).not.toContain(FAKE.password);
	});

	it("refuses an entry that is not an object", () => {
		const log = createMemoryAuditLog();
		expect(() => log.append(null as unknown as ApprovalAuditEntry)).toThrow(PlatformError);
		expect(() => log.append("x" as unknown as ApprovalAuditEntry)).toThrow(PlatformError);
	});

	describe("entry fields", () => {
		it.each([
			["a decision that does not exist", { decision: "maybe" }],
			["a missing decision", { decision: undefined }],
			["a runId that is not a string", { runId: 1 }],
			["an approvalId that is not a string", { approvalId: undefined }],
			["a toolName that is not a string", { toolName: null }],
			["a reason that is not a string", { reason: 5 }],
			["a time that is not a string", { at: 1_765_000_000_000 }],
			["a time that is not ISO 8601", { at: "yesterday" }],
			["a time that is a date only", { at: "2026-12-16" }],
			["a time with an offset instead of Z", { at: "2026-12-16T09:30:00.000+09:00" }],
		])("refuses %s", (_name, fields) => {
			const log = createMemoryAuditLog();
			expect(() => log.append({ ...entry(), ...fields } as unknown as ApprovalAuditEntry)).toThrow(
				PlatformError,
			);
			expect(log.entries()).toEqual([]);
		});
	});
});

describe("JSON Lines audit log", () => {
	function open(name = "audit.jsonl"): { path: string; log: AuditLog } {
		const path = join(directory, name);
		return { path, log: createJsonlAuditLog(path) };
	}

	it("writes one JSON object per line with every field", () => {
		const { path, log } = open();
		log.append(entry({ reason: "taint", decision: "auto-denied" }));
		const [line] = lines(path);
		expect(JSON.parse(line ?? "")).toEqual({
			at: AT,
			runId: "run-1",
			approvalId: "appr-1",
			toolName: "sendHelpdeskReply",
			input: { ticketId: "T-1", body: "hello" },
			decision: "auto-denied",
			reason: "taint",
		});
	});

	it("writes the same record as the memory log", () => {
		const { path, log } = open();
		const memory = createMemoryAuditLog();
		const item = entry({
			input: { password: FAKE.password, list: [1, null, "é\u2028"], when: new Date(0) },
			reason: `token ${FAKE.token}`,
		});
		log.append(item);
		memory.append(item);
		expect(lines(path).map((line) => JSON.parse(line))).toEqual(memory.entries());
	});

	it("does not write the credential value", () => {
		const { path, log } = open();
		log.append(entry({ input: { password: FAKE.password, body: `x ${FAKE.apiKey}` } }));
		const text = readFileSync(path, "utf8");
		expect(text).not.toContain(FAKE.password);
		expect(text).not.toContain(FAKE.apiKey);
		expect(text).toContain(REDACTION_MARKER);
	});

	it("appends: a second entry follows the first and an existing file keeps its content", () => {
		const { path, log } = open();
		writeFileSync(path, '{"old":true}\n', { mode: 0o600 });
		log.append(entry({ approvalId: "a" }));
		log.append(entry({ approvalId: "b" }));
		const written = lines(path);
		expect(written).toHaveLength(3);
		expect(written[0]).toBe('{"old":true}');
		expect(written.slice(1).map((line) => JSON.parse(line).approvalId)).toEqual(["a", "b"]);
	});

	it("does not lose or mix entries of two logs on the same path", () => {
		const path = join(directory, "shared.jsonl");
		const first = createJsonlAuditLog(path);
		const second = createJsonlAuditLog(path);
		const big = "x".repeat(300_000);
		for (let i = 0; i < 20; i += 1) {
			first.append(entry({ approvalId: `first-${i}`, input: { big } }));
			second.append(entry({ approvalId: `second-${i}`, input: { big } }));
		}
		const parsed = lines(path).map((line) => JSON.parse(line) as ApprovalAuditEntry);
		expect(parsed.map((item) => item.approvalId)).toEqual(
			Array.from({ length: 20 }, (_, i) => [`first-${i}`, `second-${i}`]).flat(),
		);
		expect(parsed.every((item) => (item.input as { big: string }).big === big)).toBe(true);
	});

	describe("one entry is one line", () => {
		it("escapes every character that some reader treats as a line end", () => {
			const { path, log } = open();
			const breaks = "a\nb\rc\r\nd\u2028e\u2029f\u0085g\u000bh\u000ci\u001cj\u001dk\u001el";
			log.append(
				entry({
					input: { [`key${breaks}`]: breaks, list: [breaks] },
					reason: breaks,
					toolName: breaks,
					runId: breaks,
					approvalId: breaks,
				}),
			);
			log.append(entry({ approvalId: "second" }));
			const text = readFileSync(path, "utf8");
			// The only line break left in the file is the newline that ends each of the two entries.
			const found = [...text].filter((char) => LINE_BREAKS.includes(char));
			expect(found).toEqual(["\n", "\n"]);
			const split = text.split("\n");
			expect(split).toHaveLength(3);
			expect(split[2]).toBe("");
			const first = JSON.parse(split[0] ?? "") as ApprovalAuditEntry;
			expect(first.reason).toBe(breaks);
			expect(first.input).toEqual({ [`key${breaks}`]: breaks, list: [breaks] });
		});

		it("writes lone surrogates without breaking the line", () => {
			const { path, log } = open();
			log.append(entry({ input: { s: "a\ud800b" } }));
			expect(lines(path)).toHaveLength(1);
		});

		it("gives memory entries that equal the parsed line", () => {
			const memory = createMemoryAuditLog();
			memory.append(entry({ reason: "a\u2028b\nc" }));
			expect(memory.entries()[0]?.reason).toBe("a\u2028b\nc");
		});
	});

	describe("file permissions and location", () => {
		const original = process.umask();
		afterEach(() => {
			process.umask(original);
		});

		it.each([0o000, 0o022, 0o077, 0o277])(
			"creates the file with mode 0600 under umask %o",
			(mask) => {
				process.umask(mask);
				const { path, log } = open();
				log.append(entry());
				expect(mode(path)).toBe(0o600);
				// still writable by its owner after it was created
				log.append(entry());
				expect(lines(path)).toHaveLength(2);
			},
		);

		it("creates a missing parent directory, with a private mode", () => {
			process.umask(0o000);
			const path = join(directory, "var", "audit", "approvals.jsonl");
			createJsonlAuditLog(path).append(entry());
			expect(mode(join(directory, "var", "audit"))).toBe(0o700);
			expect(mode(join(directory, "var"))).toBe(0o700);
			expect(lines(path)).toHaveLength(1);
		});

		it("leaves an existing parent directory as it is", () => {
			const parent = join(directory, "shared");
			mkdirSync(parent, { mode: 0o755 });
			chmodSync(parent, 0o755);
			createJsonlAuditLog(join(parent, "a.jsonl")).append(entry());
			expect(mode(parent)).toBe(0o755);
		});

		it("creates nothing before the first append", () => {
			createJsonlAuditLog(join(directory, "later", "a.jsonl"));
			expect(existsSync(join(directory, "later"))).toBe(false);
		});

		it("narrows an existing file with wider permissions to 0600 and keeps its content", () => {
			const path = join(directory, "wide.jsonl");
			writeFileSync(path, '{"old":true}\n');
			chmodSync(path, 0o644);
			createJsonlAuditLog(path).append(entry());
			expect(mode(path)).toBe(0o600);
			expect(lines(path)).toHaveLength(2);
		});

		it("refuses a symbolic link and leaves its target alone", () => {
			const target = join(directory, "target.txt");
			writeFileSync(target, "keep\n", { mode: 0o644 });
			const link = join(directory, "link.jsonl");
			symlinkSync(target, link);
			expect(() => createJsonlAuditLog(link).append(entry())).toThrow();
			expect(readFileSync(target, "utf8")).toBe("keep\n");
			expect(mode(target)).toBe(0o644);
		});

		it("refuses a dangling symbolic link without creating its target", () => {
			const target = join(directory, "missing.txt");
			const link = join(directory, "dangling.jsonl");
			symlinkSync(target, link);
			expect(() => createJsonlAuditLog(link).append(entry())).toThrow();
			expect(existsSync(target)).toBe(false);
		});

		it("refuses a path that is not a regular file and does not change it", () => {
			const before = mode("/dev/null");
			expect(() => createJsonlAuditLog("/dev/null").append(entry())).toThrow();
			expect(mode("/dev/null")).toBe(before);
			mkdirSync(join(directory, "dir.jsonl"));
			expect(() => createJsonlAuditLog(join(directory, "dir.jsonl")).append(entry())).toThrow();
		});

		it("creates the file again, with mode 0600, when it was removed between two appends", () => {
			const { path, log } = open();
			log.append(entry());
			rmSync(path);
			log.append(entry());
			expect(lines(path)).toHaveLength(1);
			expect(mode(path)).toBe(0o600);
		});

		it("refuses an empty or non-string path when the log is created", () => {
			expect(() => createJsonlAuditLog("")).toThrow(PlatformError);
			expect(() => createJsonlAuditLog(undefined as unknown as string)).toThrow(PlatformError);
		});
	});

	describe("failures reach the caller", () => {
		it("throws when the parent path is a file", () => {
			const blocker = join(directory, "blocker");
			writeFileSync(blocker, "x");
			const log = createJsonlAuditLog(join(blocker, "a.jsonl"));
			expect(() => log.append(entry())).toThrow();
		});

		it.skipIf(process.getuid?.() === 0)("throws when the directory cannot be written", () => {
			const locked = join(directory, "locked");
			mkdirSync(locked);
			chmodSync(locked, 0o500);
			const log = createJsonlAuditLog(join(locked, "a.jsonl"));
			expect(() => log.append(entry())).toThrow();
			expect(existsSync(join(locked, "a.jsonl"))).toBe(false);
		});

		it("throws the error of a write that fails and writes no half line", () => {
			const { path, log } = open();
			fsHooks.write = () => {
				throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
			};
			expect(() => log.append(entry())).toThrow("no space left on device");
			fsHooks.write = undefined;
			expect(readFileSync(path, "utf8")).toBe("");
			log.append(entry());
			expect(lines(path)).toHaveLength(1);
		});

		it("closes the file also when the write fails", () => {
			const { log } = open();
			fsHooks.write = () => {
				throw new Error("boom");
			};
			expect(() => log.append(entry())).toThrow("boom");
			expect(fsHooks.opened).toBe(1);
			expect(fsHooks.closed).toBe(fsHooks.opened);
		});

		it("finishes a line that the file system accepted in pieces", () => {
			const { path, log } = open();
			fsHooks.write = (real, ...args) => {
				const [fd, bytes, offset] = args as [number, Buffer, number];
				return (real as unknown as (...a: unknown[]) => number)(
					fd,
					bytes.subarray(0, offset + 7),
					offset,
				);
			};
			log.append(entry({ input: { text: "x".repeat(100) } }));
			fsHooks.write = undefined;
			const [line] = lines(path);
			expect(JSON.parse(line ?? "").input).toEqual({ text: "x".repeat(100) });
		});

		it("throws instead of waiting for a write that makes no progress", () => {
			const { log } = open();
			fsHooks.write = () => 0;
			expect(() => log.append(entry())).toThrow("could not be written");
		});

		it("recovers on the next append once the cause is gone", () => {
			const path = join(directory, "later", "a.jsonl");
			const blocker = join(directory, "later");
			writeFileSync(blocker, "x");
			const log = createJsonlAuditLog(path);
			expect(() => log.append(entry())).toThrow();
			rmSync(blocker);
			log.append(entry());
			expect(lines(path)).toHaveLength(1);
		});

		it("writes nothing, and creates no file or directory, for an entry that cannot be recorded", () => {
			const path = join(directory, "new-dir", "a.jsonl");
			const log = createJsonlAuditLog(path);
			expect(() => log.append(entry({ input: 1n }))).toThrow(PlatformError);
			expect(() => log.append(entry({ decision: "maybe" as never }))).toThrow(PlatformError);
			expect(existsSync(join(directory, "new-dir"))).toBe(false);
			log.append(entry());
			expect(lines(path)).toHaveLength(1);
		});

		it("leaves earlier lines intact when a later entry is refused", () => {
			const { path, log } = open();
			log.append(entry({ approvalId: "a" }));
			expect(() => log.append(entry({ input: () => 1 }))).toThrow();
			log.append(entry({ approvalId: "b" }));
			expect(lines(path).map((line) => JSON.parse(line).approvalId)).toEqual(["a", "b"]);
		});
	});
});
