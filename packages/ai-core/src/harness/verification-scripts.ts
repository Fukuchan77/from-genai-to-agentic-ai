import { createHash } from "node:crypto";
import { PlatformError } from "../errors";
import type { WorkspaceSession } from "../ports/workspace-sandbox";

/** The feature id rule of the feature list, so every id maps to exactly one plain file name. */
const FEATURE_ID_PATTERN = /^[a-z0-9-]{1,40}$/;

/** The container workspace takes only absolute paths below this root. */
const WORKSPACE_ROOT = "/work";

/** Where the container keeps a feature's verification test; the feature list's `verify` field. */
export function verificationScriptPath(featureId: string): string {
	return `tests/${featureId}.test.mjs`;
}

export interface VerificationScriptInfo {
	readonly featureId: string;
	readonly path: string;
	/** Hex SHA-256 of the registered bytes. */
	readonly sha256: string;
}

export interface RestoreResult {
	readonly featureId: string;
	readonly path: string;
	/** True when the container's file was missing, unreadable or not byte-identical to the canonical one. */
	readonly tampered: boolean;
	readonly canonicalSha256: string;
	/** Undefined when the container's file could not be read (missing, or the read failed). */
	readonly containerSha256: string | undefined;
}

export type VerificationScriptErrorReason = "unknown-feature" | "restore-failed";

/**
 * A restore that did not put the canonical test in place. The message and details carry at most
 * the feature id: the container's error text (paths, content) is written by generated code and is
 * never quoted, and no cause is attached for the same reason.
 */
export class VerificationScriptError extends PlatformError {
	readonly reason: VerificationScriptErrorReason;
	/** The scripts that were restored before the failure was reported (`restoreAll` only). */
	readonly restored: readonly RestoreResult[];

	constructor(
		reason: VerificationScriptErrorReason,
		details: Readonly<Record<string, unknown>>,
		restored: readonly RestoreResult[] = [],
	) {
		super(
			reason === "unknown-feature" ? "invalid-request" : "provider-unavailable",
			reason === "unknown-feature"
				? "The feature has no registered verification test."
				: "The verification test could not be restored in the workspace.",
			details,
		);
		this.reason = reason;
		this.restored = Object.freeze([...restored]);
	}
}

interface Entry {
	readonly info: VerificationScriptInfo;
	readonly bytes: Uint8Array;
}

function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/**
 * The host's copy of each verification test the Initializer wrote. Generated code in the container
 * can rewrite `tests/<id>.test.mjs`, so the container's file is never trusted: the canonical bytes
 * are written back before every verification, and a file that differed is reported as tampering.
 */
export class CanonicalVerificationScripts {
	readonly #entries = new Map<string, Entry>();

	/**
	 * Records a copy of `bytes` and its SHA-256. The hash is computed here once, from that copy, and
	 * never again from anything the container returns.
	 */
	register(featureId: string, bytes: Uint8Array): void {
		if (!FEATURE_ID_PATTERN.test(featureId)) {
			throw new PlatformError("invalid-request", "The feature id does not match the id rule.");
		}
		if (this.#entries.has(featureId)) {
			throw new PlatformError(
				"invalid-request",
				"The feature already has a registered verification test.",
				{ featureId },
			);
		}
		if (bytes.length === 0) {
			throw new PlatformError("invalid-request", "The verification test is empty.", { featureId });
		}
		// slice copies only the view's bytes, so later changes to the caller's buffer change nothing.
		const copy = bytes.slice();
		const info = Object.freeze({
			featureId,
			path: verificationScriptPath(featureId),
			sha256: sha256Hex(copy),
		});
		this.#entries.set(featureId, { info, bytes: copy });
	}

	has(featureId: string): boolean {
		return this.#entries.has(featureId);
	}

	get(featureId: string): VerificationScriptInfo | undefined {
		return this.#entries.get(featureId)?.info;
	}

	/** Registered ids in registration order. */
	featureIds(): readonly string[] {
		return [...this.#entries.keys()];
	}

	/**
	 * Reads the container's file, then always writes the canonical bytes back (also when they were
	 * equal, and also when the read failed), and reports whether the file differed. The read comes
	 * first so the result describes what the Worker left, not what this call wrote.
	 */
	async restoreBeforeVerify(session: WorkspaceSession, featureId: string): Promise<RestoreResult> {
		const entry = this.#entries.get(featureId);
		if (entry === undefined) throw new VerificationScriptError("unknown-feature", {});
		return restore(session, entry);
	}

	/**
	 * Restores every registered test in registration order. A failed write does not stop the rest:
	 * every other test is still put back before the first failure is reported.
	 */
	async restoreAll(session: WorkspaceSession): Promise<readonly RestoreResult[]> {
		const restored: RestoreResult[] = [];
		let failedId: string | undefined;
		for (const entry of this.#entries.values()) {
			try {
				restored.push(await restore(session, entry));
			} catch {
				failedId ??= entry.info.featureId;
			}
		}
		if (failedId !== undefined) {
			throw new VerificationScriptError("restore-failed", { featureId: failedId }, restored);
		}
		return restored;
	}
}

async function restore(session: WorkspaceSession, entry: Entry): Promise<RestoreResult> {
	const { featureId, path, sha256 } = entry.info;
	const file = `${WORKSPACE_ROOT}/${path}`;
	let containerSha256: string | undefined;
	try {
		containerSha256 = sha256Hex(await session.readFile(file));
	} catch {
		// A missing or unreadable file is evidence of tampering, not a reason to skip the restore.
		containerSha256 = undefined;
	}
	try {
		// A copy, so a session that keeps the array cannot change the canonical bytes.
		await session.writeFile(file, entry.bytes.slice());
	} catch {
		throw new VerificationScriptError("restore-failed", { featureId });
	}
	// A plain compare is enough: neither hash is a secret (the canonical test is written into the
	// container on every restore, so the Worker can hash it itself), and timing reveals nothing new.
	return Object.freeze({
		featureId,
		path,
		tampered: containerSha256 !== sha256,
		canonicalSha256: sha256,
		containerSha256,
	});
}
