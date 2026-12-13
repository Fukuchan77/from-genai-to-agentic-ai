import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inspect } from "node:util";
import type { SourceFile } from "typescript/ast";
import { isImportDeclaration, isStringLiteral } from "typescript/ast/is";
import { API } from "typescript/sync";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  ModelConfigError,
  type ModelEnvName,
  selectModel,
  selectModelFromEnv,
} from "@/lib/ai/model";
import { checkModelEnvAtStartup, type StartupDeps } from "@/lib/ai/model-startup";
import {
  isolatedEnv,
  type RunningCommand,
  readProcessState,
  resolveTool,
  runCommand,
  startCommand,
} from "./helpers/sandbox";

// Keeps the real implementation and records the calls, so that the default `select` of the startup check can
// be seen without reading the process environment: a test replaces one call with `mockImplementationOnce`.
vi.mock("@/lib/ai/model", { spy: true });

/**
 * Acceptance tests of the check that runs when the Web server starts (spec 006, requirements 3.1, 3.2, 3.5,
 * 3.6, 5.1, 5.5 and 7.5; plan C3, ADR-4).
 *
 * The first part gives `checkModelEnvAtStartup` fake dependencies, so that it neither reads the process
 * environment nor ends the test process: the error that the fake `select` throws is the real
 * `ModelConfigError` that `selectModel` builds from a fake `read` that holds marker values (the pattern
 * leak-check-inspects-the-whole-error). The second part loads `model-startup.ts` in a child Node process to
 * see its `server-only` mark, in the form of `chat-contract.test.ts`. The third part starts the real Web
 * server (`next dev`) with an invalid `AI_PROVIDER` in a child process and watches it from outside (3.1, 3.2,
 * 3.5, 7.6, ADR-9); the helpers that it stands on (`startCommand` and `loopback-probe.mjs`) have tests of
 * their own just before it.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const MODEL_STARTUP_PATH = "src/lib/ai/model-startup.ts";

/** Marker values that must never appear in what the check prints. The key is the obviously fake `changeme`. */
const PROVIDER_MARKER = "zzz-provider-marker";
const MODEL_MARKER = "zzz-model-marker";
const FAKE_KEY = "changeme";

/** A child process gets all five names explicitly, empty, so that the developer's shell cannot reach it (ADR 6-8). */
const EMPTY_MODEL_ENV = {
  AI_PROVIDER: "",
  AI_MODEL: "",
  OPENAI_API_KEY: "",
  ANTHROPIC_API_KEY: "",
  GOOGLE_GENERATIVE_AI_API_KEY: "",
} as const;

type EnvValues = Partial<Record<ModelEnvName, string>>;

/** The real ModelConfigError that `selectModel` throws for `values`, which reach it through a fake `read`. */
function configError(values: EnvValues): ModelConfigError {
  let thrown: unknown;
  try {
    selectModel((name) => values[name]);
  } catch (error) {
    thrown = error;
  }
  expect(thrown, "selectModel must throw a ModelConfigError").toBeInstanceOf(ModelConfigError);
  if (!(thrown instanceof ModelConfigError)) throw new Error("unreachable");
  return thrown;
}

/** Fake dependencies that record every call, and the order of `err` and `exit` across them. */
function fakeDeps(select: () => unknown) {
  const order: string[] = [];
  const selectFn = vi.fn(select);
  const err = vi.fn((_text: string) => {
    order.push("err");
  });
  const exit = vi.fn((_code: number) => {
    order.push("exit");
  });
  const deps: StartupDeps = { select: selectFn, err, exit };
  return { deps, select: selectFn, err, exit, order };
}

/** What `fn` throws, told apart from a function that returns (a thrown `undefined` is still a throw). */
function outcomeOf(fn: () => void): { readonly threw: boolean; readonly value: unknown } {
  try {
    fn();
  } catch (error) {
    return { threw: true, value: error };
  }
  return { threw: false, value: undefined };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(selectModelFromEnv).mockReset();
});

const REJECTED_SETTINGS: readonly (readonly [string, EnvValues])[] = [
  ["an invalid provider", { AI_PROVIDER: PROVIDER_MARKER, AI_MODEL: MODEL_MARKER }],
  [
    "an invalid model with a key",
    { AI_PROVIDER: "openai", OPENAI_API_KEY: FAKE_KEY, AI_MODEL: MODEL_MARKER },
  ],
  ["an invalid model and a missing key", { AI_PROVIDER: "anthropic", AI_MODEL: MODEL_MARKER }],
  ["a missing key", { AI_PROVIDER: "google" }],
];

describe("a configuration error ends the start with one sentence (3.2, 3.5, 5.5, 7.5)", {
  timeout: 1000,
}, () => {
  it.each(REJECTED_SETTINGS)(
    "prints the sentence once and exits with 1 for %s",
    (_name, values) => {
      const error = configError(values);
      const fake = fakeDeps(() => {
        throw error;
      });

      const outcome = outcomeOf(() => checkModelEnvAtStartup(fake.deps));

      expect(outcome.threw, "a configuration error must be handled, not thrown").toBe(false);
      expect(fake.select).toHaveBeenCalledTimes(1);
      expect(fake.err.mock.calls, "err calls").toEqual([[error.message]]);
      expect(fake.exit.mock.calls, "exit calls").toEqual([[1]]);
      // The real `process.exit` never returns, so the sentence has to come out first.
      expect(fake.order, "order of the calls").toEqual(["err", "exit"]);
    },
  );

  it.each(REJECTED_SETTINGS)("names every invalid variable for %s", (_name, values) => {
    const error = configError(values);
    const fake = fakeDeps(() => {
      throw error;
    });

    checkModelEnvAtStartup(fake.deps);

    expect(error.variables.length, "the error must name a variable").toBeGreaterThan(0);
    const printed = String(fake.err.mock.calls[0]?.[0]);
    for (const name of error.variables) {
      expect(printed, `the sentence must name ${name}`).toContain(name);
    }
  });

  it.each(REJECTED_SETTINGS)("leaves out every value that was set for %s", (_name, values) => {
    const error = configError(values);
    const fake = fakeDeps(() => {
      throw error;
    });

    checkModelEnvAtStartup(fake.deps);

    // Something must have been printed, or an empty output would pass the check below for nothing.
    expect(fake.err, "err calls").toHaveBeenCalledTimes(1);
    expect(fake.exit, "exit calls").toHaveBeenCalledTimes(1);
    // inspect with hidden, symbol and getter values reaches what JSON.stringify and the message skip.
    const everything = [
      inspect([fake.err.mock.calls, fake.exit.mock.calls], {
        depth: null,
        showHidden: true,
        getters: true,
      }),
      JSON.stringify([fake.err.mock.calls, fake.exit.mock.calls]),
    ].join("\n");
    for (const marker of [PROVIDER_MARKER, MODEL_MARKER, FAKE_KEY]) {
      expect(everything, `the output must not contain ${marker}`).not.toContain(marker);
    }
  });
});

describe("any other error is thrown again as it is (3.2, ADR-4)", { timeout: 1000 }, () => {
  it.each([
    ["an Error", new Error(`failed with ${PROVIDER_MARKER}`)],
    ["a TypeError", new TypeError("not a function")],
    ["a thrown string", "not an error object"],
  ])("throws %s again and prints and exits nothing", (_name, thrown) => {
    const fake = fakeDeps(() => {
      throw thrown;
    });

    const outcome = outcomeOf(() => checkModelEnvAtStartup(fake.deps));

    expect(outcome.threw, "the error must be thrown again").toBe(true);
    expect(outcome.value, "the thrown value").toBe(thrown);
    expect(fake.err).not.toHaveBeenCalled();
    expect(fake.exit).not.toHaveBeenCalled();
  });
});

describe("valid settings print nothing and do not exit (3.6)", { timeout: 1000 }, () => {
  it("calls select once and calls neither err nor exit", () => {
    const fake = fakeDeps(() => ({ provider: "ollama" }));

    const outcome = outcomeOf(() => checkModelEnvAtStartup(fake.deps));

    expect(outcome.threw, "valid settings must not throw").toBe(false);
    expect(fake.select).toHaveBeenCalledTimes(1);
    expect(fake.err).not.toHaveBeenCalled();
    expect(fake.exit).not.toHaveBeenCalled();
  });

  it("writes nothing to the console with the default dependencies", () => {
    const writes = (["error", "warn", "info", "log"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

    checkModelEnvAtStartup({ select: () => ({ provider: "ollama" }) });

    expect(
      writes.map((spy) => spy.mock.calls),
      "console calls",
    ).toEqual([[], [], [], []]);
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("the default dependencies (ADR-4)", { timeout: 1000 }, () => {
  it("print with console.error and end with process.exit", () => {
    const error = configError({ AI_PROVIDER: PROVIDER_MARKER });
    const print = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

    checkModelEnvAtStartup({
      select: () => {
        throw error;
      },
    });

    expect(print.mock.calls, "console.error calls").toEqual([[error.message]]);
    expect(exit.mock.calls, "process.exit calls").toEqual([[1]]);
  });

  it("choose the model with selectModelFromEnv", () => {
    const error = configError({ AI_PROVIDER: PROVIDER_MARKER });
    vi.mocked(selectModelFromEnv).mockImplementationOnce(() => {
      throw error;
    });
    const fake = fakeDeps(() => undefined);

    checkModelEnvAtStartup({ err: fake.err, exit: fake.exit });

    expect(vi.mocked(selectModelFromEnv)).toHaveBeenCalledTimes(1);
    expect(fake.select, "the fake select is not given, so it is not called").not.toHaveBeenCalled();
    expect(fake.err.mock.calls, "err calls").toEqual([[error.message]]);
    expect(fake.exit.mock.calls, "exit calls").toEqual([[1]]);
  });
});

// ---------------------------------------------------------------------------------------------
// The server-only mark. plan "Requirements Traceability" puts this check in `model-contract.test.ts`;
// the task that writes it runs in the same wave as the one that owns that file, so it lives here (tasks.md 3.1).
// ---------------------------------------------------------------------------------------------

// The syntax check parses the source text with the TypeScript compiler API that the `typescript` package
// already ships (`typescript/sync` talks to the native compiler over a pipe: no network, no new dependency).
// The file is only read as text here; the child process below is what loads it.
let sharedApi: API | undefined;

afterAll(() => {
  sharedApi?.close();
});

/** Parses `source` and hands its syntax tree to `use`. The tree is only valid while `use` runs. */
function withSourceFile<T>(source: string, use: (file: SourceFile) => T): T {
  sharedApi ??= new API({ cwd: REPO_ROOT });
  using lease = sharedApi.createSourceFile("/virtual/model-startup.ts", source);
  return use(lease.sourceFile);
}

describe("server-only mark of model-startup.ts (5.1)", { timeout: 120_000 }, () => {
  // The module imports `model.ts`, which has its own mark, so the child process alone cannot tell whether
  // `model-startup.ts` holds one: the syntax check does (a mark in a comment or a string is not a statement).
  it('has `import "server-only"` as a statement of its own', () => {
    expect(
      existsSync(join(REPO_ROOT, MODEL_STARTUP_PATH)),
      `${MODEL_STARTUP_PATH} must exist`,
    ).toBe(true);
    const marked = withSourceFile(
      readFileSync(join(REPO_ROOT, MODEL_STARTUP_PATH), "utf8"),
      (file) =>
        file.statements.some(
          (statement) =>
            isImportDeclaration(statement) &&
            statement.importClause === undefined &&
            isStringLiteral(statement.moduleSpecifier) &&
            statement.moduleSpecifier.text === "server-only",
        ),
    );
    expect(marked).toBe(true);
  });

  /** Imports the module in a child Node process. The child runs Node's type stripping, as the scripts do. */
  function importModule(extraArgs: readonly string[]) {
    expect(
      existsSync(join(REPO_ROOT, MODEL_STARTUP_PATH)),
      `${MODEL_STARTUP_PATH} must exist`,
    ).toBe(true);
    return runCommand(
      [
        resolveTool("node"),
        ...extraArgs,
        "--input-type=module",
        "--eval",
        `await import(${JSON.stringify(`./${MODEL_STARTUP_PATH}`)});`,
      ],
      { cwd: REPO_ROOT, env: { ...isolatedEnv(), ...EMPTY_MODEL_ENV } },
    );
  }

  it("fails to load under the default conditions, and the output names server-only", () => {
    const result = importModule([]);

    expect(result.spawnError).toBeNull();
    expect(result.status, "default conditions: status").not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("server-only");
  });

  it("loads under the react-server condition", () => {
    const result = importModule(["--conditions=react-server"]);

    expect(result.spawnError).toBeNull();
    expect(result.status, `react-server: status (stderr: ${result.stderr.slice(0, 500)})`).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// The helpers of the Web server test: `startCommand` (sandbox.ts) and `loopback-probe.mjs`.
// ---------------------------------------------------------------------------------------------

const PROBE_PATH = join(REPO_ROOT, "tests", "unit", "helpers", "loopback-probe.mjs");
/** What `loopback-probe.mjs probe` writes on standard error once its first attempt has ended. */
const PROBING_LINE = "probing\n";

const ProbeResult = z.object({
  port: z.number().int(),
  attempts: z.number().int(),
  successes: z.number().int(),
  failures: z.number().int(),
  statuses: z.record(z.string(), z.number().int()),
  stoppedBy: z.enum(["stdin", "deadline"]),
});

/** A free loopback port from the probe's own mode: the test process opens no socket and holds no fixed number. */
function freeLoopbackPort(): number {
  const result = runCommand([resolveTool("node"), PROBE_PATH, "free-port"]);
  expect(result.spawnError).toBeNull();
  expect(result.status, `free-port: status (stderr: ${result.stderr.slice(0, 500)})`).toBe(0);
  return z.object({ port: z.number().int().min(1).max(65535) }).parse(JSON.parse(result.stdout))
    .port;
}

/** Whether a process with this pid exists. Signal 0 only checks; it sends nothing. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Waits until `read()` returns a value, or fails after `limitMs`. */
async function waitFor<T>(what: string, read: () => T | undefined, limitMs = 10_000): Promise<T> {
  const deadline = performance.now() + limitMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (performance.now() > deadline) throw new Error(`timed out after ${limitMs} ms: ${what}`);
    await sleep(25);
  }
}

describe("startCommand starts a process and always stops it (ADR-9)", { timeout: 30_000 }, () => {
  it("collects the output and the exit status of a process that ends by itself", async () => {
    const running = startCommand([
      resolveTool("node"),
      "--eval",
      'process.stdout.write("out-text"); process.stderr.write("err-text"); process.exitCode = 3;',
    ]);

    const result = await running.finished;

    expect(result.spawnError).toBeNull();
    expect(result.status, "exit status").toBe(3);
    expect(result.stdout, "stdout").toBe("out-text");
    expect(result.stderr, "stderr").toBe("err-text");
    expect(result.durationMs, "duration").toBeGreaterThan(0);
  });

  it("reports a command that cannot start by its error code", async () => {
    const running = startCommand(["/nonexistent/genai-lab-test-command"]);

    const result = await running.finished;

    expect(result.spawnError, "spawn error").toBe("ENOENT");
    expect(result.status, "exit status").toBeNull();
  });

  it("ends the process and the processes it started, when stop is called", async () => {
    // The leader starts a child of its own and prints its pid; both then wait for ever.
    const running = startCommand([
      resolveTool("node"),
      "--input-type=module",
      "--eval",
      [
        'import { spawn } from "node:child_process";',
        'const child = spawn(process.execPath, ["--eval", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
        "console.log(child.pid);",
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    ]);
    const grandchild = Number(
      await waitFor("the pid of the grandchild", () => /^\d+\n/.exec(running.output().stdout)?.[0]),
    );
    try {
      expect(Number.isInteger(grandchild) && grandchild > 0, "grandchild pid").toBe(true);
      expect(isAlive(grandchild), "the grandchild runs before stop").toBe(true);

      const result = await running.stop();

      expect(result.signal, "the leader ended by SIGTERM").toBe("SIGTERM");
      // A killed grandchild is reparented to launchd and answers `kill(pid, 0)` until it is reaped, while
      // `kill(-pgid, 0)` already reports the group empty; under load the reaping lags. Poll for a short
      // while, so that a dead but unreaped pid passes and a grandchild that still runs fails.
      const gone = await waitFor(
        "the grandchild to be gone after stop",
        () => (isAlive(grandchild) ? undefined : true),
        2000,
      ).catch(() => false);
      expect(gone, "the grandchild must be gone after stop").toBe(true);
    } finally {
      // A test that fails before its own call must not leave the grandchild behind either.
      await running.stop();
    }
  });

  it("stop is safe after the process has ended, and more than once", async () => {
    const running = startCommand([resolveTool("node"), "--eval", "process.exitCode = 0;"]);
    await running.finished;

    const first = await running.stop();
    const second = await running.stop();

    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
  });
});

/** The pid that a child printed on a line of its own as `<label> <pid>`. */
async function printedPid(running: RunningCommand, label: string): Promise<number> {
  const line = new RegExp(`^${label} (\\d+)\\n`, "m");
  return Number(
    await waitFor(`the pid of the ${label}`, () => line.exec(running.output().stdout)?.[1]),
  );
}

/** Whether the process group still holds a process, one that has ended and is not reaped yet included. */
function groupExists(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    // macOS answers EPERM, not ESRCH, while only unreaped processes are left.
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

// Spec 007, 5.4 and 5.5 (ADR 6-9). Every child that waits ends by itself after 30 s, so that a
// broken `stop` leaves nothing behind for ever.
describe("stop is one procedure on the process group, run once (007 5.4, 5.5)", {
  timeout: 120_000,
}, () => {
  it("gives the first promise to every later call, before and after the cleanup", async () => {
    const running = startCommand([
      resolveTool("node"),
      "--eval",
      'console.log("leader", process.pid); setTimeout(() => {}, 30_000);',
    ]);
    await printedPid(running, "leader");

    const first = running.stop();
    const second = running.stop();

    expect(second, "a second call before the first has ended").toBe(first);
    const result = await first;
    expect(result.signal, "the signal that ended the leader").toBe("SIGTERM");

    const third = running.stop();

    expect(third, "a call after the cleanup").toBe(first);
    await expect(third).resolves.toBe(result);
  });

  it("does not fail for a process that ended first", async () => {
    const running = startCommand([resolveTool("node"), "--eval", "process.exitCode = 0;"]);
    await running.finished;

    await expect(running.stop()).resolves.toMatchObject({ status: 0, spawnError: null });
  });

  it("does not fail for a process that has ended and is not reaped yet", async (context) => {
    const running = startCommand([
      resolveTool("node"),
      "--eval",
      'console.log("leader", process.pid); setTimeout(() => {}, 30_000);',
    ]);
    const leader = await printedPid(running, "leader");
    // Ends the process, then watches it without giving up the event loop, so that Node cannot reap it before
    // `stop` has sent its first signal. macOS answers a signal to such a group with EPERM, not with ESRCH.
    process.kill(-leader, "SIGKILL");
    const first = readProcessState(leader);
    if (!first.available) {
      await running.stop();
      // The state cannot be observed (ps cannot start under sandbox-exec), so the premise of this test does not hold.
      context.skip(
        `ps cannot be started (${first.spawnError}): the zombie state cannot be observed here`,
      );
      return;
    }
    const deadline = performance.now() + 5000;
    let seen = first.state;
    while (!seen.startsWith("Z") && performance.now() < deadline) {
      const next = readProcessState(leader);
      seen = next.available ? next.state : "";
    }

    const stopping = running.stop();

    expect(seen, "the process had ended and was not reaped when stop was called").toMatch(/^Z/);
    await expect(stopping).resolves.toMatchObject({ signal: "SIGKILL" });
  });

  it("kills a started process that ignores SIGTERM, and leaves the group empty", async () => {
    // The grandchild says its pid only after its handler is in place, so that SIGTERM cannot arrive first.
    const grandchildSource = [
      'process.on("SIGTERM", () => {});',
      'console.log("grandchild", process.pid);',
      "setTimeout(() => {}, 30_000);",
    ].join("\n");
    const running = startCommand([
      resolveTool("node"),
      "--input-type=module",
      "--eval",
      [
        'import { spawn } from "node:child_process";',
        'console.log("leader", process.pid);',
        `spawn(process.execPath, ["--eval", ${JSON.stringify(grandchildSource)}], { stdio: ["ignore", "inherit", "ignore"] });`,
        "setTimeout(() => {}, 30_000);",
      ].join("\n"),
    ]);
    const leader = await printedPid(running, "leader");
    const grandchild = await printedPid(running, "grandchild");
    expect(isAlive(grandchild), "the grandchild runs before stop").toBe(true);

    const result = await running.stop();

    // The leader ended by SIGTERM, so what was left to kill is the grandchild.
    expect(result.signal, "the signal that ended the leader").toBe("SIGTERM");
    await waitFor(
      "the process group to be empty after stop",
      () => (groupExists(leader) ? undefined : true),
      2000,
    );
  });

  // Real processes cannot make the reaping lag on demand, so the signals are recorded and the first two looks
  // are answered as if the group still held a process.
  it("signals only the group, SIGKILL once, then only watches until the group is empty", async () => {
    const running = startCommand([resolveTool("node"), "--eval", "process.exitCode = 0;"]);
    await running.finished;
    const kill = process.kill.bind(process);
    const targets: number[] = [];
    const signals: (string | number | undefined)[] = [];
    vi.spyOn(process, "kill").mockImplementation((target, signal) => {
      targets.push(target);
      signals.push(signal);
      if (signal === 0 && signals.filter((sent) => sent === 0).length <= 2) return true;
      return kill(target, signal);
    });

    await running.stop();
    await running.stop();

    expect(signals, "signals sent by two calls").toEqual(["SIGTERM", "SIGKILL", 0, 0, 0]);
    expect(
      targets.every((target) => target < 0),
      `every signal goes to a group: ${targets.join(", ")}`,
    ).toBe(true);
  });

  it("kills a leader that ignores SIGTERM, once the grace period has passed", async () => {
    const running = startCommand([
      resolveTool("node"),
      "--eval",
      'process.on("SIGTERM", () => {}); console.log("leader", process.pid); setTimeout(() => {}, 30_000);',
    ]);
    await printedPid(running, "leader");

    const result = await running.stop();

    expect(result.signal, "the signal that ended the leader").toBe("SIGKILL");
  });
});

describe("loopback-probe.mjs (ADR-9)", { timeout: 30_000 }, () => {
  /** Runs the probe against `port` for about `ms`, then ends its standard input and reads its result. */
  async function probeFor(port: number, ms: number) {
    const probe = startCommand([resolveTool("node"), PROBE_PATH, "probe", String(port), "60"], {
      stdin: "pipe",
    });
    await sleep(ms);
    probe.endInput();
    const result = await probe.finished;
    expect(result.status, `probe: status (stderr: ${result.stderr.slice(0, 500)})`).toBe(0);
    return ProbeResult.parse(JSON.parse(result.stdout));
  }

  it("gives a free TCP port on its own, in the range of user ports", () => {
    const port = freeLoopbackPort();

    expect(port).toBeGreaterThanOrEqual(1024);
    expect(port).toBeLessThanOrEqual(65535);
  });

  it("sees no success while nothing listens, and stops when its input ends", async () => {
    const result = await probeFor(freeLoopbackPort(), 1500);

    expect(result.stoppedBy, "stopped by").toBe("stdin");
    expect(
      result.attempts,
      "attempts in 1.5 s, one every 0.25 s from the first at once",
    ).toBeGreaterThanOrEqual(3);
    expect(result.successes, "successes").toBe(0);
    expect(result.failures, "failures").toBe(result.attempts);
  });

  it("sees a success when a server answers GET /", async () => {
    // A child process serves on a free loopback port; the test process opens no socket.
    const server = startCommand([
      resolveTool("node"),
      "--input-type=module",
      "--eval",
      [
        'import { createServer } from "node:http";',
        'const server = createServer((_request, response) => response.end("ok"));',
        'server.listen(0, "127.0.0.1", () => console.log(server.address().port));',
      ].join("\n"),
    ]);
    const port = Number(
      await waitFor("the port of the server", () => /^\d+\n/.exec(server.output().stdout)?.[0]),
    );

    const result = await probeFor(port, 1500);

    expect(
      result.successes,
      `successes (statuses ${JSON.stringify(result.statuses)})`,
    ).toBeGreaterThanOrEqual(2);
    expect(result.statuses["200"], "status 200").toBe(result.successes);
    expect(result.failures, "failures").toBe(0);
  });

  it("says once on standard error that it is probing, after its first attempt has ended", async () => {
    // A child server answers its first request only after 1.5 s and says when that request has arrived, so
    // that the test can look while the first attempt is still open.
    const server = startCommand([
      resolveTool("node"),
      "--input-type=module",
      "--eval",
      [
        'import { createServer } from "node:http";',
        "let first = true;",
        "const server = createServer((_request, response) => {",
        '  if (first) { first = false; console.log("got"); setTimeout(() => response.end("ok"), 1500); }',
        '  else response.end("ok");',
        "});",
        'server.listen(0, "127.0.0.1", () => console.log(server.address().port));',
      ].join("\n"),
    ]);
    const port = Number(
      await waitFor("the port of the server", () => /^\d+\n/.exec(server.output().stdout)?.[0]),
    );
    const probe = startCommand([resolveTool("node"), PROBE_PATH, "probe", String(port), "60"], {
      stdin: "pipe",
    });

    await waitFor("the first request at the server", () =>
      server.output().stdout.includes("got\n") ? true : undefined,
    );
    await sleep(200);
    expect(probe.output().stderr, "no probing line while the first attempt is open").toBe("");

    await waitFor("the probing line", () =>
      probe.output().stderr.includes(PROBING_LINE) ? true : undefined,
    );
    probe.endInput();
    const result = await probe.finished;

    expect(result.stderr, "standard error holds the probing line once").toBe(PROBING_LINE);
    expect(
      ProbeResult.parse(JSON.parse(result.stdout)).successes,
      "successes",
    ).toBeGreaterThanOrEqual(1);
  });

  it("refuses arguments that are not a port on its own host", async () => {
    for (const argv of [
      ["probe"],
      ["probe", "0", "5"],
      ["probe", "70000", "5"],
      ["probe", "http://example.invalid:80", "5"],
      ["probe", "8080", "0"],
      ["probe", "8080"],
      ["unknown"],
      [],
    ]) {
      const result = await startCommand([resolveTool("node"), PROBE_PATH, ...argv]).finished;
      expect(result.status, `${argv.join(" ")}: status`).toBe(2);
      expect(result.stdout, `${argv.join(" ")}: stdout`).toBe("");
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The Web server (ADR 6-9): the real `next dev` with an invalid AI_PROVIDER.
// ---------------------------------------------------------------------------------------------

const NEXT_BIN = join(REPO_ROOT, "node_modules", "next", "dist", "bin", "next");
/** Non-functional requirement: an invalid value ends the Web server within 30 s of its start. */
const START_LIMIT_MS = 30_000;
const DOUBLE_START_SENTENCE = "Another next dev server is already running";

describe("an invalid AI_PROVIDER ends next dev before it takes a request (3.1, 3.2, 3.5, 7.6)", {
  timeout: 120_000,
}, () => {
  it("exits non-zero within 30 s with the sentence and the name, without the value, and answers no GET /", async ({
    annotate,
  }) => {
    const expectedSentence = configError({ AI_PROVIDER: PROVIDER_MARKER }).message;
    const port = freeLoopbackPort();
    // Only AI_PROVIDER is invalid; all five names are given, so that nothing of the developer's shell or
    // `.env.local` reaches the server (ADR 6-8). `nested` drops NODE_ENV=test and colour settings.
    const serverEnv = {
      ...isolatedEnv({ nested: true }),
      ...EMPTY_MODEL_ENV,
      AI_PROVIDER: PROVIDER_MARKER,
      NEXT_TELEMETRY_DISABLED: "1",
    };
    // The prober starts first and runs until the server has ended; it keeps its own clock (60 s deadline).
    // next dev starts only after the prober says that its first attempt has ended, so that a server that
    // answers for a short while is seen however slowly the prober starts.
    const prober = startCommand([resolveTool("node"), PROBE_PATH, "probe", String(port), "60"], {
      stdin: "pipe",
    });
    await waitFor("the prober to be probing", () =>
      prober.output().stderr.includes(PROBING_LINE) ? true : undefined,
    );
    const server = startCommand(
      [resolveTool("node"), NEXT_BIN, "dev", "--hostname", "127.0.0.1", "--port", String(port)],
      { cwd: REPO_ROOT, env: serverEnv },
    );

    const outcome = await Promise.race([
      server.finished.then((result) => ({ ended: true as const, result })),
      sleep(START_LIMIT_MS).then(() => ({ ended: false as const })),
    ]);
    // `stop` is a no-op for a server that has ended; for one that has not, it ends it and gives its output.
    const result = outcome.ended ? outcome.result : await server.stop();
    prober.endInput();
    const probeRun = await prober.finished;
    expect(probeRun.status, `probe: status (stderr: ${probeRun.stderr.slice(0, 500)})`).toBe(0);
    const probed = ProbeResult.parse(JSON.parse(probeRun.stdout));
    const output = `${result.stdout}${result.stderr}`;

    // A server that was already running, or a port that was taken, makes everything below meaningless:
    // name the cause and stop (ADR 6-9).
    expect(
      output,
      "another `next dev` already runs in this directory (a `mise run dev`, or a Playwright server): stop it and run this test again",
    ).not.toContain(DOUBLE_START_SENTENCE);
    expect(
      output,
      `port ${port} was taken between the probe's free-port answer and the start of next dev`,
    ).not.toMatch(/EADDRINUSE|address already in use/i);
    expect(result.spawnError, "next dev must start").toBeNull();
    // The probe must have watched for the whole life of the server, or (f) would pass for nothing.
    expect(probed.stoppedBy, "the probe ran until its input ended").toBe("stdin");
    expect(probed.attempts, "the probe made attempts").toBeGreaterThanOrEqual(1);

    // The measured time goes to the record of the run (the task notes keep it, spec 006 non-functional requirements).
    await annotate(
      `next dev ${outcome.ended ? "ended" : "was stopped"} after ${Math.round(result.durationMs)} ms; the probe made ${probed.attempts} attempts and saw ${JSON.stringify(probed.statuses)}`,
    );

    // (a) a non-zero exit code
    expect.soft(result.status, "(a) exit code of next dev").not.toBeNull();
    expect.soft(result.status, "(a) exit code of next dev").not.toBe(0);
    // (b) the fixed sentence, with the name of the variable
    expect.soft(output, "(b) the fixed sentence in the output").toContain(expectedSentence);
    expect.soft(output, "(b) the name of the variable in the output").toContain("AI_PROVIDER");
    // (c) the value that was set
    expect.soft(output, "(c) the value must not be in the output").not.toContain(PROVIDER_MARKER);
    // (e) within 30 s of the start
    expect
      .soft(
        outcome.ended && result.durationMs <= START_LIMIT_MS,
        `(e) next dev must end within ${START_LIMIT_MS} ms (it ${outcome.ended ? `ended after ${Math.round(result.durationMs)} ms` : "was still running"})`,
      )
      .toBe(true);
    // (f) no success while it lived
    expect
      .soft(
        probed.successes,
        `(f) GET / must never succeed before the end (statuses ${JSON.stringify(probed.statuses)}, ${probed.attempts} attempts)`,
      )
      .toBe(0);
  });
});
