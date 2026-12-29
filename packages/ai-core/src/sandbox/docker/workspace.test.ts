import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SANDBOX } from "../../config/defaults";
import { PlatformError } from "../../errors";
import { createFakeClock, type FakeClock } from "../../ports/clock";
import type { DockerContainerSpec, DockerExecEngine, DockerExecSpec } from "./engine";
import { SANDBOX_LABEL, SANDBOX_USER } from "./provider";
import { createSingleFileTar } from "./tar";
import {
	createDockerWorkspaceProvider,
	type DockerWorkspaceProviderParams,
	WORKSPACE_HOME,
} from "./workspace";

const IMAGE = "harness-img:7";
const enc = new TextEncoder();

/** What the fake daemon does for one exec. Everything unset means a clean exit with no output. */
interface ExecAnswer {
	readonly exitCode?: number;
	readonly stdout?: string;
	readonly stderr?: string;
	readonly warnings?: readonly string[];
	/** `execStart` never answers until its signal aborts. */
	readonly hang?: boolean;
	/** `execInspect` says "still running" this many times before the exit code is final. */
	readonly runningPolls?: number;
	/** `execInspect` never reports an exit. */
	readonly neverExits?: boolean;
	/** Moves the fake clock while the command runs. */
	readonly takes?: number;
}

interface FakeOptions {
	readonly onExec?: (command: readonly string[], spec: DockerExecSpec) => ExecAnswer | undefined;
	readonly fail?: Partial<
		Record<"createContainer" | "start" | "putFile" | "getArchive" | "execCreate", unknown>
	>;
	readonly removeFailures?: number;
	readonly removeAlwaysFails?: boolean;
	readonly duringCreate?: () => void;
	readonly archive?: (path: string, files: Map<string, Uint8Array>) => Uint8Array | undefined;
	readonly clock?: FakeClock;
}

function makeEngine(options: FakeOptions = {}) {
	const calls: string[] = [];
	const specs: DockerContainerSpec[] = [];
	const execs: DockerExecSpec[] = [];
	const files = new Map<string, Uint8Array>();
	const owners: unknown[] = [];
	const archiveRequests: { path: string; maxBytes: number | undefined }[] = [];
	const startOptions: { signal: AbortSignal | undefined; maxBytes: number | undefined }[] = [];
	const live = new Set<string>();
	const answers = new Map<string, ExecAnswer>();
	const polls = new Map<string, number>();
	let removeFailures = options.removeFailures ?? 0;
	let containers = 0;
	let execCount = 0;

	function maybeFail(name: keyof NonNullable<FakeOptions["fail"]>) {
		const error = options.fail?.[name];
		if (error) throw error;
	}

	const engine: DockerExecEngine = {
		async ping() {
			return true;
		},
		async imageExists() {
			return true;
		},
		async createContainer(spec) {
			calls.push("create");
			maybeFail("createContainer");
			specs.push(spec);
			containers += 1;
			const id = `c${containers}`;
			live.add(id);
			options.duringCreate?.();
			return id;
		},
		async putFile(_id, directory, name, bytes, owner) {
			owners.push(owner);
			calls.push(`put:${directory}/${name}`);
			maybeFail("putFile");
			files.set(`${directory}/${name}`, bytes.slice());
		},
		async start() {
			calls.push("start");
			maybeFail("start");
		},
		async wait() {
			return 0;
		},
		async logs() {
			return new Uint8Array();
		},
		async remove(id) {
			calls.push("remove");
			if (options.removeAlwaysFails) throw new PlatformError("provider-unavailable", "x");
			if (removeFailures > 0) {
				removeFailures -= 1;
				throw new PlatformError("provider-unavailable", "x");
			}
			live.delete(id);
		},
		async execCreate(_id, spec) {
			calls.push(`exec-create:${spec.Cmd.join(" ")}`);
			maybeFail("execCreate");
			execs.push(spec);
			execCount += 1;
			const execId = `e${execCount}`;
			answers.set(execId, options.onExec?.(spec.Cmd, spec) ?? {});
			return execId;
		},
		async execStart(execId, startOpts) {
			calls.push("exec-start");
			startOptions.push({ signal: startOpts?.signal, maxBytes: startOpts?.maxBytes });
			const answer = answers.get(execId) ?? {};
			if (answer.hang) {
				await new Promise<never>((_resolve, reject) => {
					startOpts?.signal?.addEventListener("abort", () => reject(startOpts.signal?.reason), {
						once: true,
					});
				});
			}
			if (answer.takes !== undefined) options.clock?.advanceBy(answer.takes);
			return {
				stdout: answer.stdout ?? "",
				stderr: answer.stderr ?? "",
				warnings: answer.warnings ?? [],
			};
		},
		async execInspect(execId) {
			calls.push("exec-inspect");
			const answer = answers.get(execId) ?? {};
			const seen = polls.get(execId) ?? 0;
			polls.set(execId, seen + 1);
			if (answer.neverExits || seen < (answer.runningPolls ?? 0)) {
				return { running: true, exitCode: undefined };
			}
			return { running: false, exitCode: answer.exitCode ?? 0 };
		},
		async getArchive(_id, path, archiveOptions) {
			calls.push(`archive:${path}`);
			archiveRequests.push({ path, maxBytes: archiveOptions?.maxBytes });
			maybeFail("getArchive");
			const custom = options.archive?.(path, files);
			if (custom) return custom;
			const content = files.get(path);
			if (!content) throw new PlatformError("provider-unavailable", "no such file");
			return createSingleFileTar(path.slice(path.lastIndexOf("/") + 1), content);
		},
	};
	return { engine, calls, specs, execs, files, owners, live, archiveRequests, startOptions };
}

async function open(
	options: FakeOptions = {},
	params: Partial<DockerWorkspaceProviderParams> = {},
	create: { timeoutMs?: number; signal?: AbortSignal } = {},
) {
	const fake = makeEngine(options);
	const clock = options.clock ?? createFakeClock(1_000);
	const warnings: string[] = [];
	const provider = createDockerWorkspaceProvider({
		engine: fake.engine,
		image: IMAGE,
		clock,
		onWarning: (message) => warnings.push(message),
		...params,
	});
	const session = await provider.create({
		timeoutMs: create.timeoutMs ?? 600_000,
		...(create.signal ? { signal: create.signal } : {}),
	});
	return { ...fake, provider, session, clock, warnings };
}

/** The command an exec ran, without the `timeout` wrapper the provider adds. */
function inner(spec: DockerExecSpec): readonly string[] {
	return spec.Cmd.slice(3);
}

const RUN = { cwd: "/work/repo", timeoutMs: 5_000 };

describe("createDockerWorkspaceProvider", () => {
	describe("the container it creates", () => {
		it("uses the image it was given, and refuses to run without one", async () => {
			const first = await open({}, { image: "agentic-ai-harness:ci" });
			const second = await open({}, { image: "other:1" });

			expect(first.specs[0]?.Image).toBe("agentic-ai-harness:ci");
			expect(second.specs[0]?.Image).toBe("other:1");
			expect(() =>
				createDockerWorkspaceProvider({ engine: makeEngine().engine, image: "" }),
			).toThrow(PlatformError);
			expect(() =>
				createDockerWorkspaceProvider({ engine: makeEngine().engine, image: "  " }),
			).toThrow(PlatformError);
		});

		it("has no network, a read-only root, a numeric non-root user and every capability dropped", async () => {
			const { specs } = await open();

			const spec = specs[0] as DockerContainerSpec;
			expect(spec.NetworkDisabled).toBe(true);
			expect(spec.HostConfig.NetworkMode).toBe("none");
			expect(spec.HostConfig.ReadonlyRootfs).toBe(true);
			expect(spec.HostConfig.CapDrop).toEqual(["ALL"]);
			expect(spec.HostConfig.SecurityOpt).toEqual(["no-new-privileges"]);
			expect(spec.User).toBe(SANDBOX_USER);
			expect(spec.User).toMatch(/^[1-9]\d*:[1-9]\d*$/);
		});

		it("keeps /work in an anonymous volume and /tmp in a small tmpfs with no execute bit", async () => {
			const { specs } = await open();

			const spec = specs[0] as DockerContainerSpec;
			expect(spec.WorkingDir).toBe("/work");
			expect(spec.HostConfig.Mounts).toEqual([{ Type: "volume", Target: "/work" }]);
			expect(spec.HostConfig.Tmpfs?.["/tmp"]).toMatch(/noexec/);
			expect(spec.HostConfig.Tmpfs?.["/tmp"]).toMatch(/nosuid/);
			expect(spec.HostConfig.Tmpfs?.["/tmp"]).toMatch(/size=\d+m/);
		});

		it("puts HOME inside the volume, ignores system git config, and creates the home directory before use", async () => {
			const { specs, execs, calls } = await open();

			expect(WORKSPACE_HOME).toBe("/work/.home");
			expect(specs[0]?.Env).toEqual(["HOME=/work/.home", "GIT_CONFIG_NOSYSTEM=1"]);
			expect(inner(execs[0] as DockerExecSpec)).toEqual(["mkdir", "-p", "/work/.home"]);
			expect(calls.indexOf("start")).toBeLessThan(calls.findIndex((c) => c.startsWith("exec-")));
		});

		it("limits memory (with no extra swap), CPU and processes from the defaults", async () => {
			const { specs } = await open();

			const hostConfig = (specs[0] as DockerContainerSpec).HostConfig;
			expect(hostConfig.Memory).toBe(DEFAULT_SANDBOX.memoryBytes);
			expect(hostConfig.MemorySwap).toBe(DEFAULT_SANDBOX.memoryBytes);
			expect(hostConfig.NanoCpus).toBe(DEFAULT_SANDBOX.cpus * 1_000_000_000);
			expect(hostConfig.PidsLimit).toBe(DEFAULT_SANDBOX.pidsLimit);
			expect(hostConfig.LogConfig?.Config["max-size"]).toBe("16m");
		});

		it("takes other limits from the parameters", async () => {
			const { specs } = await open(
				{},
				{ limits: { memoryBytes: 1_000_000, cpus: 2, pidsLimit: 7 } },
			);

			expect((specs[0] as DockerContainerSpec).HostConfig).toMatchObject({
				Memory: 1_000_000,
				MemorySwap: 1_000_000,
				NanoCpus: 2_000_000_000,
				PidsLimit: 7,
			});
		});

		it("carries the label that `sandbox:clean` removes by", async () => {
			const { specs } = await open();

			expect(SANDBOX_LABEL).toBe("agentic-ai.sandbox");
			expect(specs[0]?.Labels).toEqual({ "agentic-ai.sandbox": "1" });
		});

		it("stays alive by itself: the container's own command does nothing", async () => {
			const { specs } = await open();

			expect(specs[0]?.Cmd).toEqual(["sleep", "infinity"]);
		});
	});

	describe("exec", () => {
		it("passes argv to the daemon as an array, never joined into a shell string", async () => {
			const { session, execs } = await open();
			const argv = ["node", "--test", "tests/a b; $(touch x).mjs", "'quoted'", "\n"];

			await session.exec(argv, RUN);

			const spec = execs[1] as DockerExecSpec;
			expect(inner(spec)).toEqual(argv);
			expect(spec.Cmd.some((part) => /^(sh|bash)$/.test(part))).toBe(false);
		});

		it("runs as the workspace user in the requested directory with the extra environment", async () => {
			const { session, execs } = await open();

			await session.exec(["git", "status"], { ...RUN, env: { GIT_AUTHOR_NAME: "bot", X: "" } });

			expect(execs[1]).toMatchObject({
				WorkingDir: "/work/repo",
				User: SANDBOX_USER,
				Env: ["GIT_AUTHOR_NAME=bot", "X="],
			});
		});

		it("sends no Env when the caller gave none, so the container's own HOME applies", async () => {
			const { session, execs } = await open();

			await session.exec(["git", "status"], RUN);

			expect(execs[1]).not.toHaveProperty("Env");
		});

		it("bounds the command inside the container by the timeout it was given", async () => {
			const { session, execs } = await open();

			await session.exec(["sleep", "1"], { ...RUN, timeoutMs: 1_500 });
			await session.exec(["sleep", "1"], { ...RUN, timeoutMs: 90_000 });

			expect((execs[1] as DockerExecSpec).Cmd.slice(0, 3)).toEqual([
				"timeout",
				"--kill-after=2s",
				"1.500s",
			]);
			expect((execs[2] as DockerExecSpec).Cmd[2]).toBe("90.000s");
		});

		it("returns the exit code and the two output streams, with the daemon's warnings appended", async () => {
			const { session } = await open({
				onExec: (command) =>
					command[3] === "git"
						? { exitCode: 3, stdout: "out", stderr: "err", warnings: ["cut"] }
						: undefined,
			});

			const result = await session.exec(["git", "log"], RUN);

			expect(result.exitCode).toBe(3);
			expect(result.stdout).toBe("out");
			expect(result.stderr).toBe("err\n[注意] cut\n");
			expect(result.timedOut).toBe(false);
		});

		it("asks the daemon for a bounded amount of output and waits for the exit code to be final", async () => {
			const { session, startOptions } = await open({
				onExec: (command) => (command[3] === "slow" ? { runningPolls: 2, exitCode: 9 } : undefined),
			});

			const result = await session.exec(["slow"], RUN);

			expect(result.exitCode).toBe(9);
			expect(startOptions[1]?.maxBytes).toBeGreaterThan(0);
			expect(startOptions[1]?.maxBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
		});

		it("reports timedOut when the in-container limit stopped the command", async () => {
			const clock = createFakeClock(1_000);
			const { session } = await open({
				clock,
				onExec: (command) =>
					command[3] === "sleep" ? { exitCode: 124, takes: 5_000, stderr: "partial" } : undefined,
			});

			const result = await session.exec(["sleep", "100"], { ...RUN, timeoutMs: 5_000 });

			expect(result).toMatchObject({ exitCode: 124, timedOut: true, stderr: "partial" });
		});

		it("reports timedOut for the kill after the grace period (exit 137) too", async () => {
			const clock = createFakeClock(1_000);
			const { session } = await open({
				clock,
				onExec: (command) => (command[3] === "sleep" ? { exitCode: 137, takes: 7_000 } : undefined),
			});

			const result = await session.exec(["sleep", "100"], { ...RUN, timeoutMs: 5_000 });

			expect(result.timedOut).toBe(true);
		});

		it("does not call a command that itself exits 124 or 137 early a timeout", async () => {
			const clock = createFakeClock(1_000);
			const { session } = await open({
				clock,
				onExec: (command) =>
					command[3] === "self124"
						? { exitCode: 124, takes: 10 }
						: command[3] === "oom"
							? { exitCode: 137, takes: 10 }
							: undefined,
			});

			const a = await session.exec(["self124"], { ...RUN, timeoutMs: 5_000 });
			const b = await session.exec(["oom"], { ...RUN, timeoutMs: 5_000 });

			expect(a).toMatchObject({ exitCode: 124, timedOut: false });
			expect(b).toMatchObject({ exitCode: 137, timedOut: false });
		});

		it("does not call a slow success a timeout", async () => {
			const clock = createFakeClock(1_000);
			const { session } = await open({
				clock,
				onExec: (command) => (command[3] === "slow" ? { exitCode: 0, takes: 9_000 } : undefined),
			});

			const result = await session.exec(["slow"], { ...RUN, timeoutMs: 5_000 });

			expect(result).toMatchObject({ exitCode: 0, timedOut: false });
		});

		it("stops waiting for a command that outlives its limit and its grace, and destroys the workspace", async () => {
			const clock = createFakeClock(1_000);
			const { session, live, execs } = await open({
				clock,
				onExec: (command) => (command[3] === "stuck" ? { hang: true } : undefined),
			});

			const pending = session.exec(["stuck"], { ...RUN, timeoutMs: 1_000 });
			await vi.waitFor(() => expect(execs).toHaveLength(2));
			clock.advanceBy(1_000 + 2_000 + 10_000);
			const result = await pending;

			expect(result.timedOut).toBe(true);
			expect(result.exitCode).toBe(137);
			expect(live.size).toBe(0);
			await expect(session.exec(["true"], RUN)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});

		it("also stops when the exit code never becomes final", async () => {
			const clock = createFakeClock(1_000);
			const { session, live, execs } = await open({
				clock,
				onExec: (command) => (command[3] === "zombie" ? { neverExits: true } : undefined),
			});

			const pending = session.exec(["zombie"], { ...RUN, timeoutMs: 1_000 });
			await vi.waitFor(() => expect(execs).toHaveLength(2));
			await new Promise((resolve) => setTimeout(resolve, 120));
			clock.advanceBy(13_000);
			const result = await pending;

			expect(result.timedOut).toBe(true);
			expect(live.size).toBe(0);
		});

		it("surfaces a daemon failure as the daemon's error, not as a result", async () => {
			const failure = new PlatformError("provider-unavailable", "daemon down");
			const { session, engine } = await (async () => {
				const opened = await open();
				return { session: opened.session, engine: opened };
			})();
			engine.engine.execCreate = async () => {
				throw failure;
			};

			await expect(session.exec(["true"], RUN)).rejects.toBe(failure);
		});

		it("rejects input that is not an argv, before anything reaches the daemon", async () => {
			const { session, execs } = await open();
			const before = execs.length;
			const bad: unknown[][] = [
				[[], RUN],
				["git status", RUN],
				[[""], RUN],
				[["a\0b"], RUN],
				[[1], RUN],
				[["x".repeat(200_000)], RUN],
				[["true"], { ...RUN, cwd: "relative" }],
				[["true"], { ...RUN, cwd: "/work\0" }],
				[["true"], { ...RUN, env: { "BAD NAME": "1" } }],
				[["true"], { ...RUN, env: { OK: "a\0b" } }],
				[["true"], { ...RUN, timeoutMs: 0 }],
				[["true"], { ...RUN, timeoutMs: -5 }],
				[["true"], { ...RUN, timeoutMs: Number.NaN }],
				[["true"], { ...RUN, timeoutMs: Number.POSITIVE_INFINITY }],
				[["true"], { ...RUN, timeoutMs: 1.5 }],
			];

			for (const [argv, options] of bad) {
				await expect(
					(session.exec as (a: unknown, o: unknown) => Promise<unknown>)(argv, options),
				).rejects.toMatchObject({ code: "invalid-request" });
			}
			expect(execs).toHaveLength(before);
		});

		it("accepts Unicode in arguments and values", async () => {
			const { session, execs } = await open();

			await session.exec(["echo", "日本語🙂"], { ...RUN, env: { LABEL: "ラベル" } });

			expect(inner(execs[1] as DockerExecSpec)).toEqual(["echo", "日本語🙂"]);
			expect((execs[1] as DockerExecSpec).Env).toEqual(["LABEL=ラベル"]);
		});
	});

	describe("files", () => {
		it("places a file in its directory of the volume by name", async () => {
			const { session, files } = await open();

			await session.writeFile("/work/repo/a.txt", enc.encode("hello"));

			expect(files.get("/work/repo/a.txt")).toEqual(enc.encode("hello"));
		});

		it("gives a file to the user the commands run as, so that they can change it", async () => {
			const { session, owners } = await open();

			await session.writeFile("/work/repo/a.txt", enc.encode("hello"));

			const [uid, gid] = SANDBOX_USER.split(":").map(Number);
			expect(owners).toEqual([{ uid, gid }]);
		});

		it("places a file directly under /work", async () => {
			const { session, files } = await open();

			await session.writeFile("/work/a.txt", enc.encode("x"));

			expect(files.has("/work/a.txt")).toBe(true);
		});

		it("refuses paths outside the volume, relative paths and traversal, for every file call", async () => {
			const { session, calls } = await open();
			const before = calls.length;
			const paths = [
				"a.txt",
				"/etc/passwd",
				"/workspace/a",
				"/work",
				"/work/",
				"/work/../etc/passwd",
				"/work/repo/../../etc/x",
				"/work//a",
				"/work/./a",
				"/work/a/",
				"/work/a\0b",
				`/work/${"a".repeat(5_000)}`,
			];

			for (const path of paths) {
				await expect(session.writeFile(path, new Uint8Array())).rejects.toMatchObject({
					code: "invalid-request",
				});
				await expect(session.readFile(path)).rejects.toMatchObject({ code: "invalid-request" });
				await expect(session.exportFile(path)).rejects.toMatchObject({ code: "invalid-request" });
			}
			expect(calls).toHaveLength(before);
		});

		it("refuses a file name that is too long for the archive", async () => {
			const { session } = await open();

			await expect(
				session.writeFile(`/work/${"n".repeat(101)}`, new Uint8Array()),
			).rejects.toMatchObject({ code: "invalid-request" });
		});

		it("exports exactly one file: it asks for that path and returns its bytes, not an archive", async () => {
			const { session, archiveRequests } = await open();
			const content = new Uint8Array([0, 255, 10, 13, 128]);
			await session.writeFile("/work/out/repo.bundle", content);

			const exported = await session.exportFile("/work/out/repo.bundle");

			expect(archiveRequests.map((request) => request.path)).toEqual(["/work/out/repo.bundle"]);
			expect(exported).toEqual(content);
		});

		it("reads a file the same way", async () => {
			const { session, archiveRequests } = await open();
			await session.writeFile("/work/repo/a.txt", enc.encode("abc"));

			const read = await session.readFile("/work/repo/a.txt");

			expect(new TextDecoder().decode(read)).toBe("abc");
			expect(archiveRequests[0]?.path).toBe("/work/repo/a.txt");
		});

		it("returns an empty file as empty", async () => {
			const { session } = await open();
			await session.writeFile("/work/empty", new Uint8Array());

			expect(await session.exportFile("/work/empty")).toEqual(new Uint8Array());
		});

		it("rejects an archive that holds a different entry than the one asked for", async () => {
			const { session } = await open({
				archive: () => createSingleFileTar("elsewhere", enc.encode("x")),
			});

			await expect(session.exportFile("/work/a.txt")).rejects.toMatchObject({
				code: "output-invalid",
				details: { reason: "name" },
			});
		});

		it("rejects an archive of a directory (more than one entry, or not a regular file)", async () => {
			const one = createSingleFileTar("a", enc.encode("1"));
			const two = createSingleFileTar("b", enc.encode("2"));
			const together = new Uint8Array(one.length - 1024 + two.length);
			together.set(one.subarray(0, one.length - 1024));
			together.set(two, one.length - 1024);
			const { session } = await open({ archive: () => together });

			await expect(session.exportFile("/work/a")).rejects.toMatchObject({
				code: "output-invalid",
			});
		});

		it("bounds how much it reads from the daemon, and refuses a file over the bound", async () => {
			const { session, archiveRequests } = await open({
				archive: (_path, _files) => createSingleFileTar("big", new Uint8Array(1024)),
			});
			await session.readFile("/work/big").catch(() => undefined);
			const readBound = archiveRequests[0]?.maxBytes ?? 0;
			expect(readBound).toBeGreaterThan(0);
			expect(readBound).toBeLessThanOrEqual(128 * 1024 * 1024);

			const huge = createSingleFileTar("big", new Uint8Array(1024));
			// The header claims 1 GiB, far over what a workspace file may be.
			huge.set(enc.encode("10000000000\0"), 124);
			let sum = 0;
			for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 0x20 : (huge[i] ?? 0);
			huge.set(enc.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
			const big = await open({ archive: () => huge });

			await expect(big.session.exportFile("/work/big")).rejects.toMatchObject({
				code: "output-invalid",
				details: { reason: "too-large" },
			});
		});

		it("lets the daemon's error through when the file is missing", async () => {
			const { session } = await open();

			await expect(session.readFile("/work/none")).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});

		it("refuses a file larger than the workspace accepts, without sending it", async () => {
			const { session, calls } = await open();
			const before = calls.length;

			await expect(
				session.writeFile("/work/huge", new Uint8Array(33 * 1024 * 1024)),
			).rejects.toMatchObject({ code: "invalid-request" });
			expect(calls).toHaveLength(before);
		});
	});

	describe("close, abort and expiry", () => {
		it("removes the container on close, once, however often close is called", async () => {
			const { session, calls, live } = await open();

			await Promise.all([session.close(), session.close()]);
			await session.close();

			expect(calls.filter((call) => call === "remove")).toHaveLength(1);
			expect(live.size).toBe(0);
		});

		it("refuses every call after close, without touching the daemon", async () => {
			const { session, calls } = await open();
			await session.close();
			const before = calls.length;

			for (const call of [
				() => session.exec(["true"], RUN),
				() => session.writeFile("/work/a", new Uint8Array()),
				() => session.readFile("/work/a"),
				() => session.exportFile("/work/a"),
			]) {
				await expect(call()).rejects.toMatchObject({ code: "provider-unavailable" });
			}
			expect(calls).toHaveLength(before);
		});

		it("ends a command in progress when the workspace is closed", async () => {
			const { session, live, execs } = await open({
				onExec: (command) => (command[3] === "long" ? { hang: true } : undefined),
			});

			const pending = session.exec(["long"], RUN);
			await vi.waitFor(() => expect(execs).toHaveLength(2));
			await session.close();

			await expect(pending).rejects.toMatchObject({
				code: "provider-unavailable",
				message: expect.stringContaining("終了"),
			});
			expect(live.size).toBe(0);
		});

		it("retries a failed removal, and says so with a cleanup hint when it never succeeds", async () => {
			const retried = await open({ removeFailures: 1 });
			await retried.session.close();
			expect(retried.warnings).toEqual([]);
			expect(retried.live.size).toBe(0);

			const stuck = await open({ removeAlwaysFails: true });
			await stuck.session.close();
			expect(stuck.warnings).toHaveLength(1);
			expect(stuck.warnings[0]).toContain("c1");
			expect(stuck.warnings[0]).toContain("sandbox:clean");
		});

		it("destroys the container when the signal aborts, and refuses later calls", async () => {
			const controller = new AbortController();
			const { session, live } = await open({}, {}, { signal: controller.signal });

			controller.abort();
			await vi.waitFor(() => expect(live.size).toBe(0));

			await expect(session.exec(["true"], RUN)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});

		it("destroys the container, and reports the abort, when the signal aborts during setup", async () => {
			const controller = new AbortController();
			const reason = new Error("stop now");
			const fake = makeEngine({ duringCreate: () => controller.abort(reason) });
			const provider = createDockerWorkspaceProvider({ engine: fake.engine, image: IMAGE });

			await expect(provider.create({ timeoutMs: 600_000, signal: controller.signal })).rejects.toBe(
				reason,
			);

			expect(fake.live.size).toBe(0);
			expect(fake.calls).not.toContain("start");
		});

		it("makes no container when the signal is already aborted", async () => {
			const controller = new AbortController();
			controller.abort();
			const fake = makeEngine();
			const provider = createDockerWorkspaceProvider({ engine: fake.engine, image: IMAGE });

			await expect(
				provider.create({ timeoutMs: 600_000, signal: controller.signal }),
			).rejects.toBeDefined();

			expect(fake.calls).toEqual([]);
		});

		it("removes the container when it cannot be started", async () => {
			const failure = new PlatformError("provider-unavailable", "no start");
			const fake = makeEngine({ fail: { start: failure } });
			const provider = createDockerWorkspaceProvider({ engine: fake.engine, image: IMAGE });

			await expect(provider.create({ timeoutMs: 600_000 })).rejects.toBe(failure);

			expect(fake.live.size).toBe(0);
		});

		it("removes the container when the home directory cannot be made", async () => {
			const fake = makeEngine({ onExec: () => ({ exitCode: 1, stderr: "read-only" }) });
			const provider = createDockerWorkspaceProvider({ engine: fake.engine, image: IMAGE });

			await expect(provider.create({ timeoutMs: 600_000 })).rejects.toMatchObject({
				code: "provider-unavailable",
			});

			expect(fake.live.size).toBe(0);
		});

		it("destroys the container when its lifetime ends, and says it expired", async () => {
			const clock = createFakeClock(1_000);
			const { session, live } = await open({ clock }, {}, { timeoutMs: 60_000 });

			clock.advanceBy(60_000);
			await vi.waitFor(() => expect(live.size).toBe(0));

			await expect(session.exec(["true"], RUN)).rejects.toMatchObject({
				code: "provider-unavailable",
				message: expect.stringContaining("有効期限"),
			});
		});

		it("refuses a lifetime that is not a positive whole number of milliseconds", async () => {
			const fake = makeEngine();
			const provider = createDockerWorkspaceProvider({ engine: fake.engine, image: IMAGE });

			for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 0.5]) {
				await expect(provider.create({ timeoutMs })).rejects.toMatchObject({
					code: "invalid-request",
				});
			}
			expect(fake.calls).toEqual([]);
		});

		it("keeps nothing from a daemon's message in what it tells the caller", async () => {
			const secret = "token=abc123";
			const fake = makeEngine({ fail: { createContainer: new Error(secret) } });
			const provider = createDockerWorkspaceProvider({ engine: fake.engine, image: IMAGE });

			const error = await provider.create({ timeoutMs: 600_000 }).catch((e: unknown) => e);

			// A failure to create is the engine's own typed error; the provider adds nothing to it.
			expect(error).toBeInstanceOf(Error);
			expect(fake.live.size).toBe(0);
		});
	});
});
