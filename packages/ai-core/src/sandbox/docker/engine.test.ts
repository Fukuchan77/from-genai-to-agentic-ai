import http from "node:http";
import { Duplex } from "node:stream";
import { describe, expect, it } from "vitest";
import { PlatformError } from "../../errors";
import {
	createDockerEngine,
	type DockerContainerSpec,
	type DockerExecEngine,
	type DockerExecSpec,
} from "./engine";
import { createFakeEngine, type FakeEngineHandler } from "./fake-socket";
import { createSingleFileTar, extractSingleFileFromTar } from "./tar";

const ID = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const EXEC_ID = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

const EXEC_SPEC: DockerExecSpec = {
	Cmd: ["node", "--test", "tests/a b; $(touch x).mjs"],
	WorkingDir: "/work/repo",
	Env: ["HOME=/work/home", "CI=1"],
	User: "10001:10001",
};

function frame(stream: number, payload: string | Uint8Array): Uint8Array {
	const body = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
	const out = new Uint8Array(8 + body.length);
	out[0] = stream;
	new DataView(out.buffer).setUint32(4, body.length, false);
	out.set(body, 8);
	return out;
}

function joinBytes(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

/**
 * An agent whose daemon answers like a hijacked exec stream: a head with neither a length nor
 * chunked framing, then the given pieces as separate writes (so the client sees them as separate
 * `data` events), then the end of the connection.
 */
function streamingAgent(pieces: readonly Uint8Array[], options: { keepOpen?: boolean } = {}) {
	class StreamingAgent extends http.Agent {
		override createConnection(): Duplex {
			let received = Buffer.alloc(0);
			let answered = false;
			const socket = new Duplex({
				read() {},
				write(chunk: Buffer, _encoding, callback) {
					received = Buffer.concat([received, chunk]);
					callback();
					if (answered || !received.includes("\r\n\r\n")) return;
					answered = true;
					socket.push(
						Buffer.from(
							"HTTP/1.1 200 OK\r\nContent-Type: application/vnd.docker.raw-stream\r\n\r\n",
						),
					);
					let index = 0;
					const next = () => {
						const piece = pieces[index];
						index += 1;
						if (piece === undefined) {
							if (!options.keepOpen) socket.push(null);
							return;
						}
						socket.push(Buffer.from(piece));
						setImmediate(next);
					};
					setImmediate(next);
				},
			});
			Object.assign(socket, {
				setTimeout: () => socket,
				setNoDelay: () => socket,
				setKeepAlive: () => socket,
				ref: () => socket,
				unref: () => socket,
			});
			return socket;
		}
	}
	return new StreamingAgent({ keepAlive: false });
}

function splitEvery(bytes: Uint8Array, size: number): Uint8Array[] {
	const parts: Uint8Array[] = [];
	for (let at = 0; at < bytes.length; at += size) parts.push(bytes.subarray(at, at + size));
	return parts;
}

const SPEC: DockerContainerSpec = {
	Image: "agentic-ai-sandbox:local",
	Cmd: ["python", "/work/code.py"],
	User: "10001:10001",
	WorkingDir: "/work",
	NetworkDisabled: true,
	HostConfig: {
		NetworkMode: "none",
		ReadonlyRootfs: true,
		Mounts: [{ Type: "volume", Target: "/work" }],
	},
};

function setup(
	handler: FakeEngineHandler,
	timeouts: { requestTimeoutMs?: number; quickTimeoutMs?: number } = {},
): {
	engine: DockerExecEngine;
	requests: ReturnType<typeof createFakeEngine>["requests"];
} {
	const fake = createFakeEngine(handler);
	return {
		engine: createDockerEngine({ socketPath: "/fake/docker.sock", agent: fake.agent, ...timeouts }),
		requests: fake.requests,
	};
}

const json = (status: number, value: unknown) => ({
	status,
	body: JSON.stringify(value),
	headers: { "Content-Type": "application/json" },
});

describe("createDockerEngine", () => {
	describe("ping", () => {
		it("is true when the daemon answers OK", async () => {
			const { engine, requests } = setup(() => ({ status: 200, body: "OK" }));

			expect(await engine.ping()).toBe(true);
			expect(requests[0]).toMatchObject({ method: "GET", path: "/_ping" });
		});

		it("is false, not an exception, when the daemon answers an error or the connection fails", async () => {
			expect(await setup(() => ({ status: 500 })).engine.ping()).toBe(false);
			expect(await setup(() => ({ status: 200, destroy: true })).engine.ping()).toBe(false);
		});
	});

	describe("imageExists", () => {
		it("asks for the image by name, keeping the tag and a registry path readable", async () => {
			const { engine, requests } = setup(() => json(200, {}));

			expect(await engine.imageExists("registry.example:5000/team/sandbox:1.2")).toBe(true);
			expect(requests[0]).toMatchObject({
				method: "GET",
				path: "/v1.44/images/registry.example:5000/team/sandbox:1.2/json",
			});
		});

		it("is false on 404 and fails on any other status", async () => {
			expect(
				await setup(() => json(404, { message: "No such image" })).engine.imageExists("a:b"),
			).toBe(false);
			await expect(
				setup(() => json(500, { message: "boom" })).engine.imageExists("a:b"),
			).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});

		it.each(["", "a b", "a?x=1", "a#b", "../x", "a\n"])(
			"rejects the image name %j without a request",
			async (name) => {
				const { engine, requests } = setup(() => json(200, {}));

				await expect(engine.imageExists(name)).rejects.toMatchObject({ code: "invalid-request" });
				expect(requests).toEqual([]);
			},
		);
	});

	describe("createContainer", () => {
		it("posts the spec as JSON and returns the id", async () => {
			const { engine, requests } = setup(() => json(201, { Id: ID, Warnings: [] }));

			expect(await engine.createContainer(SPEC)).toBe(ID);
			const request = requests[0];
			expect(request).toMatchObject({ method: "POST", path: "/v1.44/containers/create" });
			expect(request?.headers["content-type"]).toBe("application/json");
			expect(JSON.parse(request?.body.toString() ?? "")).toEqual(SPEC);
		});

		it("explains a missing image with the build task", async () => {
			const { engine } = setup(() =>
				json(404, { message: "No such image: agentic-ai-sandbox:local" }),
			);

			const error = await engine.createContainer(SPEC).catch((caught: unknown) => caught);

			expect(error).toBeInstanceOf(PlatformError);
			expect((error as PlatformError).code).toBe("provider-unavailable");
			expect((error as Error).message).toContain("mise run sandbox:build");
		});

		it.each([
			["a server error", () => json(500, { message: "boom" })],
			["a body without an id", () => json(201, {})],
			["a body that is not JSON", () => ({ status: 201, body: "not json" })],
			["a dropped connection", () => ({ status: 201, destroy: true })],
			["a 200 where 201 is expected", () => json(200, { Id: ID })],
			["an id that is not a container id", () => json(201, { Id: "../images/json" })],
		])("fails with provider-unavailable on %s", async (_label, handler) => {
			await expect(setup(handler).engine.createContainer(SPEC)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});
	});

	describe("putFile", () => {
		it("puts a one-file tar into the directory", async () => {
			const { engine, requests } = setup(() => ({ status: 200 }));
			const bytes = new TextEncoder().encode("a,b\n1,2\n");

			await engine.putFile(ID, "/work", "data.csv", bytes);

			const request = requests[0];
			expect(request).toMatchObject({
				method: "PUT",
				path: `/v1.44/containers/${ID}/archive?path=%2Fwork`,
			});
			expect(request?.headers["content-type"]).toBe("application/x-tar");
			expect(request?.headers["content-length"]).toBe(String(request?.body.length));
			expect(new Uint8Array(request?.body ?? [])).toEqual(createSingleFileTar("data.csv", bytes));
		});

		it("gives the file the owner the caller names", async () => {
			const { engine, requests } = setup(() => ({ status: 200 }));
			const bytes = new TextEncoder().encode("x");
			const owner = { uid: 10001, gid: 10001 };

			await engine.putFile(ID, "/work", "a.txt", bytes, owner);

			expect(new Uint8Array(requests[0]?.body ?? [])).toEqual(
				createSingleFileTar("a.txt", bytes, owner),
			);
		});

		it("fails with provider-unavailable when the daemon refuses (for example a read-only path)", async () => {
			const { engine } = setup(() =>
				json(403, { message: "container rootfs is marked read-only" }),
			);

			await expect(engine.putFile(ID, "/work", "a.csv", new Uint8Array())).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});

		it("rejects a file name the tar cannot hold, before any request", async () => {
			const { engine, requests } = setup(() => ({ status: 200 }));

			await expect(engine.putFile(ID, "/work", "a/b.csv", new Uint8Array())).rejects.toMatchObject({
				code: "invalid-request",
			});
			expect(requests).toEqual([]);
		});
	});

	describe("container ids", () => {
		it.each([
			"",
			"../images",
			"abc def",
			"ABCDEF0123456789",
			"g".repeat(64),
			"0123456789ab/../images",
		])("rejects the id %j before any request", async (id) => {
			const { engine, requests } = setup(() => ({ status: 204 }));

			await expect(engine.start(id)).rejects.toMatchObject({ code: "invalid-request" });
			await expect(engine.remove(id)).rejects.toMatchObject({ code: "invalid-request" });
			expect(requests).toEqual([]);
		});
	});

	describe("start", () => {
		it.each([204, 304])("succeeds on %i", async (status) => {
			const { engine, requests } = setup(() => ({ status }));

			await engine.start(ID);

			expect(requests[0]).toMatchObject({ method: "POST", path: `/v1.44/containers/${ID}/start` });
		});

		it("fails on 404 and 500", async () => {
			await expect(setup(() => ({ status: 404 })).engine.start(ID)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
			await expect(setup(() => ({ status: 500 })).engine.start(ID)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});
	});

	describe("wait", () => {
		it("returns the exit code", async () => {
			const { engine, requests } = setup(() => json(200, { StatusCode: 3 }));

			expect(await engine.wait(ID)).toBe(3);
			expect(requests[0]).toMatchObject({
				method: "POST",
				path: `/v1.44/containers/${ID}/wait?condition=not-running`,
			});
		});

		it("fails on a body without a status code", async () => {
			await expect(setup(() => json(200, {})).engine.wait(ID)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});

		it("stops waiting and rejects with the reason when the signal aborts", async () => {
			const { engine } = setup(() => ({ status: 200, hang: true }));
			const controller = new AbortController();
			const pending = engine.wait(ID, { signal: controller.signal });
			const outcome = pending.catch((error: unknown) => error);

			controller.abort(new Error("timed out"));

			expect(((await outcome) as Error).message).toBe("timed out");
		});

		it("rejects at once when the signal is already aborted", async () => {
			const { engine, requests } = setup(() => json(200, { StatusCode: 0 }));
			const controller = new AbortController();
			controller.abort(new Error("already"));

			await expect(engine.wait(ID, { signal: controller.signal })).rejects.toThrow("already");
			expect(requests).toEqual([]);
		});
	});

	describe("logs", () => {
		it("returns the raw multiplexed bytes of stdout and stderr", async () => {
			const bytes = new Uint8Array([1, 0, 0, 0, 0, 0, 0, 2, 104, 105]);
			const { engine, requests } = setup(() => ({ status: 200, body: bytes }));

			expect(await engine.logs(ID)).toEqual(bytes);
			expect(requests[0]).toMatchObject({
				method: "GET",
				path: `/v1.44/containers/${ID}/logs?stdout=1&stderr=1`,
			});
		});

		it("stops reading at the byte limit", async () => {
			const { engine } = setup(() => ({ status: 200, body: new Uint8Array(100).fill(7) }));

			const result = await engine.logs(ID, { maxBytes: 10 });

			expect(result.length).toBe(10);
		});

		it("stops reading a stream that never ends once the limit is reached", async () => {
			const { engine } = setup(() => ({
				status: 200,
				body: new Uint8Array(100).fill(7),
				hang: true,
			}));

			const result = await engine.logs(ID, { maxBytes: 10 });

			expect(result.length).toBe(10);
		});

		it("fails on a non-200 answer", async () => {
			await expect(setup(() => ({ status: 404 })).engine.logs(ID)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});
	});

	describe("remove", () => {
		it("force-deletes the container together with its anonymous volumes", async () => {
			const { engine, requests } = setup(() => ({ status: 204 }));

			await engine.remove(ID);

			expect(requests[0]).toMatchObject({
				method: "DELETE",
				path: `/v1.44/containers/${ID}?force=1&v=1`,
			});
		});

		it("treats a container that is already gone (404) as removed", async () => {
			await expect(setup(() => ({ status: 404 })).engine.remove(ID)).resolves.toBeUndefined();
		});

		it("fails on other errors", async () => {
			await expect(setup(() => ({ status: 500 })).engine.remove(ID)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});
	});

	describe("execCreate", () => {
		it("posts the argv as Cmd, untouched, with the working directory, environment and user", async () => {
			const { engine, requests } = setup(() => json(201, { Id: EXEC_ID }));

			expect(await engine.execCreate(ID, EXEC_SPEC)).toBe(EXEC_ID);

			const request = requests[0];
			expect(request).toMatchObject({ method: "POST", path: `/v1.44/containers/${ID}/exec` });
			expect(request?.headers["content-type"]).toBe("application/json");
			expect(JSON.parse(request?.body.toString() ?? "")).toEqual({
				AttachStdin: false,
				AttachStdout: true,
				AttachStderr: true,
				Tty: false,
				Cmd: ["node", "--test", "tests/a b; $(touch x).mjs"],
				WorkingDir: "/work/repo",
				Env: ["HOME=/work/home", "CI=1"],
				User: "10001:10001",
			});
		});

		it("leaves Env and User out of the body when they are not given", async () => {
			const { engine, requests } = setup(() => json(201, { Id: EXEC_ID }));

			await engine.execCreate(ID, { Cmd: ["git", "status"], WorkingDir: "/work" });

			const body = JSON.parse(requests[0]?.body.toString() ?? "") as Record<string, unknown>;
			expect(body).not.toHaveProperty("Env");
			expect(body).not.toHaveProperty("User");
			expect(body.Cmd).toEqual(["git", "status"]);
		});

		it.each([
			["an empty argv", { Cmd: [], WorkingDir: "/work" }],
			["an empty program name", { Cmd: ["", "x"], WorkingDir: "/work" }],
			["an empty working directory", { Cmd: ["ls"], WorkingDir: "" }],
		])("rejects %s before any request", async (_label, spec) => {
			const { engine, requests } = setup(() => json(201, { Id: EXEC_ID }));

			await expect(engine.execCreate(ID, spec)).rejects.toMatchObject({ code: "invalid-request" });
			expect(requests).toEqual([]);
		});

		it("rejects a container id that is not an id before any request", async () => {
			const { engine, requests } = setup(() => json(201, { Id: EXEC_ID }));

			await expect(engine.execCreate("../images", EXEC_SPEC)).rejects.toMatchObject({
				code: "invalid-request",
			});
			expect(requests).toEqual([]);
		});

		it.each([
			["no such container", () => json(404, { message: "No such container" })],
			["a paused container", () => json(409, { message: "Container is paused" })],
			["a server error", () => json(500, { message: "boom" })],
			["a 200 where 201 is expected", () => json(200, { Id: EXEC_ID })],
			["a body without an id", () => json(201, {})],
			["an id that is not an exec id", () => json(201, { Id: "../images/json" })],
			["a body that is not JSON", () => ({ status: 201, body: "no" })],
			["a dropped connection", () => ({ status: 201, destroy: true })],
		])("fails with provider-unavailable on %s", async (_label, handler) => {
			await expect(setup(handler).engine.execCreate(ID, EXEC_SPEC)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});

		it("keeps the daemon's status but not its text", async () => {
			const { engine } = setup(() => json(404, { message: "no such path /Users/secret/dir" }));

			const error = (await engine
				.execCreate(ID, EXEC_SPEC)
				.catch((caught: unknown) => caught)) as PlatformError;

			expect(error.details).toMatchObject({ operation: "exec-create", status: 404 });
			expect(error.message).not.toContain("/Users/secret");
			expect(JSON.stringify(error.details)).not.toContain("/Users/secret");
		});
	});

	describe("execStart", () => {
		const STDOUT = 1;
		const STDERR = 2;

		it("starts the exec attached and not detached, and splits stdout from stderr", async () => {
			const stream = joinBytes(
				frame(STDOUT, "out1\n"),
				frame(STDERR, "err\n"),
				frame(STDOUT, "out2\n"),
			);
			const { engine, requests } = setup(() => ({ status: 200, body: stream }));

			const output = await engine.execStart(EXEC_ID);

			expect(output).toEqual({ stdout: "out1\nout2\n", stderr: "err\n", warnings: [] });
			const request = requests[0];
			expect(request).toMatchObject({ method: "POST", path: `/v1.44/exec/${EXEC_ID}/start` });
			expect(request?.headers["content-type"]).toBe("application/json");
			expect(JSON.parse(request?.body.toString() ?? "")).toEqual({ Detach: false, Tty: false });
		});

		it("returns empty output for a command that printed nothing", async () => {
			const { engine } = setup(() => ({ status: 200, body: "" }));

			expect(await engine.execStart(EXEC_ID)).toEqual({ stdout: "", stderr: "", warnings: [] });
		});

		it.each([
			["a header cut after 3 bytes", 3],
			["every byte on its own", 1],
			["a payload cut in the middle", 11],
			["blocks of 5 bytes", 5],
			["blocks of 8 bytes", 8],
		])("reads the same output when the stream arrives in pieces: %s", async (_label, size) => {
			const stream = joinBytes(
				frame(STDOUT, new TextEncoder().encode("売上\n")),
				frame(STDERR, "warning: x\n"),
				frame(STDOUT, "done\n"),
			);
			const engine = createDockerEngine({
				socketPath: "/fake/docker.sock",
				agent: streamingAgent(splitEvery(stream, size)),
			});

			expect(await engine.execStart(EXEC_ID)).toEqual({
				stdout: "売上\ndone\n",
				stderr: "warning: x\n",
				warnings: [],
			});
		});

		it("returns what was read, with a warning, when the stream ends inside a frame", async () => {
			const stream = joinBytes(
				frame(STDOUT, "complete\n"),
				frame(STDOUT, "cut off here").subarray(0, 14),
			);
			const engine = createDockerEngine({
				socketPath: "/fake/docker.sock",
				agent: streamingAgent(splitEvery(stream, 4)),
			});

			const output = await engine.execStart(EXEC_ID);

			// 14 bytes are 8 of header and 6 of payload.
			expect(output.stdout).toBe("complete\ncut of");
			expect(output.warnings).not.toEqual([]);
		});

		it("cuts the output at maxBytes, with a warning, even at a frame boundary", async () => {
			const first = frame(STDOUT, "0123456789");
			const stream = joinBytes(first, frame(STDOUT, "more output"));
			const { engine } = setup(() => ({ status: 200, body: stream }));

			const output = await engine.execStart(EXEC_ID, { maxBytes: first.length });

			expect(output.stdout).toBe("0123456789");
			expect(output.warnings).toEqual([expect.stringContaining("上限")]);
		});

		it("keeps all of an output that is exactly maxBytes long, without a warning", async () => {
			const stream = frame(STDOUT, "0123456789");
			const { engine } = setup(() => ({ status: 200, body: stream }));

			expect(await engine.execStart(EXEC_ID, { maxBytes: stream.length })).toEqual({
				stdout: "0123456789",
				stderr: "",
				warnings: [],
			});
		});

		it("stops reading an endless stream once maxBytes is exceeded", async () => {
			const engine = createDockerEngine({
				socketPath: "/fake/docker.sock",
				agent: streamingAgent([frame(STDOUT, "x".repeat(100))], { keepOpen: true }),
			});

			const output = await engine.execStart(EXEC_ID, { maxBytes: 50 });

			expect(output.stdout.length).toBe(42);
			expect(output.warnings).not.toEqual([]);
		});

		it("stops waiting and rejects with the reason when the signal aborts", async () => {
			const engine = createDockerEngine({
				socketPath: "/fake/docker.sock",
				agent: streamingAgent([frame(STDOUT, "started\n")], { keepOpen: true }),
			});
			const controller = new AbortController();
			const outcome = engine
				.execStart(EXEC_ID, { signal: controller.signal })
				.catch((error: unknown) => error);

			await new Promise((resolve) => setTimeout(resolve, 30));
			controller.abort(new Error("command timed out"));

			expect(((await outcome) as Error).message).toBe("command timed out");
		});

		it("rejects at once when the signal is already aborted", async () => {
			const { engine, requests } = setup(() => ({ status: 200, body: "" }));
			const controller = new AbortController();
			controller.abort(new Error("already"));

			await expect(engine.execStart(EXEC_ID, { signal: controller.signal })).rejects.toThrow(
				"already",
			);
			expect(requests).toEqual([]);
		});

		it.each([
			["no such exec", 404],
			["a stopped container", 409],
			["a server error", 500],
		])(
			"fails with provider-unavailable and does not read the error body as output: %s",
			async (_label, status) => {
				const { engine } = setup(() => json(status, { message: "failed at /Users/secret/dir" }));

				const error = (await engine
					.execStart(EXEC_ID)
					.catch((caught: unknown) => caught)) as PlatformError;

				expect(error.code).toBe("provider-unavailable");
				expect(error.details).toMatchObject({ operation: "exec-start", status });
				expect(error.message).not.toContain("/Users/secret");
			},
		);

		it("fails with provider-unavailable when the connection drops before an answer", async () => {
			const { engine } = setup(() => ({ status: 200, destroy: true }));

			await expect(engine.execStart(EXEC_ID)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});

		it("rejects an exec id that is not an id before any request", async () => {
			const { engine, requests } = setup(() => ({ status: 200 }));

			await expect(engine.execStart("../x")).rejects.toMatchObject({ code: "invalid-request" });
			expect(requests).toEqual([]);
		});
	});

	describe("execInspect", () => {
		it("returns the exit code of a finished command", async () => {
			const { engine, requests } = setup(() => json(200, { Running: false, ExitCode: 3 }));

			expect(await engine.execInspect(EXEC_ID)).toEqual({ running: false, exitCode: 3 });
			expect(requests[0]).toMatchObject({ method: "GET", path: `/v1.44/exec/${EXEC_ID}/json` });
		});

		it("returns exit code 0 as 0, not as missing", async () => {
			const { engine } = setup(() => json(200, { Running: false, ExitCode: 0 }));

			expect(await engine.execInspect(EXEC_ID)).toEqual({ running: false, exitCode: 0 });
		});

		it("reports a command that is still running without an exit code", async () => {
			const { engine } = setup(() => json(200, { Running: true, ExitCode: null }));

			expect(await engine.execInspect(EXEC_ID)).toEqual({ running: true, exitCode: undefined });
		});

		it.each([
			["a finished command without an exit code", { Running: false, ExitCode: null }],
			["an exit code that is not an integer", { Running: false, ExitCode: "3" }],
			["a fractional exit code", { Running: false, ExitCode: 1.5 }],
			["a body without Running", { ExitCode: 0 }],
			["a body that is not an object", "oops"],
		])("fails with provider-unavailable on %s", async (_label, body) => {
			const { engine } = setup(() => json(200, body));

			await expect(engine.execInspect(EXEC_ID)).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});

		it.each([404, 500])("fails with provider-unavailable on status %i", async (status) => {
			const { engine } = setup(() => json(status, { message: "x" }));

			await expect(engine.execInspect(EXEC_ID)).rejects.toMatchObject({
				code: "provider-unavailable",
				details: { status },
			});
		});

		it("rejects an exec id that is not an id before any request", async () => {
			const { engine, requests } = setup(() => json(200, {}));

			await expect(engine.execInspect("a/b")).rejects.toMatchObject({ code: "invalid-request" });
			expect(requests).toEqual([]);
		});
	});

	describe("getArchive", () => {
		it("asks for the path as a tar and returns the bytes as sent", async () => {
			const tar = createSingleFileTar("repo.bundle", new TextEncoder().encode("bundle bytes"));
			const { engine, requests } = setup(() => ({ status: 200, body: tar }));

			const bytes = await engine.getArchive(ID, "/work/repo.bundle");

			expect(bytes).toEqual(tar);
			expect(requests[0]).toMatchObject({
				method: "GET",
				path: `/v1.44/containers/${ID}/archive?path=%2Fwork%2Frepo.bundle`,
			});
			expect(extractSingleFileFromTar(bytes, "repo.bundle")).toEqual(
				new TextEncoder().encode("bundle bytes"),
			);
		});

		it("encodes a path with characters that would change the query", async () => {
			const { engine, requests } = setup(() => ({ status: 200, body: "" }));

			await engine.getArchive(ID, "/work/a&b=c d#e.bundle");

			expect(requests[0]?.path).toBe(
				`/v1.44/containers/${ID}/archive?path=%2Fwork%2Fa%26b%3Dc%20d%23e.bundle`,
			);
		});

		it.each([
			["a missing path", 404],
			["a bad parameter", 400],
			["a server error", 500],
		])("fails with provider-unavailable and the status on %s", async (_label, status) => {
			const { engine } = setup(() => json(status, { message: "no such file /Users/secret/x" }));

			const error = (await engine
				.getArchive(ID, "/work/x")
				.catch((caught: unknown) => caught)) as PlatformError;

			expect(error.code).toBe("provider-unavailable");
			expect(error.details).toMatchObject({ operation: "get-archive", status });
			expect(error.message).not.toContain("/Users/secret");
		});

		it("fails with provider-unavailable when the connection drops", async () => {
			const { engine } = setup(() => ({ status: 200, destroy: true }));

			await expect(engine.getArchive(ID, "/work/x")).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});

		it("accepts an archive of exactly maxBytes and refuses a larger one instead of cutting it", async () => {
			const { engine } = setup(() => ({ status: 200, body: new Uint8Array(100).fill(7) }));

			expect((await engine.getArchive(ID, "/work/x", { maxBytes: 100 })).length).toBe(100);
			await expect(engine.getArchive(ID, "/work/x", { maxBytes: 99 })).rejects.toMatchObject({
				code: "output-invalid",
			});
		});

		it("stops reading a stream that never ends once maxBytes is exceeded", async () => {
			const { engine } = setup(() => ({
				status: 200,
				body: new Uint8Array(100).fill(7),
				hang: true,
			}));

			await expect(engine.getArchive(ID, "/work/x", { maxBytes: 10 })).rejects.toMatchObject({
				code: "output-invalid",
			});
		});

		it("rejects with the reason when the signal aborts", async () => {
			const { engine } = setup(() => ({ status: 200, hang: true, body: "partial" }));
			const controller = new AbortController();
			const outcome = engine
				.getArchive(ID, "/work/x", { signal: controller.signal })
				.catch((error: unknown) => error);

			await new Promise((resolve) => setTimeout(resolve, 30));
			controller.abort(new Error("cancelled"));

			expect(((await outcome) as Error).message).toBe("cancelled");
		});

		it.each([
			["a relative path", "work/x"],
			["an empty path", ""],
			["a path with a NUL byte", "/work/a\0b"],
		])("rejects %s before any request", async (_label, path) => {
			const { engine, requests } = setup(() => ({ status: 200 }));

			await expect(engine.getArchive(ID, path)).rejects.toMatchObject({ code: "invalid-request" });
			expect(requests).toEqual([]);
		});

		it("rejects a container id that is not an id before any request", async () => {
			const { engine, requests } = setup(() => ({ status: 200 }));

			await expect(engine.getArchive("../x", "/work/x")).rejects.toMatchObject({
				code: "invalid-request",
			});
			expect(requests).toEqual([]);
		});
	});

	describe("a daemon that never answers", () => {
		const silentDaemon = () => ({ status: 200, silent: true });
		const FAST = { requestTimeoutMs: 60, quickTimeoutMs: 60 };

		it("lets ping give up and report false, so a hung daemon is simply not there", async () => {
			expect(await setup(silentDaemon, FAST).engine.ping()).toBe(false);
		});

		it.each([
			["imageExists", (engine: DockerExecEngine) => engine.imageExists("a:b")],
			["createContainer", (engine: DockerExecEngine) => engine.createContainer(SPEC)],
			[
				"putFile",
				(engine: DockerExecEngine) => engine.putFile(ID, "/work", "a.csv", new Uint8Array()),
			],
			["start", (engine: DockerExecEngine) => engine.start(ID)],
			["logs", (engine: DockerExecEngine) => engine.logs(ID)],
			["remove", (engine: DockerExecEngine) => engine.remove(ID)],
			["execCreate", (engine: DockerExecEngine) => engine.execCreate(ID, EXEC_SPEC)],
			["execInspect", (engine: DockerExecEngine) => engine.execInspect(EXEC_ID)],
			["getArchive", (engine: DockerExecEngine) => engine.getArchive(ID, "/work/x")],
		])("fails %s with provider-unavailable instead of waiting forever", async (_name, call) => {
			const failure = await call(setup(silentDaemon, FAST).engine).catch((error: unknown) => error);

			expect(failure).toMatchObject({ code: "provider-unavailable" });
		});

		it("also gives up on a response that starts and then stops", async () => {
			const { engine } = setup(() => ({ status: 200, hang: true, body: "partial" }), FAST);

			await expect(engine.logs(ID, { maxBytes: 1_000_000 })).rejects.toMatchObject({
				code: "provider-unavailable",
			});
		});

		it("does not time wait out: it ends only by the container or by its own signal", async () => {
			const { engine } = setup(() => ({ status: 200, hang: true }), FAST);
			const controller = new AbortController();
			const waiting = engine
				.wait(ID, { signal: controller.signal })
				.catch((error: unknown) => error);

			await new Promise((resolve) => setTimeout(resolve, 200));
			controller.abort(new Error("deadline"));

			expect(((await waiting) as Error).message).toBe("deadline");
		});

		it("does not time execStart out: it ends only by the command or by its own signal", async () => {
			const { engine } = setup(() => ({ status: 200, hang: true }), FAST);
			const controller = new AbortController();
			const running = engine
				.execStart(EXEC_ID, { signal: controller.signal })
				.catch((error: unknown) => error);

			await new Promise((resolve) => setTimeout(resolve, 200));
			controller.abort(new Error("deadline"));

			expect(((await running) as Error).message).toBe("deadline");
		});

		it("keeps the longer limit for the calls that move data and the shorter one for the quick checks", async () => {
			// ping and imageExists give up at quickTimeoutMs; createContainer is still waiting then.
			const slow = setup(silentDaemon, { requestTimeoutMs: 400, quickTimeoutMs: 40 });
			const started = Date.now();

			await slow.engine.ping();
			const quick = Date.now() - started;
			const create = slow.engine.createContainer(SPEC).catch(() => Date.now() - started);

			expect(quick).toBeLessThan(300);
			expect(await create).toBeGreaterThanOrEqual(300);
		});
	});

	it("does not put the daemon's error text in the learner-facing message", async () => {
		const { engine } = setup(() => json(500, { message: "internal path /Users/secret/dir" }));

		const error = await engine.start(ID).catch((caught: unknown) => caught);

		expect((error as Error).message).not.toContain("/Users/secret");
		expect(JSON.stringify((error as PlatformError).details)).not.toContain("/Users/secret");
	});

	it("does not put a connection error's text or the socket path in the message", async () => {
		const { engine } = setup(() => ({ status: 200, destroy: true }));

		const error = await engine.start(ID).catch((caught: unknown) => caught);

		expect((error as PlatformError).code).toBe("provider-unavailable");
		expect((error as Error).message).not.toContain("connection reset");
		expect((error as Error).message).not.toContain("/fake/docker.sock");
	});
});
