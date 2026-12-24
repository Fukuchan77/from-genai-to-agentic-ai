import http from "node:http";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HARNESS } from "../../config/defaults";
import { createDockerEngine, type DockerExecEngine } from "./engine";
import { type DockerEnvironment, probeDockerEnvironment } from "./probe";
import { SANDBOX_USER } from "./provider";
import { createDockerWorkspaceProvider } from "./workspace";

// Runs the long-lived workspace against a real Docker Engine and the real harness image
// (`mise run harness:build`, then `mise run test:container`). It is where the isolation and the
// git round trip are observed rather than configured. Without Docker or the image, every test
// here is skipped with the reason and the command that fixes it.

const IMAGE = process.env.HARNESS_IMAGE?.trim() || DEFAULT_HARNESS.image;
const TEST_TIMEOUT = 120_000;
const RUN = { cwd: "/work", timeoutMs: 60_000 };
const decoder = new TextDecoder();
const encoder = new TextEncoder();

interface HarnessAvailability {
	readonly available: boolean;
	readonly reason: string | null;
	readonly socketPath: string | null;
}

/** Decides whether the suite can run, from what the probe found. The image must be looked for, not assumed. */
async function checkHarnessAvailability(
	image: string,
	probe: (params: {
		env: { DOCKER_HOST?: string | undefined };
		image: string;
	}) => Promise<DockerEnvironment>,
	env: { DOCKER_HOST?: string | undefined },
): Promise<HarnessAvailability> {
	try {
		const found = await probe({ env, image });
		if (!found.reachable) {
			return {
				available: false,
				socketPath: null,
				reason:
					"No Docker Engine answered. Start Docker, or set DOCKER_HOST (for Rancher Desktop: unix://$HOME/.rd/docker.sock).",
			};
		}
		if (!found.imagePresent) {
			return {
				available: false,
				socketPath: found.socketPath ?? null,
				reason: `The harness image ${image} is missing. Run \`mise run harness:build\`.`,
			};
		}
		return { available: true, reason: null, socketPath: found.socketPath ?? null };
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return {
			available: false,
			socketPath: null,
			reason: `The Docker check failed: ${detail}`,
		};
	}
}

function containersWithLabel(socketPath: string): Promise<string[]> {
	return new Promise((resolve, reject) => {
		const filters = encodeURIComponent('{"label":["agentic-ai.sandbox=1"]}');
		const request = http.request(
			{ socketPath, path: `/v1.44/containers/json?all=1&filters=${filters}` },
			(response) => {
				const chunks: Buffer[] = [];
				response.on("data", (chunk: Buffer) => chunks.push(chunk));
				response.on("end", () => {
					const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { Id: string }[];
					resolve(body.map((container) => container.Id));
				});
			},
		);
		request.on("error", reject);
		request.end();
	});
}

describe("the harness workspace on a real engine", () => {
	let availability: HarnessAvailability | undefined;

	beforeAll(async () => {
		availability = await checkHarnessAvailability(IMAGE, probeDockerEnvironment, {
			DOCKER_HOST: process.env.DOCKER_HOST,
		});
	});
	beforeEach((context) => {
		if (availability === undefined) context.skip("The container environment was not checked.");
		else if (!availability.available) context.skip(availability.reason ?? "Docker is unavailable.");
	});

	function setup() {
		const socketPath = (availability as HarnessAvailability).socketPath as string;
		const real = createDockerEngine({ socketPath });
		const created: string[] = [];
		const engine: DockerExecEngine = {
			...real,
			async createContainer(spec) {
				const id = await real.createContainer(spec);
				created.push(id);
				return id;
			},
		};
		return {
			engine: real,
			created,
			socketPath,
			provider: createDockerWorkspaceProvider({ engine, image: IMAGE }),
		};
	}

	async function withWorkspace<T>(
		work: (
			session: Awaited<ReturnType<ReturnType<typeof createDockerWorkspaceProvider>["create"]>>,
		) => Promise<T>,
	): Promise<T> {
		const { provider } = setup();
		const session = await provider.create({ timeoutMs: 600_000 });
		try {
			return await work(session);
		} finally {
			await session.close();
		}
	}

	it(
		"round-trips a repository: git init, add, commit, a node test run, and a bundle exported as one file",
		async () => {
			await withWorkspace(async (session) => {
				const identity = { cwd: "/work/repo", timeoutMs: 60_000 };
				expect((await session.exec(["mkdir", "-p", "/work/repo/tests"], RUN)).exitCode).toBe(0);
				// `--global` writes to $HOME/.gitconfig, which exists only because HOME is in the volume.
				for (const [key, value] of [
					["user.name", "Harness"],
					["user.email", "harness@example.invalid"],
					["init.defaultBranch", "main"],
				] as const) {
					const set = await session.exec(["git", "config", "--global", key, value], identity);
					expect(set.exitCode, set.stderr).toBe(0);
				}
				await session.writeFile(
					"/work/repo/tests/f1.test.mjs",
					encoder.encode(
						'import test from "node:test";\nimport assert from "node:assert";\ntest("one", () => assert.equal(1 + 1, 2));\n',
					),
				);

				expect((await session.exec(["git", "init"], identity)).exitCode).toBe(0);
				expect((await session.exec(["git", "add", "-A"], identity)).exitCode).toBe(0);
				const commit = await session.exec(["git", "commit", "-m", "first"], identity);
				expect(commit.exitCode, commit.stderr).toBe(0);
				const log = await session.exec(["git", "log", "--format=%s"], identity);
				expect(log.stdout.trim()).toBe("first");

				const verify = await session.exec(["node", "--test", "tests/f1.test.mjs"], identity);
				expect(verify.exitCode, verify.stdout + verify.stderr).toBe(0);
				expect(verify.timedOut).toBe(false);

				await session.writeFile(
					"/work/repo/tests/f2.test.mjs",
					encoder.encode(
						'import test from "node:test";\nimport assert from "node:assert";\ntest("two", () => assert.equal(1, 2));\n',
					),
				);
				const failing = await session.exec(["node", "--test", "tests/f2.test.mjs"], identity);
				expect(failing.exitCode).not.toBe(0);
				expect(failing.timedOut).toBe(false);

				const bundle = await session.exec(
					["git", "bundle", "create", "/work/repo.bundle", "--all"],
					identity,
				);
				expect(bundle.exitCode, bundle.stderr).toBe(0);
				const exported = await session.exportFile("/work/repo.bundle");
				expect(decoder.decode(exported.subarray(0, 15))).toBe("# v2 git bundle");
				// The exported bytes are the bundle itself, not an archive around it.
				const again = await session.readFile("/work/repo.bundle");
				expect(again).toEqual(exported);

				// A command can change a file the caller wrote, not only replace it.
				await session.writeFile("/work/data.json", encoder.encode("{}"));
				const update = 'require("node:fs").appendFileSync("/work/data.json", "\\n")';
				const changed = await session.exec(["node", "-e", update], RUN);
				expect(changed.exitCode, changed.stderr).toBe(0);
				const owner = await session.exec(["stat", "-c", "%u:%g %a", "/work/data.json"], RUN);
				expect(owner.stdout.trim()).toBe(`${SANDBOX_USER} 644`);

				// A file written by the caller comes back byte for byte.
				const blob = new Uint8Array([0, 255, 10, 13, 128]);
				await session.writeFile("/work/blob.bin", blob);
				expect(await session.exportFile("/work/blob.bin")).toEqual(blob);
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"keeps files and the HOME directory between commands, and runs as a non-root user",
		async () => {
			await withWorkspace(async (session) => {
				const home = await session.exec(["sh", "-c", 'echo "$HOME $(id -u):$(id -g)"'], RUN);
				expect(home.stdout.trim()).toBe("/work/.home 10001:10001");

				await session.exec(["sh", "-c", "echo kept > /work/state.txt"], RUN);
				const read = await session.exec(["cat", "/work/state.txt"], RUN);
				expect(read.stdout.trim()).toBe("kept");
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"has a read-only root: /work and /tmp are writable, /etc and /usr are not",
		async () => {
			await withWorkspace(async (session) => {
				const script = [
					"for target in /etc/pwned /usr/pwned; do",
					'  if (echo x > "$target") 2>/dev/null; then echo "WROTE $target"; else echo "DENIED $target"; fi',
					"done",
					"echo x > /work/ok && echo WORK-OK",
					"echo x > /tmp/ok && echo TMP-OK",
				].join("\n");

				const result = await session.exec(["sh", "-c", script], RUN);

				expect(result.stdout).toContain("DENIED /etc/pwned");
				expect(result.stdout).toContain("DENIED /usr/pwned");
				expect(result.stdout).toContain("WORK-OK");
				expect(result.stdout).toContain("TMP-OK");
				expect(result.stdout).not.toContain("WROTE");
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"cannot reach the outside: no connection and no name lookup",
		async () => {
			await withWorkspace(async (session) => {
				const code = [
					'const net = require("node:net");',
					'const dns = require("node:dns");',
					'const socket = net.connect({ host: "1.1.1.1", port: 80, timeout: 3000 });',
					'socket.on("connect", () => { console.log("CONNECTED"); process.exit(0); });',
					'socket.on("error", (e) => { console.log("CONNECT-BLOCKED", e.code); });',
					'socket.on("timeout", () => { console.log("CONNECT-BLOCKED timeout"); socket.destroy(); });',
					'dns.lookup("example.com", (e) => { console.log(e ? "LOOKUP-BLOCKED" : "RESOLVED"); });',
					"setTimeout(() => process.exit(0), 6000);",
				].join("\n");

				const result = await session.exec(["node", "-e", code], RUN);

				expect(result.stdout).toContain("CONNECT-BLOCKED");
				expect(result.stdout).toContain("LOOKUP-BLOCKED");
				expect(result.stdout).not.toContain("CONNECTED");
				expect(result.stdout).not.toContain("RESOLVED");
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"stops a command that runs past its limit, returns timedOut, and keeps the workspace usable",
		async () => {
			await withWorkspace(async (session) => {
				const started = Date.now();
				const slow = await session.exec(["sleep", "120"], { cwd: "/work", timeoutMs: 2_000 });

				expect(Date.now() - started).toBeLessThan(30_000);
				expect(slow.timedOut).toBe(true);

				const stubborn = await session.exec(["sh", "-c", 'trap "" TERM; sleep 120'], {
					cwd: "/work",
					timeoutMs: 2_000,
				});
				expect(stubborn.timedOut).toBe(true);

				const after = await session.exec(["echo", "alive"], RUN);
				expect(after.stdout.trim()).toBe("alive");
				expect(after.timedOut).toBe(false);
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"limits the number of processes",
		async () => {
			const { engine } = setup();
			const provider = createDockerWorkspaceProvider({
				engine,
				image: IMAGE,
				limits: { pidsLimit: 16 },
			});
			const session = await provider.create({ timeoutMs: 600_000 });
			try {
				const result = await session.exec(
					[
						"sh",
						"-c",
						'i=0; while [ $i -lt 64 ]; do sleep 30 & i=$((i+1)); done 2>/dev/null; echo "SPAWNED $(jobs -p | wc -l)"; kill $(jobs -p) 2>/dev/null',
					],
					RUN,
				);
				expect(`${result.stdout}${result.stderr}`).not.toContain("SPAWNED 64");
			} finally {
				await session.close();
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"labels its container so `sandbox:clean` finds it, and removes it on close",
		async () => {
			const { provider, created, engine, socketPath } = setup();
			const session = await provider.create({ timeoutMs: 600_000 });
			expect(await containersWithLabel(socketPath)).toContain(created[0]);

			await session.close();

			await expect(engine.logs(created[0] as string)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
			expect(await containersWithLabel(socketPath)).not.toContain(created[0]);
		},
		TEST_TIMEOUT,
	);

	it(
		"removes the container when the signal aborts",
		async () => {
			const { provider, created, engine } = setup();
			const controller = new AbortController();
			const session = await provider.create({ timeoutMs: 600_000, signal: controller.signal });

			controller.abort();

			await vi.waitFor(
				async () => {
					await expect(engine.logs(created[0] as string)).rejects.toMatchObject({
						code: "provider-unavailable",
					});
				},
				{ timeout: 30_000 },
			);
			await expect(session.exec(["true"], RUN)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		},
		TEST_TIMEOUT,
	);
});

describe("the container suite itself", () => {
	const probeOf = (found: DockerEnvironment) => async (): Promise<DockerEnvironment> => found;

	it("is registered under the container suffix only, so the gate never runs it", () => {
		expect(import.meta.url.endsWith(".container.test.ts")).toBe(true);
	});

	it("runs when the engine answers and the image exists", async () => {
		const result = await checkHarnessAvailability(
			"h:1",
			probeOf({ reachable: true, imagePresent: true, socketPath: "/s" }),
			{},
		);

		expect(result).toEqual({ available: true, reason: null, socketPath: "/s" });
	});

	it("skips without an engine, and says to start Docker", async () => {
		const result = await checkHarnessAvailability(
			"h:1",
			probeOf({ reachable: false, imagePresent: false }),
			{},
		);

		expect(result.available).toBe(false);
		expect(result.reason).toContain("Start Docker");
	});

	it("skips when the image is missing, and says how to build it", async () => {
		const result = await checkHarnessAvailability(
			"h:1",
			probeOf({ reachable: true, imagePresent: false, socketPath: "/s" }),
			{},
		);

		expect(result.available).toBe(false);
		expect(result.reason).toContain("h:1");
		expect(result.reason).toContain("mise run harness:build");
	});

	it("skips, with the cause, when the check itself fails", async () => {
		const result = await checkHarnessAvailability(
			"h:1",
			async () => {
				throw new Error("probe broke");
			},
			{},
		);

		expect(result.available).toBe(false);
		expect(result.reason).toContain("probe broke");
	});
});
