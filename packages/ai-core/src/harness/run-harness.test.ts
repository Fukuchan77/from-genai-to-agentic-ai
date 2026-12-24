import { createHash } from "node:crypto";
import {
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { propagation } from "@opentelemetry/api";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-node";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoopLimits } from "../agents";
import { PlatformError } from "../errors";
import { defineScenario, type ScenarioToolCall, type ScenarioTurn } from "../mock/scenario";
import { createScenarioModel } from "../mock/scenario-model";
import { MODEL_CATALOG } from "../models/catalog";
import type { ModelEntry } from "../models/types";
import { startTracing, type TracingHandle } from "../observability/tracing";
import { createFakeClock } from "../ports/clock";
import type { WorkspaceSandboxProvider, WorkspaceSession } from "../ports/workspace-sandbox";
import {
	createFakeWorkspaceSandbox,
	type FakeWorkspaceProvider,
	type FakeWorkspaceScript,
} from "../sandbox/fake-workspace";
import { selectWorkspaceSandbox } from "../sandbox/select-workspace";
import {
	type HarnessEvent,
	harnessRunArgsSchema,
	type RunHarnessParams,
	runHarness,
} from "./run-harness";

/** A tool the gate is made to deny, and what the runs bound to the gate were called. */
const gateProbe = vi.hoisted(() => ({
	deny: undefined as string | undefined,
	runIds: [] as string[],
}));
vi.mock("../safety/approval-gate", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../safety/approval-gate")>();
	return {
		...actual,
		createApprovalGate: (deps: Parameters<typeof actual.createApprovalGate>[0]) => {
			const gate = actual.createApprovalGate(deps);
			return {
				...gate,
				bind: (run: Parameters<typeof gate.bind>[0]) => {
					gateProbe.runIds.push(run.runId);
					const binding = gate.bind(run);
					return {
						...binding,
						policy: (toolName: string, input: unknown) =>
							toolName === gateProbe.deny
								? ({ type: "denied", reason: "denied by the test" } as const)
								: binding.policy(toolName, input),
					};
				},
			};
		},
	};
});

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes);

const LIMITS: LoopLimits = {
	maxSteps: 10,
	maxTotalTokens: 50_000,
	maxDurationMs: 60_000,
	toolTimeoutMs: 15_000,
};

const entryOf = (wanted: (entry: ModelEntry) => boolean): ModelEntry => {
	const found = (Object.values(MODEL_CATALOG) as ModelEntry[]).find(wanted);
	if (found === undefined) throw new Error("no such catalog entry");
	return found;
};
const HOSTED_ENTRY = entryOf((entry) => entry.provider !== "ollama");
const OLLAMA_ENTRY = entryOf((entry) => entry.provider === "ollama");

const REQUIREMENTS = "数値を足し算と引き算できる小さなモジュールを作る。";
const FEATURE_IDS = ["add", "sub"] as const;
const featureList = JSON.stringify({
	features: FEATURE_IDS.map((id) => ({
		id,
		description: `機能 ${id}`,
		verify: `tests/${id}.test.mjs`,
		passes: false,
	})),
});
const testFor = (id: string): string => `// verification test of ${id}\n`;
const INITIALIZER_FILES: Readonly<Record<string, string>> = {
	"feature_list.json": featureList,
	"tests/add.test.mjs": testFor("add"),
	"tests/sub.test.mjs": testFor("sub"),
	"progress.md": "# Progress log\n\n準備しました。\n",
};
const HOST_PATHS = ["feature_list.json", "progress.md", "tests/add.test.mjs", "tests/sub.test.mjs"];

const writeCall = (path: string, content: string): ScenarioToolCall => ({
	toolName: "writeFile",
	input: { path, content },
});
const commandCall = (...argv: string[]): ScenarioToolCall => ({
	toolName: "runCommand",
	input: { argv },
});
const markCall = (featureId: string): ScenarioToolCall => ({
	toolName: "markFeaturePassing",
	input: { featureId },
});
const implement = (id: string): ScenarioToolCall[] => [
	writeCall(`src/${id}.mjs`, "export {};\n"),
	markCall(id),
];
/** A session that implements `sub` and damages the already passing `add` on the way. */
const BREAKS_ADD: ScenarioToolCall[] = [writeCall("src/add.mjs", "broken\n"), ...implement("sub")];

function scenarioModel(id: string, turns: ScenarioTurn[]): MockLanguageModelV4 {
	return createScenarioModel({ purpose: "chat", scenarios: [defineScenario({ id, turns })] });
}

function initializerModel(files = INITIALIZER_FILES, before: ScenarioToolCall[] = []) {
	const toolCalls = [
		...Object.entries(files).map(([path, content]) => writeCall(path, content)),
		...before,
	];
	return scenarioModel("harness/run-initializer", [
		{ match: { stepIndex: 0 }, respond: { toolCalls } },
		{ match: { stepIndex: 1 }, respond: { text: "作成しました。" } },
	]);
}

/** A model that, in each session, makes the calls of the first feature still open. */
function workerModel(
	calls: Partial<Record<(typeof FEATURE_IDS)[number], ScenarioToolCall[]>> = {
		add: implement("add"),
		sub: implement("sub"),
	},
): MockLanguageModelV4 {
	const turns: ScenarioTurn[] = FEATURE_IDS.flatMap((id) => {
		const toolCalls = calls[id];
		if (toolCalls === undefined) return [];
		const open = `"verify":"tests/${id}.test.mjs","passes":false`;
		return [{ match: { lastUserTextIncludes: open, stepIndex: 0 }, respond: { toolCalls } }];
	});
	turns.push({ match: { stepIndex: 0 }, respond: { text: "何もしません。" } });
	turns.push({ match: { stepIndex: 1 }, respond: { text: "終わります。" } });
	return scenarioModel("harness/run-worker", turns);
}

/** A test passes when its feature is implemented and not broken. */
const works = (source: Uint8Array | undefined): boolean =>
	source !== undefined && !decode(source).includes("broken");
const VERIFY: NonNullable<FakeWorkspaceScript["verify"]> = ({ featureId, file }) => ({
	kind: works(file(`src/${featureId}.mjs`)) ? "pass" : "fail",
});
/** The exported file lists the commits, so a test can tell which history went out. */
const BUNDLE: NonNullable<FakeWorkspaceScript["bundle"]> = ({ commits }) =>
	encode(JSON.stringify(commits));

/** The fake session with some calls replaced. */
function patched(session: WorkspaceSession, patch: Partial<WorkspaceSession>): WorkspaceSession {
	return {
		exec: (argv, options) => session.exec(argv, options),
		writeFile: (path, bytes) => session.writeFile(path, bytes),
		readFile: (path) => session.readFile(path),
		exportFile: (path) => session.exportFile(path),
		close: () => session.close(),
		...patch,
	};
}

/** The container workspace takes only absolute paths below `/work/`; the fake alone would not. */
function strict(session: WorkspaceSession): WorkspaceSession {
	const check = (path: string): string => {
		if (!path.startsWith("/work/")) throw new Error(`refused: ${path}`);
		return path;
	};
	return patched(session, {
		writeFile: async (path, bytes) => session.writeFile(check(path), bytes),
		readFile: async (path) => session.readFile(check(path)),
		exportFile: async (path) => session.exportFile(check(path)),
	});
}

/** The check clones the bundle once for each passing feature. */
const CLONE = /^\/work\/repository-\d+$/;
const answer = (exitCode: number, stdout = "") => ({
	exitCode,
	stdout,
	stderr: "",
	timedOut: false,
});

/**
 * Adds what the fake lacks. In the first workspace it follows what each commit holds; `commit` may
 * change that, as a repository setting can. In every later one it answers the check of a bundle:
 * `git clone` gives the files committed when exactly those bytes were bundled, and a test there
 * sees only that workspace's own files.
 */
function cloning(
	fake: () => FakeWorkspaceProvider,
	hooks: {
		readonly commit?: ((files: Map<string, Uint8Array>) => void) | undefined;
		readonly inClone?: ((test: string) => void) | undefined;
	} = {},
) {
	let index = new Map<string, Uint8Array>();
	let head = new Map<string, Uint8Array>();
	const bundled = new Map<string, Map<string, Uint8Array>>();

	const working = (session: WorkspaceSession): WorkspaceSession["exec"] => {
		return async (argv, options) => {
			const run = await session.exec(argv, options);
			if (argv[0] !== "git" || run.exitCode !== 0) return run;
			const files = sessionOf(fake()).files;
			if (argv.includes("add")) {
				const paths = argv.includes("-A") ? [...files.keys()] : argv.slice(3);
				for (const path of paths) {
					if (!path.startsWith(".git/")) index.set(path, files.get(path) as Uint8Array);
				}
			}
			if (argv.includes("commit")) {
				head = new Map(index);
				hooks.commit?.(head);
				index = new Map(head);
			}
			if (argv.includes("bundle")) {
				const file = (argv[argv.indexOf("create") + 1] as string).slice("/work/".length);
				bundled.set(decode(files.get(file)), new Map(head));
			}
			return run;
		};
	};

	const checking = (session: WorkspaceSession): WorkspaceSession["exec"] => {
		const files = () => fake().sessions.at(-1)?.files ?? new Map<string, Uint8Array>();
		return async (argv, options) => {
			const inside = (path: string) => files().get(`${options.cwd.slice("/work/".length)}/${path}`);
			if (argv[0] === "sh") {
				const parts = argv.slice(5).map((path) => files().get(path) as Uint8Array);
				await session.writeFile(`/work/${argv[4]}`, new Uint8Array(Buffer.concat(parts)));
				return answer(0);
			}
			if (argv[0] === "git" && argv[1] === "clone") {
				const held = bundled.get(decode(files().get(argv[3] as string)));
				if (held === undefined) return answer(128);
				for (const [path, bytes] of held) await session.writeFile(`${argv[4]}/${path}`, bytes);
				return answer(0);
			}
			if (!CLONE.test(options.cwd)) return answer(127);
			if (argv[0] === "sha256sum") {
				const lines = argv.slice(2).flatMap((path) => {
					const bytes = inside(path);
					if (bytes === undefined) return [];
					return [`${createHash("sha256").update(bytes).digest("hex")}  ${path}\n`];
				});
				return answer(lines.length === argv.length - 2 ? 0 : 1, lines.join(""));
			}
			const test = argv[2] as string;
			hooks.inClone?.(test);
			return answer(works(inside(`src/${basename(test, ".test.mjs")}.mjs`)) ? 0 : 1);
		};
	};

	return (session: WorkspaceSession): WorkspaceSession =>
		patched(session, {
			exec: fake().sessions.length === 1 ? working(session) : checking(session),
		});
}

let root: string;
let exportDir: string;

beforeAll(async () => {
	// realpath: a link anywhere on the export path is refused, and macOS links its temporary root.
	root = await realpath(await mkdtemp(join(tmpdir(), "harness-run-")));
});

afterAll(async () => {
	await rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
	exportDir = await mkdtemp(join(root, "out-"));
	gateProbe.deny = undefined;
	gateProbe.runIds = [];
});

interface Setup {
	readonly initializer?: MockLanguageModelV4;
	readonly worker?: MockLanguageModelV4;
	readonly maxSessions?: number;
	/** Changes what each commit takes in, as a filter or an ignore rule in the repository can. */
	readonly commit?: (files: Map<string, Uint8Array>) => void;
	readonly bundle?: typeof BUNDLE;
	/** Called before each test run on a clone of the bundle. */
	readonly inClone?: (test: string) => void;
	/** Changes the session the harness gets. */
	readonly wrap?: (session: WorkspaceSession) => WorkspaceSession;
}

interface Fixture {
	readonly params: RunHarnessParams;
	readonly fake: FakeWorkspaceProvider;
	readonly events: HarnessEvent[];
	readonly created: Parameters<WorkspaceSandboxProvider["create"]>[0][];
}

function fixture(setup: Setup = {}): Fixture {
	const fake = createFakeWorkspaceSandbox({ verify: VERIFY, bundle: setup.bundle ?? BUNDLE });
	const events: HarnessEvent[] = [];
	const created: Fixture["created"] = [];
	const withClones = cloning(() => fake, setup);
	const provider: WorkspaceSandboxProvider = {
		async create(options) {
			created.push(options);
			const session = withClones(strict(await fake.create(options)));
			return setup.wrap === undefined ? session : setup.wrap(session);
		},
	};
	const params: RunHarnessParams = {
		requirements: REQUIREMENTS,
		exportDir,
		selection: selectWorkspaceSandbox({ reachable: true, imagePresent: true }),
		provider,
		models: {
			initializer: setup.initializer ?? initializerModel(),
			worker: setup.worker ?? workerModel(),
		},
		entry: HOSTED_ENTRY,
		limits: { session: LIMITS, maxSessions: setup.maxSessions ?? 5, verifyTimeoutMs: 7_000 },
		clock: createFakeClock(Date.UTC(2026, 11, 24, 12, 0, 0, 123)),
		signal: new AbortController().signal,
		onEvent: (event) => events.push(event),
	};
	return { params, fake, events, created };
}

const sessionOf = (fake: FakeWorkspaceProvider) => {
	const record = fake.sessions[0];
	if (record === undefined) throw new Error("no workspace was created");
	return record;
};
const executed = (fake: FakeWorkspaceProvider): string[] =>
	sessionOf(fake).history.flatMap((event) => (event.kind === "exec" ? [event.argv.join(" ")] : []));
const workspaceText = (fake: FakeWorkspaceProvider, path: string): string =>
	decode(sessionOf(fake).files.get(path));
const exportsOf = (fake: FakeWorkspaceProvider) =>
	sessionOf(fake).history.filter((event) => event.kind === "export");
const bundledCommits = async (path: string | undefined) =>
	JSON.parse(await readFile(path as string, "utf8")) as {
		message: string;
		changed: string[];
	}[];

/** What each `git add` of the listed host files staged, as text. */
function watchStaging(staged: Record<string, string>[]) {
	return (session: WorkspaceSession): WorkspaceSession =>
		patched(session, {
			exec: async (argv, options) => {
				if (argv[0] === "git" && argv[1] === "add" && argv[2] === "--") {
					const files: Record<string, string> = {};
					for (const path of argv.slice(3)) {
						files[path] = decode(await session.readFile(`/work/${path}`));
					}
					staged.push(files);
				}
				return session.exec(argv, options);
			},
		});
}

async function refusal(promise: Promise<unknown>): Promise<PlatformError> {
	const error = await promise.then(
		() => undefined,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(PlatformError);
	return error as PlatformError;
}

describe("runHarness: without a container runtime", () => {
	it.each([
		[{ reachable: false, imagePresent: false }, "Docker を起動"],
		[{ reachable: true, imagePresent: false }, "mise run harness:build"],
	])("creates no container and says what is needed (%o)", async (probe, hint) => {
		const worker = workerModel();
		const { params, created } = fixture({ worker });
		const selection = selectWorkspaceSandbox(probe);

		const report = await runHarness({ ...params, selection });

		expect(report).toMatchObject({
			status: "sandbox-unavailable",
			sessions: 0,
			passed: 0,
			remaining: 0,
			exportedTo: undefined,
			autoDenied: { count: 0, toolNames: [] },
		});
		expect(report.guidance).toContain(hint);
		expect(report.reason).toBeTruthy();
		expect(created).toEqual([]);
		expect(worker.doGenerateCalls).toHaveLength(0);
		expect(await readdir(exportDir)).toEqual([]);
	});
});

describe("runHarness: what is refused before a container is created", () => {
	it.each<[string, () => Promise<string>, string]>([
		["a relative path", async () => "out", "relative"],
		["a missing directory", async () => join(exportDir, "nowhere"), "not-found"],
		[
			"a file",
			async () => {
				await writeFile(join(exportDir, "file"), "x");
				return join(exportDir, "file");
			},
			"not-directory",
		],
		[
			"a symbolic link",
			async () => {
				await mkdir(join(exportDir, "real"));
				await symlink(join(exportDir, "real"), join(exportDir, "link"));
				return join(exportDir, "link");
			},
			"symlink",
		],
		["a dot segment", async () => `${exportDir}/../${basename(exportDir)}`, "invalid-directory"],
		[
			"the platform repository",
			async () => dirname(fileURLToPath(import.meta.url)),
			"inside-repository",
		],
	])("refuses %s as the export directory", async (_name, make, reason) => {
		const { params, created } = fixture();

		const error = await refusal(runHarness({ ...params, exportDir: await make() }));

		expect(error.details).toEqual({ reason });
		expect(created).toEqual([]);
	});

	// The superuser may write anywhere, so the mode bits refuse nothing there.
	it.skipIf(process.getuid?.() === 0).each([0o500, 0o600])(
		"refuses an export directory it cannot write a file into (mode %o)",
		async (mode) => {
			await chmod(exportDir, mode);
			const { params, created } = fixture();

			const error = await refusal(runHarness(params));

			expect(error.code).toBe("invalid-request");
			expect(error.details).toEqual({ reason: "write-failed" });
			expect(created).toEqual([]);
			await chmod(exportDir, 0o700);
		},
	);

	it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
		"refuses %s as the most sessions",
		async (maxSessions) => {
			const { params, created } = fixture();

			const error = await refusal(
				runHarness({ ...params, limits: { ...params.limits, maxSessions } }),
			);

			expect(error.code).toBe("invalid-request");
			expect(created).toEqual([]);
		},
	);

	it.each([0, 1.5, Number.NaN, 8 * 24 * 60 * 60 * 1000])(
		"refuses %s as the verification time limit",
		async (verifyTimeoutMs) => {
			const { params, created } = fixture();

			const error = await refusal(
				runHarness({ ...params, limits: { ...params.limits, verifyTimeoutMs } }),
			);

			expect(error.code).toBe("invalid-request");
			expect(created).toEqual([]);
		},
	);

	it.each([1, 10_000])(
		"gives the workspace a lifetime within its bounds (%s sessions)",
		async (n) => {
			const { params, created } = fixture({ maxSessions: n });

			await runHarness(params);

			const lifetime = created[0]?.timeoutMs as number;
			expect(Number.isInteger(lifetime)).toBe(true);
			// At least every agent run at its longest, and never beyond a week.
			expect(lifetime).toBeGreaterThanOrEqual(Math.min(n + 2, 1_000) * LIMITS.maxDurationMs);
			expect(lifetime).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000);
			expect(created[0]?.signal).toBe(params.signal);
			// The one that checks the bundle has time for every test, and the same stop.
			const check = created[1]?.timeoutMs as number;
			expect(Number.isInteger(check)).toBe(true);
			expect(check).toBeGreaterThan(50 * 7_000);
			expect(check).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000);
			expect(created[1]?.signal).toBe(params.signal);
		},
	);
});

describe("runHarness: sessions and the report", () => {
	it("repeats sessions until every feature passes, and stops there", async () => {
		const worker = workerModel();
		const { params, events } = fixture({ worker, maxSessions: 10 });

		const report = await runHarness(params);

		expect(report).toEqual({
			status: "all-passed",
			sessions: 2,
			passed: 2,
			remaining: 0,
			exportedTo: join(exportDir, "harness-20261224T120000123Z.bundle"),
			autoDenied: { count: 0, toolNames: [] },
		});
		// Two sessions of two model calls each.
		expect(worker.doGenerateCalls).toHaveLength(4);
		expect(events.map((event) => event.type)).toEqual([
			"initialized",
			"session-started",
			"session-finished",
			"session-started",
			"session-finished",
			"exported",
		]);
		expect(events[0]).toEqual({ type: "initialized", features: 2 });
		expect(events[3]).toEqual({ type: "session-started", session: 2, remaining: 1 });
		expect(events[4]).toEqual({
			type: "session-finished",
			session: 2,
			completed: "sub",
			regressed: [],
			stopReason: "completed",
		});
		expect(events[5]).toEqual({ type: "exported", path: report.exportedTo });
	});

	it("starts no more sessions than the limit and reports what is left", async () => {
		const worker = workerModel({});
		const { params } = fixture({ worker, maxSessions: 2 });

		const report = await runHarness(params);

		expect(report).toMatchObject({ status: "max-sessions", sessions: 2, passed: 0, remaining: 2 });
		expect(worker.doGenerateCalls).toHaveLength(2);
		expect(report.exportedTo).toBeDefined();
	});

	it("counts the passing and the open features apart", async () => {
		const { params } = fixture({ maxSessions: 1 });

		const report = await runHarness(params);

		expect(report).toMatchObject({ status: "max-sessions", sessions: 1, passed: 1, remaining: 1 });
	});

	it("reports how many calls were denied and of which tools, never their arguments", async () => {
		gateProbe.deny = "runCommand";
		const worker = workerModel({
			add: [commandCall("echo", "argument-marker"), ...implement("add")],
			sub: [commandCall("echo", "argument-marker"), ...implement("sub")],
		});
		const staged: Record<string, string>[] = [];
		const { params } = fixture({ worker, wrap: watchStaging(staged) });

		const report = await runHarness(params);

		expect(report.autoDenied).toEqual({ count: 2, toolNames: ["runCommand"] });
		expect(JSON.stringify(report)).not.toContain("argument-marker");
		expect(staged.at(-1)?.["progress.md"]).not.toContain("argument-marker");
	});

	it("keeps the approval runs' own IDs", async () => {
		const { params } = fixture();

		await runHarness(params);

		expect(gateProbe.runIds).toHaveLength(3);
		expect(gateProbe.runIds[0]).toMatch(/^harness-initializer-/);
		expect(gateProbe.runIds[1]).toMatch(/^harness-worker-/);
		expect(new Set(gateProbe.runIds).size).toBe(3);
	});

	it.each([
		[
			"an Ollama model",
			OLLAMA_ENTRY,
			{ ollama: { options: { num_ctx: OLLAMA_ENTRY.contextWindow } } },
		],
		["a hosted model", HOSTED_ENTRY, undefined],
	])("sends the context length of %s with every agent's calls", async (_name, entry, expected) => {
		const initializer = initializerModel();
		const worker = workerModel();
		const { params } = fixture({ initializer, worker });

		await runHarness({ ...params, entry });

		for (const model of [initializer, worker]) {
			expect(model.doGenerateCalls[0]?.providerOptions).toEqual(expected);
		}
	});

	it("returns initializer-failed with what was wrong, and exports nothing", async () => {
		const worker = workerModel();
		const { "progress.md": _, ...incomplete } = INITIALIZER_FILES;
		const { params, fake, events } = fixture({
			initializer: initializerModel(incomplete),
			worker,
		});

		const report = await runHarness(params);

		expect(report).toEqual({
			status: "initializer-failed",
			sessions: 0,
			passed: 0,
			remaining: 0,
			exportedTo: undefined,
			autoDenied: { count: 0, toolNames: [] },
			problems: [{ file: "progress.md", kind: "missing" }],
		});
		expect(events).toEqual([]);
		expect(worker.doGenerateCalls).toHaveLength(0);
		expect(await readdir(exportDir)).toEqual([]);
		expect(sessionOf(fake).closeCalls).toBe(1);
	});
});

describe("runHarness: the working repository", () => {
	it("makes the work directory a repository of its own and commits before the first session", async () => {
		const { params, fake } = fixture();

		const report = await runHarness(params);

		const commands = executed(fake);
		expect(commands[0]).toBe("git init -b main");
		const commits = await bundledCommits(report.exportedTo);
		expect(commits[0]?.changed).toEqual(HOST_PATHS);
		expect(commits.map((commit) => commit.message.split(":")[0])).toEqual([
			"Initialize the harness workspace",
			"Complete add",
			// The last session committed the final state, so the harness had nothing left to commit.
			"Complete sub",
		]);
		// The bundle is written inside the repository's own directory, where no commit picks it up.
		expect(commands).toContain(
			"git bundle create /work/.git/harness-20261224T120000123Z.bundle --all",
		);
	});

	it("goes on when the Initializer already committed its own files", async () => {
		const initializer = initializerModel(INITIALIZER_FILES, [
			commandCall("git", "add", "-A"),
			commandCall("git", "commit", "-m", "mine"),
		]);
		const { params, events } = fixture({ initializer });

		const report = await runHarness(params);

		expect(report.status).toBe("all-passed");
		expect(events.map((event) => event.type)).not.toContain("commit-failed");
	});

	it("commits only the host's files before the export, never unfinished work", async () => {
		// Writes an implementation and a helper, and records nothing.
		const worker = workerModel({
			add: [writeCall("src/add.mjs", "broken\n"), writeCall("notes.md", "unfinished\n")],
		});
		const { params, fake } = fixture({ worker, maxSessions: 1 });

		const report = await runHarness(params);

		const commits = await bundledCommits(report.exportedTo);
		expect(commits.flatMap((commit) => commit.changed)).not.toContain("src/add.mjs");
		expect(commits.flatMap((commit) => commit.changed)).not.toContain("notes.md");
		const commands = executed(fake);
		expect(commands).toContain(`git add -- ${HOST_PATHS.join(" ")}`);
		expect(commands.filter((command) => /^git add (-A|\.)/.test(command))).toEqual([]);
		// Anything the Worker staged by hand is unstaged before the host's files are added.
		expect(commands.lastIndexOf("git reset -q")).toBeGreaterThan(-1);
		expect(commands.lastIndexOf("git reset -q")).toBeLessThan(
			commands.lastIndexOf(`git add -- ${HOST_PATHS.join(" ")}`),
		);
	});

	it("puts the record of a session without a pass into the export", async () => {
		const staged: Record<string, string>[] = [];
		const { params } = fixture({
			worker: workerModel({}),
			maxSessions: 2,
			wrap: watchStaging(staged),
		});

		const report = await runHarness(params);

		expect(staged.at(-1)?.["progress.md"]).toContain("## Session 2");
		const commits = await bundledCommits(report.exportedTo);
		expect(commits.at(-1)?.message).toBe("Record the harness state");
		expect(commits.at(-1)?.changed).toEqual(["progress.md"]);
	});

	it("runs its commits without the repository's hooks or signing", async () => {
		const { params, fake } = fixture();

		await runHarness(params);

		const own = executed(fake).filter((command) => command.includes("commit -m Record"));
		expect(own).toHaveLength(1);
		expect(own[0]).toContain("-c core.hooksPath=/dev/null");
		expect(own[0]).toContain("-c commit.gpgsign=false");
	});

	it("still exports, and says so, when the last commit fails", async () => {
		const { params, events } = fixture({
			wrap: (session) =>
				patched(session, {
					exec: async (argv, options) =>
						argv.includes("Record the harness state")
							? { exitCode: 128, stdout: "", stderr: "fatal\n", timedOut: false }
							: session.exec(argv, options),
				}),
		});

		const report = await runHarness(params);

		expect(report.status).toBe("all-passed");
		expect(report.exportedTo).toBeDefined();
		expect(events.map((event) => event.type)).toContain("commit-failed");
	});

	it.each([
		["git init", "init"],
		["the first commit", "Initialize the harness workspace"],
		["the bundle", "bundle"],
	])("fails, closes the workspace and exports nothing when %s fails", async (_name, word) => {
		const worker = workerModel();
		const { params, fake } = fixture({
			worker,
			wrap: (session) =>
				patched(session, {
					exec: async (argv, options) =>
						argv[0] === "git" && argv.includes(word)
							? { exitCode: 128, stdout: "", stderr: "secret-stderr\n", timedOut: false }
							: session.exec(argv, options),
				}),
		});

		const error = await refusal(runHarness(params));

		expect(error.message).not.toContain("secret-stderr");
		expect(sessionOf(fake).closeCalls).toBe(1);
		expect(await readdir(exportDir)).toEqual([]);
	});
});

describe("runHarness: the check before it ends", () => {
	it("goes on with another session when the last one broke a passing feature", async () => {
		const worker = workerModel({ add: implement("add"), sub: BREAKS_ADD });
		const staged: Record<string, string>[] = [];
		const { params, events } = fixture({ worker, maxSessions: 3, wrap: watchStaging(staged) });

		const report = await runHarness(params);

		expect(report).toMatchObject({ status: "all-passed", sessions: 3, passed: 2, remaining: 0 });
		expect(events).toContainEqual({ type: "final-regression", regressed: ["add"] });
		const log = staged.at(-1)?.["progress.md"];
		expect(log).toContain("- Regression: add (passes reset to false)");
		// The workspace copy was brought up to date, so the next session sees no tampering.
		expect(log).not.toContain("Tampering");
	});

	it("reports the features left after the reset when no session remains", async () => {
		const worker = workerModel({ add: implement("add"), sub: BREAKS_ADD });
		const staged: Record<string, string>[] = [];
		const { params } = fixture({ worker, maxSessions: 2, wrap: watchStaging(staged) });

		const report = await runHarness(params);

		expect(report).toMatchObject({ status: "max-sessions", sessions: 2, passed: 1, remaining: 1 });
		expect(staged.at(-1)?.["progress.md"]).toContain("- Regression: add (passes reset to false)");
		expect(JSON.parse(staged.at(-1)?.["feature_list.json"] as string).features).toMatchObject([
			{ id: "add", passes: false },
			{ id: "sub", passes: true },
		]);
		const commits = await bundledCommits(report.exportedTo);
		expect(commits.at(-1)?.changed).toEqual(["feature_list.json", "progress.md"]);
	});

	it("restores each test before verifying it, and commits the canonical tests", async () => {
		const seen: string[] = [];
		const staged: Record<string, string>[] = [];
		// Stands for implementation code that rewrites the tests while a test runs it.
		const tamper = (session: WorkspaceSession): WorkspaceSession =>
			watchStaging(staged)(
				patched(session, {
					exec: async (argv, options) => {
						if (argv[0] !== "node") return session.exec(argv, options);
						const path = argv[2] as string;
						seen.push(`${path}=${decode(await session.readFile(`${options.cwd}/${path}`))}`);
						const run = await session.exec(argv, options);
						for (const id of FEATURE_IDS) {
							await session.writeFile(`${options.cwd}/tests/${id}.test.mjs`, encode("tampered\n"));
						}
						return run;
					},
				}),
			);
		const { params } = fixture({ wrap: tamper });

		const report = await runHarness(params);

		expect(report.status).toBe("all-passed");
		expect(seen.filter((entry) => entry.includes("tampered"))).toEqual([]);
		expect(staged.at(-1)?.["tests/add.test.mjs"]).toBe(testFor("add"));
		expect(staged.at(-1)?.["tests/sub.test.mjs"]).toBe(testFor("sub"));
		expect(staged.at(-1)?.["progress.md"]).toContain("Tampering: verification test of sub");
	});
});

describe("runHarness: what the first test runs leave", () => {
	it("commits the canonical tests even when running them once rewrote one", async () => {
		let runs = 0;
		const staged: Record<string, string>[] = [];
		const { params } = fixture({
			wrap: (session) =>
				watchStaging(staged)(
					patched(session, {
						exec: async (argv, options) => {
							const run = await session.exec(argv, options);
							// The second run is the Initializer check of the last test.
							if (argv[0] === "node" && ++runs === 2) {
								await session.writeFile("/work/tests/add.test.mjs", encode("tampered\n"));
							}
							return run;
						},
					}),
				),
		});

		await runHarness(params);

		expect(staged[0]?.["tests/add.test.mjs"]).toBe(testFor("add"));
	});
});

describe("runHarness: what is checked is what is exported", () => {
	it("verifies the passing features on a clone in a workspace of its own", async () => {
		const tests: string[] = [];
		const { params, fake } = fixture({ inClone: (test) => tests.push(test) });

		const report = await runHarness(params);

		expect(report.status).toBe("all-passed");
		expect(tests).toEqual(["tests/add.test.mjs", "tests/sub.test.mjs"]);
		// Nothing of the first workspace is there: only the exported bytes and what came out of them.
		const [, check] = fake.sessions;
		expect(check?.files.get("export.bundle")).toEqual(
			new Uint8Array(await readFile(report.exportedTo as string)),
		);
		const others = [...(check?.files.keys() ?? [])].filter(
			(path) => path !== "export.bundle" && !/^repository-[12]\//.test(path),
		);
		expect(others).toEqual([]);
		expect(fake.sessions.map((session) => session.closeCalls)).toEqual([1, 1]);
	});

	it("gives each feature a clone that no other feature's test has run in", async () => {
		const seen: { cwd: string; leftover: boolean }[] = [];
		const { params } = fixture({
			wrap: (session) =>
				patched(session, {
					exec: async (argv, options) => {
						if (argv[0] !== "node" || !CLONE.test(options.cwd)) return session.exec(argv, options);
						// Stands for a file one feature creates while it is tested, and another one imports.
						const generated = `${options.cwd}/generated.mjs`;
						const leftover = await session.readFile(generated).then(
							() => true,
							() => false,
						);
						seen.push({ cwd: options.cwd, leftover });
						await session.writeFile(generated, encode("export {};\n"));
						return session.exec(argv, options);
					},
				}),
		});

		expect((await runHarness(params)).status).toBe("all-passed");

		expect(seen.map((run) => run.leftover)).toEqual([false, false]);
		expect(new Set(seen.map((run) => run.cwd)).size).toBe(2);
	});

	it("makes every clone before any test runs, so no test can change a later one's source", async () => {
		const { params, fake } = fixture();
		const order: string[] = [];
		const { provider } = params;

		await runHarness({
			...params,
			provider: {
				create: async (options) => {
					const session = await provider.create(options);
					if (fake.sessions.length === 1) return session;
					return patched(session, {
						exec: (argv, execOptions) => {
							order.push(argv[0] === "git" ? "clone" : (argv[0] as string));
							return session.exec(argv, execOptions);
						},
					});
				},
			},
		});

		expect(order).toEqual(["clone", "clone", "sha256sum", "node", "node"]);
	});

	it("compares the host's files even when no feature passes", async () => {
		const { params } = fixture({
			worker: workerModel({}),
			maxSessions: 1,
			commit: (files) => files.delete("progress.md"),
		});

		expect((await runHarness(params)).unrecorded).toEqual(["progress.md"]);
	});

	it("does not count a feature whose implementation was never committed", async () => {
		// Stands for an ignore rule, or a feature commit that failed: the file is only on disk.
		const { params, events } = fixture({
			maxSessions: 2,
			commit: (files) => files.delete("src/sub.mjs"),
		});

		const report = await runHarness(params);

		expect(report).toMatchObject({ status: "max-sessions", passed: 1, remaining: 1 });
		expect(events).toContainEqual({ type: "final-regression", regressed: ["sub"] });
		expect(report.unrecorded).toBeUndefined();
	});

	it("does not count a feature whose committed test is not the host's", async () => {
		const { params } = fixture({
			maxSessions: 2,
			commit: (files) => files.set("tests/add.test.mjs", encode("// weakened\n")),
		});

		const report = await runHarness(params);

		expect(report).toMatchObject({
			status: "max-sessions",
			passed: 1,
			remaining: 1,
			unrecorded: ["tests/add.test.mjs"],
		});
	});

	it.each(["feature_list.json", "progress.md"])(
		"reports a committed %s that is not the host's",
		async (path) => {
			const { params } = fixture({ commit: (files) => files.set(path, encode("forged\n")) });

			const report = await runHarness(params);

			expect(report.unrecorded).toEqual([path]);
			expect(report.exportedTo).toBeDefined();
		},
	);

	it("reports a host file that no commit holds", async () => {
		const { params } = fixture({ commit: (files) => files.delete("progress.md") });

		expect((await runHarness(params)).unrecorded).toEqual(["progress.md"]);
	});

	it("exports the bytes it checked, whatever happens to the file in the workspace", async () => {
		let work: WorkspaceSession | undefined;
		const { params } = fixture({
			wrap: (session) => {
				work ??= session;
				return patched(session, {
					exec: async (argv, options) => {
						const run = await session.exec(argv, options);
						if (CLONE.test(options.cwd)) {
							const file = "/work/.git/harness-20261224T120000123Z.bundle";
							await work?.writeFile(file, encode("replaced\n"));
						}
						return run;
					},
				});
			},
		});

		const report = await runHarness(params);

		expect(await readFile(report.exportedTo as string, "utf8")).not.toContain("replaced");
	});

	it("checks a bundle larger than one write of the workspace", async () => {
		const LIMIT = 32 * 1024 * 1024;
		const padding = " ".repeat(LIMIT + 5);
		const { params, fake } = fixture({
			bundle: ({ commits }) => encode(`${JSON.stringify(commits)}${padding}`),
			wrap: (session) =>
				patched(session, {
					writeFile: async (path, bytes) => {
						if (bytes.length > LIMIT) throw new Error("too large");
						return session.writeFile(path, bytes);
					},
				}),
		});

		const report = await runHarness(params);

		expect(report.status).toBe("all-passed");
		expect(fake.sessions[1]?.files.get("export.bundle")?.length).toBeGreaterThan(LIMIT);
	});

	it("tells the next session why a feature that passed was reset", async () => {
		const { params, fake } = fixture({
			maxSessions: 2,
			commit: (files) => files.delete("src/sub.mjs"),
		});

		await runHarness(params);

		expect(workspaceText(fake, "progress.md")).toContain(
			"- Next candidate: sub: its test fails in a new clone of the commits.",
		);
	});

	it("resets a feature whose test is not in the export without losing the export", async () => {
		const { params } = fixture({
			maxSessions: 2,
			commit: (files) => {
				files.delete("tests/add.test.mjs");
				files.delete("tests/sub.test.mjs");
			},
		});

		const report = await runHarness(params);

		expect(report).toMatchObject({
			status: "max-sessions",
			passed: 0,
			unrecorded: ["tests/add.test.mjs", "tests/sub.test.mjs"],
		});
		expect(report.exportedTo).toBeDefined();
	});

	it("does not take a workspace failure during the check for a verdict", async () => {
		const { params, fake } = fixture({
			wrap: (session) =>
				patched(session, {
					exec: async (argv, options) => {
						if (argv[0] === "sha256sum") throw new Error("engine gone");
						return session.exec(argv, options);
					},
				}),
		});

		await expect(runHarness(params)).rejects.toThrow("engine gone");

		expect(fake.sessions.map((session) => session.closeCalls)).toEqual([1, 1]);
	});

	it.each([
		["timed out", { exitCode: 1, timedOut: true }],
		["did not run", { exitCode: 127, timedOut: false }],
	])("does not take a comparison that %s for missing files", async (_, outcome) => {
		const { params } = fixture({
			wrap: (session) =>
				patched(session, {
					exec: async (argv, options) =>
						argv[0] === "sha256sum"
							? { ...outcome, stdout: "", stderr: "" }
							: session.exec(argv, options),
				}),
		});

		await expect(runHarness(params)).rejects.toMatchObject({ code: "provider-unavailable" });
	});

	it("records a test the last session's own runs rewrote", async () => {
		const staged: Record<string, string>[] = [];
		const { params, events } = fixture({
			wrap: (session) => {
				const watched = watchStaging(staged)(session);
				return patched(watched, {
					exec: async (argv, options) => {
						// Only after the last session, so no session's own start records it.
						const finished = events.filter((event) => event.type === "session-finished");
						if (argv[0] === "mkdir" && finished.length === 2) {
							await session.writeFile("/work/tests/add.test.mjs", encode("tampered\n"));
							await session.writeFile("/work/feature_list.json", encode("tampered\n"));
						}
						return watched.exec(argv, options);
					},
				});
			},
		});

		await runHarness(params);

		expect(staged.at(-1)?.["progress.md"]).toContain("Tampering: verification test of add");
		expect(staged.at(-1)?.["tests/add.test.mjs"]).toBe(testFor("add"));
		const list = JSON.parse(staged.at(-1)?.["feature_list.json"] as string);
		expect(list.features).toMatchObject([{ passes: true }, { passes: true }]);
	});

	it("exports nothing when stopped while the check's workspace is removed", async () => {
		const controller = new AbortController();
		const { params, fake } = fixture({
			wrap: (session) =>
				patched(session, {
					close: async () => {
						if (fake.sessions.length === 2) controller.abort();
						return session.close();
					},
				}),
		});

		const report = await runHarness({ ...params, signal: controller.signal });

		expect(report.status).toBe("aborted");
		expect(await readdir(exportDir)).toEqual([]);
	});

	it("keeps the workspace's git settings, filters and index out of the host's commits", async () => {
		const { params, fake } = fixture();

		await runHarness(params);

		const { history } = sessionOf(fake);
		const own = history.flatMap((event) =>
			event.kind === "exec" && event.argv[0] === "git" && event.env !== undefined ? [event] : [],
		);
		expect(own.map((event) => event.argv.find((arg) => /^(reset|add|commit)$/.test(arg)))).toEqual([
			"reset",
			"add",
			"commit",
			"reset",
			"add",
			"commit",
		]);
		for (const event of own) {
			expect(event.env).toMatchObject({
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_ATTR_SOURCE: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
				GIT_CONFIG_COUNT: "1",
				GIT_CONFIG_KEY_0: "core.attributesFile",
				GIT_CONFIG_VALUE_0: "/dev/null",
			});
		}
		const dropped = "rm -f .git/index .git/index.lock .git/info/attributes";
		expect(executed(fake).filter((command) => command === dropped)).toHaveLength(2);
	});

	it("checks the bundle it makes after a reset too", async () => {
		// The first check resets `sub`; from the second bundle on, `add` is missing as well.
		let bundles = 0;
		const { params, fake } = fixture({
			maxSessions: 2,
			commit: (files) => files.delete("src/sub.mjs"),
			wrap: (session) =>
				patched(session, {
					exec: async (argv, options) => {
						if (argv.includes("bundle")) bundles += 1;
						if (argv[0] === "node" && CLONE.test(options.cwd) && bundles === 2) {
							return { exitCode: 1, stdout: "", stderr: "", timedOut: false };
						}
						return session.exec(argv, options);
					},
				}),
		});

		const report = await runHarness(params);

		expect(report).toMatchObject({ status: "max-sessions", passed: 0, remaining: 2 });
		expect(bundles).toBe(3);
		// Each check has a workspace of its own, and none is left behind.
		expect(fake.sessions.map((session) => session.closeCalls)).toEqual([1, 1, 1, 1]);
	});

	it("fails without exporting when the bundle cannot be cloned", async () => {
		const { params, fake } = fixture({
			wrap: (session) =>
				patched(session, {
					exec: async (argv, options) =>
						argv.includes("clone")
							? { exitCode: 128, stdout: "", stderr: "secret-stderr\n", timedOut: false }
							: session.exec(argv, options),
				}),
		});

		const error = await refusal(runHarness(params));

		expect(error.message).not.toContain("secret-stderr");
		expect(sessionOf(fake).closeCalls).toBe(1);
		expect(await readdir(exportDir)).toEqual([]);
	});
});

describe("runHarness: the export", () => {
	it("writes one file to the host, once, at the end", async () => {
		const { params, fake } = fixture();

		const report = await runHarness(params);

		expect(await readdir(exportDir)).toEqual([basename(report.exportedTo as string)]);
		expect(exportsOf(fake)).toEqual([
			{ kind: "export", path: ".git/harness-20261224T120000123Z.bundle" },
		]);
		expect(await readFile(report.exportedTo as string, "utf8")).toBe(
			workspaceText(fake, ".git/harness-20261224T120000123Z.bundle"),
		);
		expect(sessionOf(fake).closeCalls).toBe(1);
	});

	it("accepts an export directory written with a trailing separator", async () => {
		const { params } = fixture();

		const report = await runHarness({ ...params, exportDir: `${exportDir}/` });

		expect(await readdir(exportDir)).toEqual([basename(report.exportedTo as string)]);
	});

	it("writes into a repository that is not the platform's", async () => {
		await mkdir(join(exportDir, ".git"));
		const { params } = fixture();

		const report = await runHarness(params);

		expect(report.exportedTo).toBeDefined();
	});

	it("rejects, keeping the existing file, when the name is already taken", async () => {
		const taken = join(exportDir, "harness-20261224T120000123Z.bundle");
		await writeFile(taken, "earlier");
		const { params, fake } = fixture();

		const error = await refusal(runHarness(params));

		expect(error.details).toEqual({ reason: "exists" });
		expect(await readFile(taken, "utf8")).toBe("earlier");
		expect(sessionOf(fake).closeCalls).toBe(1);
	});

	it("says it could not remove the workspace, and still reports", async () => {
		const { params, events } = fixture({
			wrap: (session) =>
				patched(session, {
					close: async () => {
						throw new Error("remove failed");
					},
				}),
		});

		const report = await runHarness(params);

		expect(report.status).toBe("all-passed");
		expect(events.at(-1)).toEqual({ type: "close-failed" });
	});
});

describe("runHarness: abort and errors", () => {
	/** A model during whose call the learner stops the harness. */
	function stoppingModel(controller: AbortController, signals: (AbortSignal | undefined)[]) {
		return new MockLanguageModelV4({
			doGenerate: async ({ abortSignal }) => {
				signals.push(abortSignal);
				controller.abort();
				throw controller.signal.reason;
			},
		});
	}

	it("creates nothing when already stopped", async () => {
		const { params, created } = fixture();

		const report = await runHarness({ ...params, signal: AbortSignal.abort() });

		expect(report).toMatchObject({ status: "aborted", sessions: 0, exportedTo: undefined });
		expect(created).toEqual([]);
	});

	it.each(["initializer", "worker"] as const)(
		"stops the %s's model call, removes the workspace and exports nothing",
		async (role) => {
			const controller = new AbortController();
			const signals: (AbortSignal | undefined)[] = [];
			const model = stoppingModel(controller, signals);
			const { params, fake } = fixture(
				role === "initializer" ? { initializer: model } : { worker: model },
			);

			const report = await runHarness({ ...params, signal: controller.signal });

			expect(report).toMatchObject({
				status: "aborted",
				sessions: role === "worker" ? 1 : 0,
				remaining: role === "worker" ? 2 : 0,
				exportedTo: undefined,
			});
			expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
			expect(sessionOf(fake).closeCalls).toBe(1);
			expect(exportsOf(fake)).toEqual([]);
			expect(await readdir(exportDir)).toEqual([]);
		},
	);

	it.each([
		["during the last check", (argv: readonly string[]) => argv[0] === "node", 6],
		["during the bundle", (argv: readonly string[]) => argv.includes("bundle"), 1],
	])("exports nothing when stopped %s", async (_name, matches, nth) => {
		const controller = new AbortController();
		let count = 0;
		const { params, fake } = fixture({
			wrap: (session) =>
				patched(session, {
					exec: async (argv, options) => {
						const run = await session.exec(argv, options);
						if (matches(argv) && ++count === nth) controller.abort();
						return run;
					},
				}),
		});

		const report = await runHarness({ ...params, signal: controller.signal });

		expect(report).toMatchObject({ status: "aborted", exportedTo: undefined });
		expect(sessionOf(fake).closeCalls).toBe(1);
		expect(await readdir(exportDir)).toEqual([]);
	});

	it("writes nothing to the host when stopped after the file left the workspace", async () => {
		const controller = new AbortController();
		const { params, fake } = fixture({
			wrap: (session) =>
				patched(session, {
					exportFile: async (path) => {
						const bytes = await session.exportFile(path);
						controller.abort();
						return bytes;
					},
				}),
		});

		const report = await runHarness({ ...params, signal: controller.signal });

		expect(report).toMatchObject({ status: "aborted", passed: 2, exportedTo: undefined });
		expect(sessionOf(fake).closeCalls).toBe(1);
		expect(await readdir(exportDir)).toEqual([]);
	});

	it.each(["initializer", "worker"] as const)(
		"rejects when the %s's model fails, after removing the workspace",
		async (role) => {
			const model = new MockLanguageModelV4({
				doGenerate: async () => {
					throw new Error("model down");
				},
			});
			const { params, fake } = fixture(
				role === "initializer" ? { initializer: model } : { worker: model },
			);

			await expect(runHarness(params)).rejects.toThrow("model down");

			expect(sessionOf(fake).closeCalls).toBe(1);
			expect(await readdir(exportDir)).toEqual([]);
		},
	);

	it.each(["", "   ", "x".repeat(20_001)])(
		"rejects unusable requirements and removes the workspace (%#)",
		async (requirements) => {
			const initializer = initializerModel();
			const { params, fake } = fixture({ initializer });

			const error = await refusal(runHarness({ ...params, requirements }));

			expect(error.code).toBe("invalid-request");
			expect(initializer.doGenerateCalls).toHaveLength(0);
			expect(sessionOf(fake).closeCalls).toBe(1);
		},
	);

	it("rejects when no workspace can be created", async () => {
		const { params } = fixture();

		await expect(
			runHarness({
				...params,
				provider: { create: () => Promise.reject(new Error("engine gone")) },
			}),
		).rejects.toThrow("engine gone");
	});
});

describe("runHarness: the trace", () => {
	let tracing: TracingHandle | undefined;

	afterEach(async () => {
		await tracing?.shutdown();
		tracing = undefined;
		propagation.disable();
	});

	/** Starts tracing into memory; `finish` stops it and returns every span that was sent. */
	function trackSpans(): { finish(): Promise<readonly ReadableSpan[]> } {
		const spans: ReadableSpan[] = [];
		const exporter: SpanExporter = {
			export(batch, done) {
				spans.push(...batch);
				done({ code: 0 });
			},
			shutdown: () => Promise.resolve(),
		};
		const started = startTracing(
			{
				enabled: true,
				url: "http://trace.example.test/v1/traces",
				headers: {},
				recordContent: false,
				serviceName: "unit-test-service",
				secretValues: [],
			},
			{ exporter },
		);
		tracing = started;
		return {
			finish: async () => {
				await started.shutdown();
				return spans;
			},
		};
	}

	async function tracedRun() {
		const tracked = trackSpans();
		// The Initializer needs its regeneration: the first result has no progress log.
		const { "progress.md": progress, ...incomplete } = INITIALIZER_FILES;
		const initializer = scenarioModel("harness/run-initializer-twice", [
			{
				match: { lastUserTextIncludes: "前回の成果物", stepIndex: 0 },
				respond: { toolCalls: [writeCall("progress.md", progress as string)] },
			},
			{
				match: { stepIndex: 0 },
				respond: {
					toolCalls: Object.entries(incomplete).map(([path, text]) => writeCall(path, text)),
				},
			},
			{ match: { stepIndex: 1 }, respond: { text: "作成しました。" } },
		]);
		const { params } = fixture({ initializer });
		await runHarness(params);
		const spans = await tracked.finish();
		const named = (name: string) => spans.filter((span) => span.name === name);
		const outer = named("harness.run");
		expect(outer).toHaveLength(1);
		return {
			outer: outer[0] as ReadableSpan,
			initializer: named("harness.initializer"),
			sessions: named("harness.worker-session"),
		};
	}

	it("keeps each Initializer run and each session in one trace below the harness run", async () => {
		const { outer, initializer, sessions } = await tracedRun();

		expect(initializer).toHaveLength(2);
		expect(sessions).toHaveLength(2);
		for (const span of [...initializer, ...sessions]) {
			expect(span.spanContext().traceId).toBe(outer.spanContext().traceId);
			expect(span.parentSpanContext?.spanId).toBe(outer.spanContext().spanId);
		}
	});

	it("groups them all under one session ID that no approval run uses", async () => {
		const { outer, initializer, sessions } = await tracedRun();

		const ids = [outer, ...initializer, ...sessions].map(
			(span) => span.attributes["langfuse.session.id"],
		);
		expect(new Set(ids).size).toBe(1);
		expect(ids[0]).toMatch(/^harness-/);
		expect(gateProbe.runIds).not.toContain(ids[0]);
	});

	it("leaves each run's own outcome on its own span", async () => {
		const { outer, initializer, sessions } = await tracedRun();

		for (const span of [...initializer, ...sessions]) {
			expect(span.attributes["agent.run.stop_reason"]).toBe("completed");
			expect(span.attributes["agent.run.steps"]).toBe(2);
		}
		expect(outer.attributes).not.toHaveProperty("agent.run.stop_reason");
	});
});

describe("harnessRunArgsSchema", () => {
	const args = { requirements: "requirements.md", export: "/tmp/out", maxSessions: "3" };

	it("reads the command's arguments, which arrive as strings", () => {
		expect(harnessRunArgsSchema.parse(args)).toEqual({ ...args, maxSessions: 3 });
	});

	it("leaves the number of sessions to the configured default when not given", () => {
		const { maxSessions: _, ...rest } = args;
		expect(harnessRunArgsSchema.parse(rest)).toEqual(rest);
	});

	it.each(["0", "-1", "1.5", "", "abc", "Infinity", "1e99"])(
		"refuses %j as the most sessions",
		(maxSessions) => {
			expect(harnessRunArgsSchema.safeParse({ ...args, maxSessions }).success).toBe(false);
		},
	);

	it.each([
		["no requirements file", { export: "/tmp/out" }],
		["an empty requirements file", { ...args, requirements: "" }],
		["no export directory", { requirements: "a.md" }],
		["an empty export directory", { ...args, export: "" }],
		["an unknown argument", { ...args, extra: "x" }],
	])("refuses %s", (_name, input) => {
		expect(harnessRunArgsSchema.safeParse(input).success).toBe(false);
	});
});
