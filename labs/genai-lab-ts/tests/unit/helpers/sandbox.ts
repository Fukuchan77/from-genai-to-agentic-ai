import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, onTestFinished } from "vitest";

/**
 * Helpers for tests that run real tools (mise, git, gitleaks, lefthook, pnpm, vitest, biome, tsc)
 * in child processes. Spec 001, C6 / C12: every child gets a controlled environment, tools are
 * resolved to absolute paths, and "the gate refused" is distinguished from "the tool is missing".
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");

/** Tools that mise manages (declared in mise.toml). Resolved with `mise which` from the repo root. */
const MISE_TOOLS = new Set(["node", "pnpm", "gitleaks", "lefthook", "osv-scanner"]);

/** Tools that are not in mise.toml. Found on the parent PATH. */
const PATH_TOOLS = new Set(["git", "mise"]);

/** node_modules binaries. Shebang scripts, so they need `node` on PATH. */
const NODE_MODULE_TOOLS = new Set(["biome", "tsc", "vitest", "playwright"]);

export const KNOWN_TOOLS: ReadonlySet<string> = new Set([
  ...MISE_TOOLS,
  ...PATH_TOOLS,
  ...NODE_MODULE_TOOLS,
]);

export interface CommandResult {
  readonly argv: readonly string[];
  readonly status: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  /** `spawnSync`'s error code (e.g. "ENOENT") when the process could not start; otherwise null. */
  readonly spawnError: string | null;
}

export interface IsolatedEnvOptions {
  /** Replaces the computed PATH directory list; `/usr/bin:/bin` is still appended. */
  readonly pathDirs?: readonly string[];
  /** Nested Vitest / Playwright runs: also drop VITEST*, TEST, FORCE_COLOR and NODE_ENV. */
  readonly nested?: boolean;
}

const FAKE_IDENTITY = {
  GIT_AUTHOR_NAME: "Sandbox Test",
  GIT_AUTHOR_EMAIL: "sandbox@test.invalid",
  GIT_COMMITTER_NAME: "Sandbox Test",
  GIT_COMMITTER_EMAIL: "sandbox@test.invalid",
} as const;

/**
 * Resolves a tool to an absolute path.
 * - mise-managed tools: `mise which` from the repo root (one call per tool, cached).
 * - git / mise: first match on the parent PATH.
 * - node_modules binaries: `<repo>/node_modules/.bin/<name>`.
 * Throws with the cause when nothing is found; never skips.
 */
export function resolveTool(name: string): string {
  if (!KNOWN_TOOLS.has(name)) {
    throw new Error(`resolveTool: "${name}" is not a known sandbox tool (add it to sandbox.ts)`);
  }
  const cached = resolvedCache.get(name);
  if (cached !== undefined) return cached;

  let path: string | undefined;
  if (MISE_TOOLS.has(name)) {
    path = miseWhich(name);
  } else if (PATH_TOOLS.has(name)) {
    path = findOnParentPath(name);
  } else {
    const bin = join(REPO_ROOT, "node_modules", ".bin", name);
    path = existsSync(bin) ? bin : undefined;
  }
  if (path === undefined) {
    throw new Error(
      `resolveTool: could not find "${name}". ` +
        (MISE_TOOLS.has(name)
          ? "Run `mise trust && mise install` in the repo root."
          : NODE_MODULE_TOOLS.has(name)
            ? "Run `pnpm install --frozen-lockfile` in the repo root."
            : `Install it and make sure it is on PATH.`),
    );
  }
  resolvedCache.set(name, path);
  return path;
}

const resolvedCache = new Map<string, string>();

function miseWhich(name: string): string | undefined {
  const result = spawnSync("mise", ["which", name], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env },
  });
  if (result.status !== 0) return undefined;
  const path = result.stdout.trim();
  return path.length > 0 && isAbsolute(path) && existsSync(path) ? path : undefined;
}

function findOnParentPath(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir.length === 0) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/**
 * The environment for a child process.
 * Parent variables are inherited except GIT_*, GITLEAKS_*, LEFTHOOK*, MISE_ENV (and, when nested,
 * VITEST*, TEST, FORCE_COLOR, NODE_ENV). Git is pinned to a fixed identity and no global config.
 */
export function isolatedEnv(options: IsolatedEnvOptions = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (isExcluded(key, options.nested === true)) continue;
    env[key] = value;
  }
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  Object.assign(env, FAKE_IDENTITY);
  env.PATH = buildPath(options.pathDirs);
  if (options.nested === true) {
    // The output of nested runs is matched against plain text such as "Test Files  1 failed (1)".
    // Not setting any colour variable is not enough: on the developer's machine a nested Vitest
    // coloured its output from TERM alone. NO_COLOR is the documented switch, and
    // FORCE_TTY=false is the one Vitest's own colour check reads.
    env.NO_COLOR = "1";
    env.FORCE_TTY = "false";
  }
  return env;
}

function isExcluded(key: string, nested: boolean): boolean {
  if (key.startsWith("GIT_") || key.startsWith("GITLEAKS_") || key.startsWith("LEFTHOOK"))
    return true;
  if (key === "MISE_ENV") return true;
  if (
    nested &&
    (key.startsWith("VITEST") || key === "TEST" || key === "FORCE_COLOR" || key === "NODE_ENV")
  ) {
    return true;
  }
  return false;
}

/**
 * PATH order: dirname(process.execPath) (so `node` is found from shebang scripts), the directories of
 * the resolved pnpm / gitleaks / lefthook / git / mise, then /usr/bin and /bin. Duplicates removed.
 * `pathDirs` replaces the computed list (still followed by /usr/bin:/bin).
 */
function buildPath(pathDirs: readonly string[] | undefined): string {
  const dirs =
    pathDirs !== undefined
      ? [...pathDirs]
      : [
          dirname(process.execPath),
          ...["pnpm", "gitleaks", "lefthook", "git", "mise"].map((tool) =>
            dirname(resolveTool(tool)),
          ),
        ];
  dirs.push("/usr/bin", "/bin");
  return [...new Set(dirs)].join(delimiter);
}

/**
 * Edits an argv (token array) in place of string concatenation (C12 "入れ子実行の argv").
 * - `config` and `reporter`: replace the value, or append the flag when it is absent (the real `e2e`
 *   argv has neither; the reporter normally comes from the config file).
 * - `grep`: replace the value only; it is never added.
 * - `globalTimeout`: replace the value of `--global-timeout` only; it is never added (as `grep`). A nested run of the
 *   real `e2e` argv gets a short limit this way.
 * - `coverageDir`: `--coverage.reportsDirectory`, replaced or appended. A nested Vitest needs its own report
 *   directory (ADR 7-3).
 * An existing flag is never duplicated (Playwright takes the last value, which would hide which one
 * wins), so afterwards each edited flag appears exactly once.
 */
export function editArgv(
  argv: readonly string[],
  edits: {
    readonly config?: string;
    readonly grep?: string;
    readonly reporter?: string;
    readonly globalTimeout?: string;
    readonly coverageDir?: string;
  },
): string[] {
  let out = [...argv];
  if (edits.config !== undefined) out = setFlag(out, "--config", edits.config, { append: true });
  if (edits.grep !== undefined) out = setFlag(out, "--grep", edits.grep, { append: false });
  if (edits.reporter !== undefined)
    out = setFlag(out, "--reporter", edits.reporter, { append: true });
  if (edits.globalTimeout !== undefined)
    out = setFlag(out, "--global-timeout", edits.globalTimeout, { append: false });
  if (edits.coverageDir !== undefined)
    out = setFlag(out, "--coverage.reportsDirectory", edits.coverageDir, { append: true });
  return out;
}

/**
 * Sets a flag to one value. Removes every existing occurrence (`--flag v`, `--flag=v`), then places
 * the flag once: at the old first position when it existed, or at the end when `append` is set.
 * A flag that is absent and not `append` is not added (there is nothing to replace).
 */
function setFlag(
  argv: readonly string[],
  flag: string,
  value: string,
  options: { readonly append: boolean },
): string[] {
  const out: string[] = [];
  let firstIndex: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] as string;
    if (token === flag) {
      if (firstIndex === undefined) firstIndex = out.length;
      i++; // skip the value token
      continue;
    }
    if (token.startsWith(`${flag}=`)) {
      if (firstIndex === undefined) firstIndex = out.length;
      continue;
    }
    out.push(token);
  }
  if (firstIndex !== undefined) {
    out.splice(firstIndex, 0, flag, value);
  } else if (options.append) {
    out.push(flag, value);
  }
  return out;
}

/**
 * Resolves the `env` option of runCommand into what `spawnSync` accepts.
 *
 * The type assertion is needed because Next.js augments `NodeJS.ProcessEnv` to require `NODE_ENV`,
 * while a child environment may deliberately omit it (nested runs drop NODE_ENV, see isolatedEnv).
 * At runtime `spawnSync` accepts any string map, so the assertion does not hide a real mismatch.
 */
function childEnv(env: Record<string, string> | "inherit" | undefined): NodeJS.ProcessEnv {
  if (env === "inherit") return process.env;
  return (env ?? isolatedEnv()) as NodeJS.ProcessEnv;
}

// ---------------------------------------------------------------------------------------------
// Where the repository-level files live. In a standalone checkout this project is the git repository,
// and .github/ sits next to mise.toml. In from-genai-to-agentic-ai it is the subdirectory
// labs/genai-lab-ts: GitHub only reads the root .github/, so its workflows are there under a `lab-`
// prefix (lab-ci.yml, lab-security-daily.yml) and its Dependabot entry names this directory.
// ---------------------------------------------------------------------------------------------

/** The root of the git repository that holds this project. */
export const GIT_ROOT = (() => {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  const top = result.status === 0 ? result.stdout.trim() : "";
  return top === "" ? REPO_ROOT : resolve(top);
})();

/** This project's path inside the git repository; "" when the project is the repository. */
export const PROJECT_SUBDIRECTORY = relative(GIT_ROOT, REPO_ROOT).split("\\").join("/");

/** True when this project sits inside a larger repository. */
export const IS_NESTED = PROJECT_SUBDIRECTORY !== "";

export const GITHUB_DIRECTORY = join(GIT_ROOT, ".github");

/** The file-name prefix of this project's workflows: none standalone, `lab-` when nested. */
export const WORKFLOW_PREFIX = IS_NESTED ? "lab-" : "";

/** The `directory:` value of this project's npm entry in dependabot.yml. */
export const DEPENDABOT_DIRECTORY = IS_NESTED ? `/${PROJECT_SUBDIRECTORY}` : "/";

/** The absolute path of one of this project's workflows, by its standalone name (ci.yml). */
export function workflowPath(standaloneName: string): string {
  return join(GITHUB_DIRECTORY, "workflows", `${WORKFLOW_PREFIX}${standaloneName}`);
}

/** Every workflow file that belongs to this project. */
export function workflowFiles(): Array<{ name: string; path: string; text: string }> {
  const directory = join(GITHUB_DIRECTORY, "workflows");
  return readdirSync(directory)
    .filter((name) => /\.ya?ml$/.test(name) && name.startsWith(WORKFLOW_PREFIX))
    .sort()
    .map((name) => {
      const path = join(directory, name);
      return { name, path, text: readFileSync(path, "utf8") };
    });
}

/** The files that start tasks without mise knowing about it: the lefthook config and the workflows. */
export function automationFiles(): Array<{ path: string; text: string }> {
  return [
    { path: "lefthook.yml", text: readFileSync(join(REPO_ROOT, "lefthook.yml"), "utf8") },
    ...workflowFiles().map(({ name, text }) => ({ path: `.github/workflows/${name}`, text })),
  ];
}

/**
 * `lefthook dump` for this project's own lefthook.yml.
 *
 * lefthook looks for its config at the root of the git repository, not in the working directory.
 * When this project sits in a subdirectory of a larger repository (labs/genai-lab-ts in
 * from-genai-to-agentic-ai), that root has no lefthook.yml, so the file is named explicitly.
 * In a standalone checkout the variable names the file lefthook would have found anyway.
 */
export function lefthookDump(): CommandResult {
  return runCommand([resolveTool("lefthook"), "dump", "--format=json"], {
    cwd: REPO_ROOT,
    env: { ...isolatedEnv(), LEFTHOOK_CONFIG: join(REPO_ROOT, "lefthook.yml") },
  });
}

/** Runs a command without a shell. The default environment is isolatedEnv(); pass "inherit" for the parent's. */
export function runCommand(
  argv: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: Record<string, string> | "inherit";
    readonly timeoutMs?: number;
  } = {},
): CommandResult {
  const [command, ...args] = argv;
  if (command === undefined) throw new Error("runCommand: empty argv");
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? REPO_ROOT,
    encoding: "utf8",
    env: childEnv(options.env),
    timeout: options.timeoutMs ?? 30_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    argv,
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    spawnError: result.error ? ((result.error as NodeJS.ErrnoException).code ?? "UNKNOWN") : null,
  };
}

/** What `readProcessState` saw: the state letters (empty when no such process), or that `ps` could not be started. */
export type ProcessState =
  | { readonly available: true; readonly state: string }
  | { readonly available: false; readonly spawnError: string };

/**
 * Reads the state of a process with `ps` (for example `Z` for ended and not reaped). `ps` cannot be started under
 * `sandbox-exec` (EPERM), so the result says so instead of returning an empty state that looks like "no such process".
 */
export function readProcessState(pid: number, psPath = "/bin/ps"): ProcessState {
  const result = runCommand([psPath, "-o", "stat=", "-p", String(pid)]);
  if (result.spawnError !== null) return { available: false, spawnError: result.spawnError };
  return { available: true, state: result.stdout.trim() };
}

/** The mise tasks of the manual scripts. A unit test starts them through `runScriptTask` only. */
export const SCRIPT_TASKS = ["hello", "extract", "agent", "eval"] as const;

/** The exit code of a child that tried a connection under the child network guard. */
export const CHILD_NETWORK_VIOLATION_EXIT_CODE = 97;

const CHILD_NETWORK_GUARD = join(import.meta.dirname, "child-network-guard.mjs");

export interface GuardedResult extends CommandResult {
  /** The lines of standard error with which the guard reports the connections that the child tried. */
  readonly networkViolations: readonly string[];
}

/**
 * Runs a Node program with the child network guard: every connection it tries fails, to
 * loopback too, and is reported. `NODE_OPTIONS` carries the guard and nothing else: one from the parent or
 * from `env` never reaches the child. As in `runCommand`, `env` replaces the whole environment (default
 * `isolatedEnv()`). `guard: false` leaves the guard out, for a control that shows that the same program does
 * reach its target. This only collects the reports; `runScriptTask` fails the test.
 */
export function runGuardedNode(
  argv: readonly string[],
  options: {
    readonly env?: Record<string, string>;
    readonly timeoutMs?: number;
    readonly guard?: boolean;
  } = {},
): GuardedResult {
  const env = { ...(options.env ?? isolatedEnv()) };
  delete env.NODE_OPTIONS;
  // A file URL, so that a space in the path of the clone does not split the option.
  if (options.guard !== false) {
    env.NODE_OPTIONS = `--import=${pathToFileURL(CHILD_NETWORK_GUARD).href}`;
  }
  const result = runCommand(argv, { env, timeoutMs: options.timeoutMs });
  const networkViolations = result.stderr
    .split("\n")
    .filter((line) => line.startsWith("CHILD_NETWORK_VIOLATION "));
  return { ...result, networkViolations };
}

/**
 * Starts a manual script the way a learner does (the command of `mise run <name>`) with the child network
 * guard, and fails the test when the script tried to connect anywhere. How the script
 * ended is for the caller to check.
 */
export function runScriptTask(
  name: (typeof SCRIPT_TASKS)[number],
  options: { readonly env?: Record<string, string>; readonly timeoutMs?: number } = {},
): GuardedResult {
  if (!SCRIPT_TASKS.some((task) => task === name)) {
    throw new Error(
      `runScriptTask: "${name}" is not a manual script task (${SCRIPT_TASKS.join(", ")})`,
    );
  }
  // Only these two options: the guard is never left out here.
  const result = runGuardedNode(taskArgv(name), {
    env: options.env,
    timeoutMs: options.timeoutMs,
  });
  expect(
    result.networkViolations,
    `mise run ${name} tried to connect: ${result.networkViolations.join(", ")}`,
  ).toEqual([]);
  return result;
}

/** What `startCommand` reports when the process has ended. */
export interface FinishedCommand extends CommandResult {
  /** Milliseconds from the start of the process to its `exit` event, not to the last byte of output. */
  readonly durationMs: number;
}

/** A process that `startCommand` started and that may still be running. */
export interface RunningCommand {
  readonly argv: readonly string[];
  /** The output collected so far. */
  output(): { readonly stdout: string; readonly stderr: string };
  /** Settles when the process has ended and its output is complete. Never rejects. */
  readonly finished: Promise<FinishedCommand>;
  /** Ends the standard input of a process that was started with `stdin: "pipe"`. */
  endInput(): void;
  /**
   * Ends the process and every process it started, by signals to the whole process group only: SIGTERM, then,
   * once the process has ended or a grace period has passed, one SIGKILL for what is left. Does not fail for a
   * group that has ended already. The first call does the work; every later call returns the same promise.
   */
  stop(): Promise<FinishedCommand>;
}

/** How long `stop` waits for the process to end after SIGTERM, and how long it watches the group after SIGKILL. */
const STOP_GRACE_MS = 3000;
/** How long `finished` waits for the output pipes to close after the process itself has ended. */
const OUTPUT_DRAIN_MS = 500;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorCode(error: unknown): string {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : "UNKNOWN";
}

/**
 * Starts a command without a shell and returns at once, while `runCommand` waits for the end. The process is
 * the leader of a new process group, so that `stop` also ends what it starts (`next dev` forks its server).
 * The process is stopped when the test that started it finishes, whether the test passed or failed, so no
 * process outlives its test. Call it inside a test. The default environment is `isolatedEnv()`.
 */
export function startCommand(
  argv: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: Record<string, string> | "inherit";
    readonly stdin?: "ignore" | "pipe";
  } = {},
): RunningCommand {
  const [command, ...args] = argv;
  if (command === undefined) throw new Error("startCommand: empty argv");
  const startedAt = performance.now();
  const child = spawn(command, args, {
    cwd: options.cwd ?? REPO_ROOT,
    env: childEnv(options.env),
    stdio: [options.stdin ?? "ignore", "pipe", "pipe"],
    detached: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk;
  });

  let status: number | null = null;
  let signal: string | null = null;
  let durationMs = 0;
  let spawnError: string | null = null;
  const finished = new Promise<FinishedCommand>((resolve) => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      resolve({ argv, status, signal, stdout, stderr, spawnError, durationMs });
    };
    child.once("error", (error) => {
      spawnError = errorCode(error);
      durationMs = performance.now() - startedAt;
      settle();
    });
    child.once("exit", (code, signalName) => {
      status = code;
      signal = signalName;
      durationMs = performance.now() - startedAt;
      // A grandchild that holds the pipes open must not keep `finished` waiting for ever.
      setTimeout(settle, OUTPUT_DRAIN_MS).unref();
    });
    child.once("close", settle);
  });
  // The end of the process itself, while `finished` also waits for the output.
  const leaderEnded = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });

  const pid = child.pid;
  /**
   * Sends `name` to the process group; signal 0 sends nothing and only asks. False when the group is empty
   * (ESRCH). macOS answers EPERM for a group that holds only processes that have ended and are not reaped yet:
   * there is nothing left to signal, but the group is not empty yet.
   */
  const signalGroup = (name: NodeJS.Signals | 0): boolean => {
    if (pid === undefined) return false;
    try {
      process.kill(-pid, name);
      return true;
    } catch (error) {
      const code = errorCode(error);
      if (code === "ESRCH") return false;
      if (code === "EPERM") return true;
      throw error;
    }
  };

  // Never asks whether a process is alive in order to signal it afterwards (ADR 7-9). A
  // group ID is not used again while one process of the group remains, so SIGKILL reaches only what is left.
  const terminate = async (): Promise<FinishedCommand> => {
    signalGroup("SIGTERM");
    await Promise.race([leaderEnded, delay(STOP_GRACE_MS)]);
    signalGroup("SIGKILL");
    const result = await finished;
    // Only watches: gives the processes that were killed a moment to be reaped.
    const deadline = performance.now() + STOP_GRACE_MS;
    while (signalGroup(0) && performance.now() < deadline) await delay(50);
    return result;
  };
  let stopped: Promise<FinishedCommand> | undefined;
  const stop = (): Promise<FinishedCommand> => {
    stopped ??= terminate();
    return stopped;
  };

  const running: RunningCommand = {
    argv,
    output: () => ({ stdout, stderr }),
    finished,
    endInput: () => {
      child.stdin?.end();
    },
    stop,
  };
  onTestFinished(async () => {
    await running.stop();
  });
  return running;
}

/**
 * Asserts that the gate refused: status is a number other than 0, no spawn error, status is neither
 * 126 nor 127 (not executable / not found), and the combined output matches `output`.
 */
export function expectGateFailure(
  result: CommandResult,
  options: { readonly output: string | RegExp },
): void {
  const combined = `${result.stdout}${result.stderr}`;
  const label = result.argv.join(" ");
  expect(result.spawnError, `${label}: spawn error`).toBeNull();
  expect(typeof result.status, `${label}: status should be a number`).toBe("number");
  expect(result.status, `${label}: status should be non-zero`).not.toBe(0);
  expect(
    [126, 127],
    `${label}: status ${result.status} means not executable / not found`,
  ).not.toContain(result.status);
  if (typeof options.output === "string") {
    expect(combined, `${label}: output`).toContain(options.output);
  } else {
    expect(combined, `${label}: output`).toMatch(options.output);
  }
}

/** Asserts that the command ran and exited 0 without a spawn error. */
export function expectGateSuccess(result: CommandResult): void {
  const label = result.argv.join(" ");
  expect(result.spawnError, `${label}: spawn error`).toBeNull();
  expect(result.status, `${label}: status (stderr: ${result.stderr.slice(0, 500)})`).toBe(0);
}

/**
 * Creates an empty git repository in a new temporary directory. The directory is removed when the
 * test finishes, whether it passed or failed.
 */
export function createTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "genai-lab-test-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const init = runCommand([resolveTool("git"), "init", "--quiet", dir]);
  expectGateSuccess(init);
  return dir;
}

export type MiseRunEntry = string | { readonly task: string };

function isRunEntry(value: unknown): value is MiseRunEntry {
  if (typeof value === "string") return true;
  return (
    typeof value === "object" &&
    value !== null &&
    "task" in value &&
    typeof (value as { task: unknown }).task === "string"
  );
}

/**
 * The `run` entries of a mise task, read from `mise tasks ls --json`. A single-string `run` also
 * comes back as an array. Throws when the task does not exist.
 */
export function taskRun(name: string): MiseRunEntry[] {
  const result = runCommand([resolveTool("mise"), "tasks", "ls", "--json"]);
  if (result.status !== 0) {
    throw new Error(`mise tasks ls failed: ${result.stderr}`);
  }
  const tasks: unknown = JSON.parse(result.stdout);
  if (!Array.isArray(tasks)) throw new Error("mise tasks ls --json: expected an array");
  for (const task of tasks) {
    if (typeof task !== "object" || task === null) continue;
    const record = task as { name?: unknown; run?: unknown };
    if (record.name !== name) continue;
    if (!Array.isArray(record.run) || !record.run.every(isRunEntry)) {
      throw new Error(`task "${name}": unexpected run shape ${JSON.stringify(record.run)}`);
    }
    return record.run;
  }
  throw new Error(`mise task "${name}" does not exist`);
}

/** The single command of a task as an argv, with the program resolved to an absolute path. */
export function taskArgv(name: string): string[] {
  const run = taskRun(name);
  const [first, ...rest] = run;
  if (first === undefined || rest.length > 0 || typeof first !== "string") {
    throw new Error(`task "${name}" must be a single command, got ${JSON.stringify(run)}`);
  }
  const [program, ...args] = first.split(/\s+/);
  if (program === undefined) throw new Error(`task "${name}" is empty`);
  return [resolveTool(program), ...args];
}
