import {
	closeSync,
	constants,
	fchmodSync,
	fstatSync,
	mkdirSync,
	openSync,
	writeSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { PlatformError } from "../errors";
import { redactCredentialShapes } from "../helpdesk/credentials";

export const AUDIT_DECISIONS = [
	"approved",
	"denied",
	"auto-denied",
	"rejected",
	"expired",
] as const;

export type AuditDecision = (typeof AUDIT_DECISIONS)[number];

/** One approval decision. `rejected` is a response that did not match its request. */
export interface ApprovalAuditEntry {
	/** `Date#toISOString()` text. */
	readonly at: string;
	readonly runId: string;
	readonly approvalId: string;
	readonly toolName: string;
	/** The tool arguments. Anything JSON cannot hold faithfully makes `append` throw. */
	readonly input: unknown;
	readonly decision: AuditDecision;
	readonly reason?: string;
}

export interface AuditLog {
	/**
	 * Records one entry, synchronously. Credential shapes are replaced before anything is written;
	 * an entry that cannot be recorded, or a write that fails, throws to the caller.
	 */
	append(entry: ApprovalAuditEntry): void;
}

export interface MemoryAuditLog extends AuditLog {
	/** Copies of the recorded entries; changing them changes nothing in the log. */
	entries(): readonly ApprovalAuditEntry[];
}

// Bounds that keep a hostile input from exhausting the stack or the process: deep nesting is
// refused instead of overflowing the stack, and so is a structure with too many nodes to walk.
const MAX_DEPTH = 100;
const MAX_NODES = 100_000;

function refuse(what: string): never {
	throw new PlatformError("invalid-request", `The audit entry cannot be recorded: ${what}.`);
}

interface Walk {
	nodes: number;
	readonly ancestors: Set<object>;
}

/** Marks an undefined object member, which JSON leaves out. */
const OMIT = Symbol("omit");

function isPlainObject(value: object): boolean {
	const prototype = Object.getPrototypeOf(value) as object | null;
	// A prototype that is itself a root (Object.prototype of any realm) marks a plain object; a Map,
	// a Date or a class instance has one more link in its chain.
	return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** A number under a secret-looking name ("token": 123456789012) is judged as its digits would be. */
function redactNumber(value: number, label: string): number | string {
	const digits = String(value);
	const redacted = redactCredentialShapes(digits, label);
	return redacted === digits ? value : redacted;
}

/**
 * Turns an input into the JSON value that is recorded: a new structure (the caller's object is
 * never touched) with every string redacted. `label` is the name of the property that holds the
 * value, which the credential detector reads like the label in "password: value"; it passes
 * through arrays but not into nested objects. Values that JSON would change or lose (NaN, bigint,
 * Map, a hole in an array, ...) are refused rather than recorded as something else.
 */
function recordable(value: unknown, label: string | undefined, walk: Walk, depth: number): unknown {
	walk.nodes += 1;
	if (walk.nodes > MAX_NODES) refuse("the input is too large");
	switch (typeof value) {
		case "string":
			return redactCredentialShapes(value, label);
		case "boolean":
			return value;
		case "number":
			if (!Number.isFinite(value)) refuse("a number that is not finite");
			return label === undefined ? value : redactNumber(value, label);
		case "undefined":
			return OMIT;
		case "bigint":
		case "function":
		case "symbol":
			return refuse(`a value of type ${typeof value}`);
		default:
			break;
	}
	if (value === null) return null;

	const object = value as object;
	if (depth >= MAX_DEPTH) refuse("the input is nested too deeply");
	if (walk.ancestors.has(object)) refuse("the input refers to itself");
	walk.ancestors.add(object);
	try {
		if (object instanceof Date && Number.isNaN(object.getTime())) refuse("an invalid date");
		const toJSON = (object as { toJSON?: unknown }).toJSON;
		if (typeof toJSON === "function") {
			return recordable(toJSON.call(object, ""), label, walk, depth + 1);
		}
		if (Array.isArray(object)) {
			if (object.length > MAX_NODES) refuse("the input is too large");
			const items: unknown[] = [];
			for (let index = 0; index < object.length; index += 1) {
				const item = recordable(object[index], label, walk, depth + 1);
				if (item === OMIT) refuse("an array element that is undefined");
				items.push(item);
			}
			return items;
		}
		if (!isPlainObject(object)) refuse("an object that is not plain data");

		const result: Record<string, unknown> = {};
		for (const key of Object.keys(object)) {
			const member = recordable((object as Record<string, unknown>)[key], key, walk, depth + 1);
			if (member === OMIT) continue;
			// Two keys can redact to the same text; a suffix keeps both members instead of one
			// silently replacing the other.
			const safeKey = redactCredentialShapes(key);
			let name = safeKey;
			for (let copy = 2; Object.hasOwn(result, name); copy += 1) name = `${safeKey}#${copy}`;
			// defineProperty, not assignment: a "__proto__" key must stay data and not set a prototype.
			Object.defineProperty(result, name, {
				value: member,
				enumerable: true,
				writable: true,
				configurable: true,
			});
		}
		return result;
	} finally {
		walk.ancestors.delete(object);
	}
}

function text(value: unknown, field: string): string {
	if (typeof value !== "string") refuse(`${field} is not a string`);
	return redactCredentialShapes(value);
}

function isoTime(value: unknown): string {
	if (typeof value !== "string") refuse("the time is not a string");
	const parsed = new Date(value);
	if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
		refuse("the time is not an ISO 8601 text");
	}
	return value;
}

/**
 * Builds the one JSON line that holds an entry (without its newline). Only the known fields are
 * kept, so an extra property of the caller's object cannot reach the log. U+2028, U+2029 and U+0085
 * are written as escapes: JSON allows them raw inside a string, but readers that split on them
 * would cut the line in two (every other line break is already escaped by `JSON.stringify`).
 */
function serialize(entry: ApprovalAuditEntry): string {
	if (typeof entry !== "object" || entry === null) refuse("the entry is not an object");
	if (!AUDIT_DECISIONS.includes(entry.decision)) refuse("the decision is not known");
	const input = recordable(entry.input, undefined, { nodes: 0, ancestors: new Set() }, 0);
	if (input === OMIT) refuse("the input is undefined");
	const record = {
		at: isoTime(entry.at),
		runId: text(entry.runId, "the run ID"),
		approvalId: text(entry.approvalId, "the approval ID"),
		toolName: text(entry.toolName, "the tool name"),
		input,
		decision: entry.decision,
		...(entry.reason === undefined ? {} : { reason: text(entry.reason, "the reason") }),
	};
	return JSON.stringify(record).replace(
		/[\u0085\u2028\u2029]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

/** Records entries in memory, as the same JSON the file log writes, so a stored entry is a snapshot. */
export function createMemoryAuditLog(): MemoryAuditLog {
	const lines: string[] = [];
	return {
		append(entry) {
			lines.push(serialize(entry));
		},
		entries() {
			return lines.map((line) => JSON.parse(line) as ApprovalAuditEntry);
		},
	};
}

const OPEN_FLAGS =
	constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW;

function writeAll(fd: number, bytes: Buffer): void {
	let offset = 0;
	while (offset < bytes.length) {
		const written = writeSync(fd, bytes, offset);
		// A write that makes no progress would loop forever; report it as the failure it is.
		if (written <= 0) throw new Error("The audit log could not be written.");
		offset += written;
	}
}

/**
 * Appends one JSON object per line to a file that only its owner can read or write.
 *
 * - The file is created with mode 0600 whatever the umask, and an existing file with wider
 *   permissions is narrowed to 0600 (the log holds tool arguments).
 * - A missing parent directory is created with mode 0700; an existing one is left as it is.
 * - A symbolic link at the path is refused (`O_NOFOLLOW`), as is anything that is not a regular
 *   file, so the log cannot be steered into another file. Links in the directories above are not
 *   checked.
 * - Each append opens the file, writes the whole line in one `O_APPEND` write and closes it, so two
 *   logs on one path (or two processes) never overwrite or interleave their lines, and a file that
 *   was removed or rotated is created again.
 * - Nothing is touched before the entry has been checked and redacted, and any failure throws.
 */
export function createJsonlAuditLog(path: string): AuditLog {
	if (typeof path !== "string" || path.length === 0) {
		throw new PlatformError("invalid-request", "The audit log needs a file path.");
	}
	const file = resolve(path);
	return {
		append(entry) {
			const bytes = Buffer.from(`${serialize(entry)}\n`, "utf8");
			mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
			const fd = openSync(file, OPEN_FLAGS, 0o600);
			try {
				const stats = fstatSync(fd);
				if (!stats.isFile()) throw new Error("The audit log path is not a regular file.");
				if ((stats.mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
				writeAll(fd, bytes);
			} finally {
				closeSync(fd);
			}
		},
	};
}
