import { existsSync } from "node:fs";
import { type FileHandle, lstat, open, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PlatformError } from "../errors";

/** Why an export was refused. Closed vocabulary; the message and details carry nothing else. */
export type ExportRefusal =
	| "relative"
	| "invalid-directory"
	| "not-found"
	| "not-directory"
	| "symlink"
	| "inside-repository"
	| "invalid-name"
	| "exists"
	| "write-failed";

export type WriteExportParams = {
	readonly exportDir: string;
	readonly fileName: string;
	readonly bytes: Uint8Array;
};

export type WriteExportOptions = {
	/** Extra directories to treat as repositories, on top of the ones found from this module and the working directory. Can only widen the refusal. */
	readonly additionalRepositoryRoots?: readonly string[];
};

const MAX_FILE_NAME_CHARACTERS = 255;

function refuse(reason: ExportRefusal): PlatformError {
	// Only the reason: the bytes being written and the learner's file contents never enter an error.
	return new PlatformError("invalid-request", `Export refused: ${reason}.`, { reason });
}

function errorCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	const code = (error as { code?: unknown }).code;
	return typeof code === "string" ? code : undefined;
}

function isInside(root: string, candidate: string): boolean {
	if (candidate === root) return true;
	// Whole path segments: `/work/repo-other` shares the prefix `/work/repo` but is not inside it.
	const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
	return candidate.startsWith(prefix);
}

/**
 * The closest directory at or above `startDir` that holds a `.git` entry. A linked git worktree
 * has a `.git` file instead of a directory, so any entry counts.
 */
export function findRepositoryRoot(startDir: string): string | undefined {
	let current = resolve(startDir);
	for (;;) {
		if (existsSync(join(current, ".git"))) return current;
		const parent = dirname(current);
		if (parent === current) return undefined;
		current = parent;
	}
}

function validateFileName(fileName: unknown): asserts fileName is string {
	if (
		typeof fileName !== "string" ||
		fileName.length === 0 ||
		fileName.length > MAX_FILE_NAME_CHARACTERS ||
		fileName.includes("/") ||
		fileName.includes("\\") ||
		fileName.includes("\0") ||
		fileName.includes("..") ||
		fileName === "."
	) {
		throw refuse("invalid-name");
	}
}

/**
 * Walks the path one segment at a time with `lstat`, so a symbolic link anywhere on it (not only
 * as the last segment) is refused. `realpath` alone would hide a link whose target happens to
 * match. Dot segments are refused because they would be resolved lexically and skip a link.
 */
async function assertPlainDirectory(exportDir: unknown): Promise<string> {
	if (typeof exportDir !== "string" || exportDir.length === 0) throw refuse("relative");
	if (exportDir.includes("\0")) throw refuse("invalid-directory");
	if (!isAbsolute(exportDir)) throw refuse("relative");

	// Raw segments, before any normalisation: `join` and `resolve` would fold dot segments away.
	const rawSegments = exportDir.split(sep);
	if (rawSegments.some((segment) => segment === "." || segment === "..")) {
		throw refuse("invalid-directory");
	}
	const { root } = parse(exportDir);
	const segments = rawSegments.filter((segment) => segment.length > 0);

	let current = root;
	for (const [index, segment] of segments.entries()) {
		current = join(current, segment);
		let info: Awaited<ReturnType<typeof lstat>>;
		try {
			info = await lstat(current);
		} catch (error) {
			const code = errorCode(error);
			throw refuse(code === "ENOENT" || code === "ENOTDIR" ? "not-found" : "invalid-directory");
		}
		if (info.isSymbolicLink()) throw refuse("symlink");
		if (!info.isDirectory())
			throw refuse(index === segments.length - 1 ? "not-directory" : "not-found");
	}
	return current;
}

async function canonical(path: string): Promise<string> {
	try {
		return await realpath(path);
	} catch {
		return resolve(path);
	}
}

async function assertOutsideRepositories(
	directory: string,
	extraRoots: readonly string[],
): Promise<string> {
	const thisModuleDir = dirname(fileURLToPath(import.meta.url));
	const candidates = [
		findRepositoryRoot(thisModuleDir),
		findRepositoryRoot(process.cwd()),
		...extraRoots,
	];
	const realDirectory = await canonical(directory);
	for (const candidate of candidates) {
		if (candidate === undefined) continue;
		if (isInside(await canonical(candidate), realDirectory)) throw refuse("inside-repository");
	}
	return realDirectory;
}

/**
 * Whether the file just created is the one at the checked place: its path resolves to itself, with
 * no link on the way, and names the same file as the open handle.
 */
async function isAtCheckedPlace(
	handle: FileHandle,
	target: string,
	expected: string,
): Promise<boolean> {
	try {
		const [opened, atPath, real] = await Promise.all([
			handle.stat({ bigint: true }),
			lstat(target, { bigint: true }),
			realpath(target),
		]);
		return real === expected && opened.dev === atPath.dev && opened.ino === atPath.ino;
	} catch {
		return false;
	}
}

/**
 * Writes `bytes` as one new file directly under `exportDir`. This is the only place the harness
 * writes to the host, so everything is refused rather than repaired: a relative or missing
 * directory, a file instead of a directory, any symbolic link on the path, a directory inside a
 * git repository (the platform's own, found from this module and the working directory), a file
 * name that is not one plain segment, and an existing entry of that name (links included, so a
 * link can neither be overwritten nor followed). The directory is never created.
 *
 * Node cannot open a file relative to a checked directory, so the place is checked again after the
 * exclusive create and before any byte is written. A directory swapped for a link in between makes
 * the export fail; at worst an empty file is left at the link's target.
 */
export async function writeExport(
	params: WriteExportParams,
	options: WriteExportOptions = {},
): Promise<string> {
	const { exportDir, fileName, bytes } = params;
	validateFileName(fileName);
	const directory = await assertPlainDirectory(exportDir);
	const realDirectory = await assertOutsideRepositories(
		directory,
		options.additionalRepositoryRoots ?? [],
	);

	const target = join(directory, fileName);
	let handle: FileHandle;
	try {
		// "wx" is O_CREAT | O_EXCL: it fails on any existing entry, a dangling link included.
		handle = await open(target, "wx", 0o600);
	} catch (error) {
		throw refuse(errorCode(error) === "EEXIST" ? "exists" : "write-failed");
	}
	if (!(await isAtCheckedPlace(handle, target, join(realDirectory, fileName)))) {
		// The path no longer leads to the checked directory, so nothing is removed through it either.
		await handle.close().catch(() => undefined);
		throw refuse("symlink");
	}
	try {
		await handle.writeFile(bytes);
	} catch {
		await handle.close().catch(() => undefined);
		// The file was created by this call (exclusive create), so removing the partial write is safe.
		await unlink(target).catch(() => undefined);
		throw refuse("write-failed");
	}
	try {
		await handle.close();
	} catch {
		await unlink(target).catch(() => undefined);
		throw refuse("write-failed");
	}
	return target;
}
