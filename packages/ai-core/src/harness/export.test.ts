import {
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformError } from "../errors";
import { findRepositoryRoot, writeExport } from "./export";

/** Runs between the checks and the create, where another process could change the path. */
let beforeOpen: (() => Promise<void>) | undefined;
vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs/promises")>();
	return {
		...actual,
		open: async (...args: Parameters<typeof actual.open>) => {
			await beforeOpen?.();
			return actual.open(...args);
		},
	};
});

const PAYLOAD = "payload-bytes-marker";
const bytes = new TextEncoder().encode(PAYLOAD);

let sandbox: string;
let exportDir: string;
let repo: string;

beforeAll(async () => {
	// realpath: macOS reports /var/folders as /private/var/folders, and a symlink anywhere on the
	// export path is refused, so the cases are built from the resolved temporary root.
	sandbox = await realpath(await mkdtemp(join(tmpdir(), "harness-export-")));
	repo = join(sandbox, "repo");
	await mkdir(join(repo, ".git"), { recursive: true });
	await mkdir(join(repo, "sub", "deep"), { recursive: true });
	await mkdir(join(sandbox, "repo-other"));
});

afterAll(async () => {
	await rm(sandbox, { recursive: true, force: true });
});

beforeEach(async () => {
	beforeOpen = undefined;
	exportDir = join(sandbox, `out-${Math.random().toString(36).slice(2)}`);
	await mkdir(exportDir);
});

async function refusal(promise: Promise<unknown>): Promise<PlatformError> {
	const error = await promise.then(
		() => undefined,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(PlatformError);
	return error as PlatformError;
}

async function expectRefused(
	params: { exportDir: string; fileName: string },
	reason: string,
	options?: { additionalRepositoryRoots?: readonly string[] },
): Promise<void> {
	const error = await refusal(writeExport({ ...params, bytes }, options));
	expect(error.code).toBe("invalid-request");
	expect(error.details.reason).toBe(reason);
	expect(`${error.message} ${JSON.stringify(error.details)}`).not.toContain(PAYLOAD);
}

describe("writeExport: successful write", () => {
	it("writes one file directly under the export directory and returns its path", async () => {
		const written = await writeExport({ exportDir, fileName: "harness-1.bundle", bytes });
		expect(written).toBe(join(exportDir, "harness-1.bundle"));
		expect(new Uint8Array(await readFile(written))).toEqual(bytes);
		expect(await readdir(exportDir)).toEqual(["harness-1.bundle"]);
	});

	it("accepts a trailing separator on the export directory", async () => {
		const written = await writeExport({ exportDir: `${exportDir}/`, fileName: "a.bundle", bytes });
		expect(dirname(written)).toBe(exportDir);
	});

	it("does not create the file with group or world permissions", async () => {
		const written = await writeExport({ exportDir, fileName: "a.bundle", bytes });
		expect((await stat(written)).mode & 0o077).toBe(0);
	});

	it("accepts a sibling of the repository whose name shares its prefix", async () => {
		const written = await writeExport(
			{ exportDir: join(sandbox, "repo-other"), fileName: "a.bundle", bytes },
			{ additionalRepositoryRoots: [repo] },
		);
		expect(written).toBe(join(sandbox, "repo-other", "a.bundle"));
	});
});

describe("writeExport: export directory", () => {
	it("refuses a relative path", async () => {
		await expectRefused({ exportDir: "relative/dir", fileName: "a.bundle" }, "relative");
		await expectRefused({ exportDir: "", fileName: "a.bundle" }, "relative");
	});

	it("refuses a path containing NUL", async () => {
		await expectRefused(
			{ exportDir: `${exportDir}\0x`, fileName: "a.bundle" },
			"invalid-directory",
		);
	});

	it("refuses a directory that does not exist and does not create it", async () => {
		const missing = join(exportDir, "missing", "deeper");
		await expectRefused({ exportDir: missing, fileName: "a.bundle" }, "not-found");
		expect(await readdir(exportDir)).toEqual([]);
	});

	it("refuses a regular file given as the export directory", async () => {
		const file = join(exportDir, "plain-file");
		await writeFile(file, "x");
		await expectRefused({ exportDir: file, fileName: "a.bundle" }, "not-directory");
	});

	it("refuses a path with dot segments, which hide where it really leads", async () => {
		await mkdir(join(exportDir, "a"));
		await expectRefused(
			{ exportDir: `${exportDir}/a/../a`, fileName: "a.bundle" },
			"invalid-directory",
		);
		await expectRefused(
			{ exportDir: `${exportDir}/./a`, fileName: "a.bundle" },
			"invalid-directory",
		);
	});

	it("refuses a symbolic link as the export directory", async () => {
		const real = join(exportDir, "real");
		await mkdir(real);
		const link = join(exportDir, "link");
		await symlink(real, link);
		await expectRefused({ exportDir: link, fileName: "a.bundle" }, "symlink");
		expect(await readdir(real)).toEqual([]);
	});

	it("refuses a symbolic link anywhere on the path, not only the last segment", async () => {
		const real = join(exportDir, "real");
		await mkdir(join(real, "nested"), { recursive: true });
		const link = join(exportDir, "link");
		await symlink(real, link);
		await expectRefused({ exportDir: join(link, "nested"), fileName: "a.bundle" }, "symlink");
		expect(await readdir(join(real, "nested"))).toEqual([]);
	});

	it("refuses a dangling symbolic link as the export directory", async () => {
		const link = join(exportDir, "dangling-dir");
		await symlink(join(exportDir, "nowhere"), link);
		await expectRefused({ exportDir: link, fileName: "a.bundle" }, "symlink");
		expect(await readdir(exportDir)).toEqual(["dangling-dir"]);
	});
});

describe("writeExport: repository exclusion", () => {
	it("refuses the repository root itself", async () => {
		await expectRefused({ exportDir: repo, fileName: "a.bundle" }, "inside-repository", {
			additionalRepositoryRoots: [repo],
		});
		expect(await readdir(repo)).not.toContain("a.bundle");
	});

	it("refuses a directory nested inside the repository", async () => {
		await expectRefused(
			{ exportDir: join(repo, "sub", "deep"), fileName: "a.bundle" },
			"inside-repository",
			{ additionalRepositoryRoots: [repo] },
		);
	});

	it("refuses the repository this module lives in, including a git worktree checkout", async () => {
		// This test file runs from a checkout whose `.git` may be a file (a linked worktree) or a directory.
		const here = dirname(fileURLToPath(import.meta.url));
		const root = findRepositoryRoot(here);
		expect(root).toBeDefined();
		await expectRefused({ exportDir: root as string, fileName: "a.bundle" }, "inside-repository");
		await expectRefused({ exportDir: here, fileName: "a.bundle" }, "inside-repository");
	});

	it("refuses the repository that holds the working directory", async () => {
		await expectRefused({ exportDir: process.cwd(), fileName: "a.bundle" }, "inside-repository");
	});
});

describe("findRepositoryRoot", () => {
	it("finds the closest ancestor with a .git directory", () => {
		expect(findRepositoryRoot(join(repo, "sub", "deep"))).toBe(repo);
		expect(findRepositoryRoot(repo)).toBe(repo);
	});

	it("treats a .git file, as a linked worktree has, as a repository root", async () => {
		const worktree = join(sandbox, "worktree");
		await mkdir(join(worktree, "pkg"), { recursive: true });
		await writeFile(join(worktree, ".git"), "gitdir: /elsewhere/.git/worktrees/w\n");
		expect(findRepositoryRoot(join(worktree, "pkg"))).toBe(worktree);
	});

	it("returns undefined when no ancestor is a repository", () => {
		expect(findRepositoryRoot(join(sandbox, "repo-other"))).toBeUndefined();
	});
});

describe("writeExport: file name", () => {
	const cases: readonly [string, string][] = [
		["a/b.bundle", "slash"],
		["a\\b.bundle", "backslash"],
		["/etc/passwd", "absolute"],
		["a\0.bundle", "NUL"],
		["", "empty"],
		[".", "dot"],
		["..", "dot-dot"],
		["../escape.bundle", "parent segment"],
		["a..b.bundle", "embedded dot-dot"],
		["x".repeat(256), "too long"],
	];

	for (const [fileName, label] of cases) {
		it(`refuses a file name that is ${label}`, async () => {
			await expectRefused({ exportDir, fileName }, "invalid-name");
			expect(await readdir(exportDir)).toEqual([]);
			expect(await readdir(sandbox)).not.toContain("escape.bundle");
		});
	}

	it("refuses a non-string file name", async () => {
		const error = await refusal(
			writeExport({ exportDir, fileName: 7 as unknown as string, bytes }),
		);
		expect(error.details.reason).toBe("invalid-name");
	});
});

describe("writeExport: existing targets", () => {
	it("does not overwrite an existing file", async () => {
		const target = join(exportDir, "a.bundle");
		await writeFile(target, "original");
		await expectRefused({ exportDir, fileName: "a.bundle" }, "exists");
		expect(await readFile(target, "utf8")).toBe("original");
	});

	it("does not write through a symbolic link at the target to an existing file", async () => {
		const victim = join(exportDir, "victim");
		await writeFile(victim, "original");
		await symlink(victim, join(exportDir, "a.bundle"));
		await expectRefused({ exportDir, fileName: "a.bundle" }, "exists");
		expect(await readFile(victim, "utf8")).toBe("original");
	});

	it("does not create the destination of a dangling symbolic link at the target", async () => {
		const destination = join(exportDir, "created-through-link");
		await symlink(destination, join(exportDir, "a.bundle"));
		await expectRefused({ exportDir, fileName: "a.bundle" }, "exists");
		expect(await readdir(exportDir)).toEqual(["a.bundle"]);
	});

	it("reports a directory at the target as an existing entry", async () => {
		await mkdir(join(exportDir, "a.bundle"));
		await expectRefused({ exportDir, fileName: "a.bundle" }, "exists");
	});
});

describe("writeExport: a directory changed after the checks", () => {
	it("writes no bytes through a link that replaced the directory", async () => {
		const elsewhere = join(exportDir, "..", `elsewhere-${Math.random().toString(36).slice(2)}`);
		await mkdir(elsewhere);
		beforeOpen = async () => {
			await rename(exportDir, `${exportDir}-moved`);
			await symlink(elsewhere, exportDir);
		};
		await expectRefused({ exportDir, fileName: "a.bundle" }, "symlink");
		// The create itself cannot be undone safely, but the payload never reaches the other place.
		for (const name of await readdir(elsewhere)) {
			expect((await stat(join(elsewhere, name))).size).toBe(0);
		}
		expect(await readdir(`${exportDir}-moved`)).toEqual([]);
	});

	it("refuses when a parent directory was replaced by a link", async () => {
		const parent = join(exportDir, "parent");
		await mkdir(join(parent, "out"), { recursive: true });
		const other = join(exportDir, "other");
		await mkdir(join(other, "out"), { recursive: true });
		beforeOpen = async () => {
			await rename(parent, `${parent}-moved`);
			await symlink(other, parent);
		};
		await expectRefused({ exportDir: join(parent, "out"), fileName: "a.bundle" }, "symlink");
		for (const name of await readdir(join(other, "out"))) {
			expect((await stat(join(other, "out", name))).size).toBe(0);
		}
	});
});

describe("writeExport: write failures", () => {
	it("reports an unwritable directory without echoing the bytes", async () => {
		if (process.getuid?.() === 0) return;
		const locked = join(exportDir, "locked");
		await mkdir(locked);
		await chmod(locked, 0o500);
		try {
			await expectRefused({ exportDir: locked, fileName: "a.bundle" }, "write-failed");
		} finally {
			await chmod(locked, 0o700);
		}
		expect(await readdir(locked)).toEqual([]);
	});
});
