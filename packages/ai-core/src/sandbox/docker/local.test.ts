import { describe, expect, it, vi } from "vitest";
import { createFakeClock } from "../../ports/clock";
import type { DockerEngine, DockerExecEngine } from "./engine";
import { createLocalDockerProvider, createLocalDockerWorkspaceProvider } from "./local";

function fakeEngine(): DockerEngine & { created: string[] } {
	const created: string[] = [];
	const unused = async () => {
		throw new Error("not used");
	};
	return {
		created,
		ping: async () => true,
		imageExists: async () => true,
		createContainer: async (spec) => {
			created.push(spec.Image);
			return "c0123456789ab";
		},
		putFile: async () => undefined,
		start: async () => undefined,
		wait: async () => 0,
		logs: async () => new Uint8Array(),
		remove: async () => undefined,
		...{ unused },
	};
}

/** What no local provider may be built on. */
const UNUSABLE = [
	["unreachable", { reachable: false, imagePresent: false }],
	[
		"marked unreachable even with an image and a path",
		{ reachable: false, imagePresent: true, socketPath: "/s" },
	],
	["reachable without a socket path", { reachable: true, imagePresent: true }],
	["reachable without the image", { reachable: true, imagePresent: false, socketPath: "/s" }],
] as const;

/** The fake engine with the calls a long-lived container needs; every command exits cleanly. */
function fakeExecEngine(): DockerExecEngine & { created: string[] } {
	return Object.assign(fakeEngine(), {
		execCreate: async () => "e1",
		execStart: async () => ({ stdout: "", stderr: "", warnings: [] }),
		execInspect: async () => ({ running: false, exitCode: 0 }),
		getArchive: async () => new Uint8Array(),
	});
}

describe("createLocalDockerProvider", () => {
	it("builds a Docker provider on the engine of the socket that answered", async () => {
		const engine = fakeEngine();
		const createEngine = vi.fn(() => engine);

		const provider = createLocalDockerProvider({
			environment: { reachable: true, imagePresent: true, socketPath: "/s/docker.sock" },
			image: "img:1",
			createEngine,
		});
		const session = await provider.create({ timeoutMs: 1000 });
		await session.runPython("print(1)", { timeoutMs: 1000 });

		expect(provider.kind).toBe("docker");
		expect(createEngine).toHaveBeenCalledWith("/s/docker.sock");
		expect(engine.created).toEqual(["img:1"]);
	});

	it.each(UNUSABLE)(
		"refuses an environment that is %s, before building an engine",
		(_label, environment) => {
			const createEngine = vi.fn(() => fakeEngine());

			expect(() =>
				createLocalDockerProvider({ environment, image: "img:1", createEngine }),
			).toThrow(expect.objectContaining({ code: "provider-unavailable" }));
			expect(createEngine).not.toHaveBeenCalled();
		},
	);

	it("passes the warning callback on to the provider", async () => {
		const engine = fakeEngine();
		engine.remove = async () => {
			throw new Error("cannot remove");
		};
		const onWarning = vi.fn();
		const provider = createLocalDockerProvider({
			environment: { reachable: true, imagePresent: true, socketPath: "/s/docker.sock" },
			image: "img:1",
			createEngine: () => engine,
			onWarning,
		});
		const session = await provider.create({ timeoutMs: 1000 });

		await session.runPython("print(1)", { timeoutMs: 1000 });

		expect(onWarning).toHaveBeenCalledTimes(1);
	});
});

describe("createLocalDockerWorkspaceProvider", () => {
	const environment = { reachable: true, imagePresent: true, socketPath: "/s/docker.sock" };

	it("runs the named image on the engine of the socket that answered", async () => {
		const engine = fakeExecEngine();
		const createEngine = vi.fn(() => engine);

		const provider = createLocalDockerWorkspaceProvider({
			environment,
			image: "harness:1",
			createEngine,
		});
		const session = await provider.create({ timeoutMs: 1000 });
		await session.close();

		expect(createEngine).toHaveBeenCalledWith("/s/docker.sock");
		expect(engine.created).toEqual(["harness:1"]);
	});

	it.each(UNUSABLE)(
		"refuses an environment that is %s, before building an engine",
		(_label, unusable) => {
			const createEngine = vi.fn(() => fakeExecEngine());

			expect(() =>
				createLocalDockerWorkspaceProvider({ environment: unusable, image: "img:1", createEngine }),
			).toThrow(
				expect.objectContaining({
					code: "provider-unavailable",
					message: expect.stringContaining("ハーネスの画像"),
				}),
			);
			expect(createEngine).not.toHaveBeenCalled();
		},
	);

	it("ends a workspace's lifetime by the given clock", async () => {
		const clock = createFakeClock();
		const provider = createLocalDockerWorkspaceProvider({
			environment,
			image: "img:1",
			clock,
			createEngine: fakeExecEngine,
		});
		const session = await provider.create({ timeoutMs: 1000 });

		clock.advanceBy(1000);

		await expect(session.exec(["true"], { cwd: "/work", timeoutMs: 10 })).rejects.toThrow(
			"有効期限が切れました",
		);
	});

	it("passes the warning callback on to the provider", async () => {
		const engine = fakeExecEngine();
		engine.remove = async () => {
			throw new Error("cannot remove");
		};
		const onWarning = vi.fn();
		const provider = createLocalDockerWorkspaceProvider({
			environment,
			image: "img:1",
			createEngine: () => engine,
			onWarning,
		});
		const session = await provider.create({ timeoutMs: 1000 });

		await session.close();

		expect(onWarning).toHaveBeenCalledTimes(1);
	});
});
