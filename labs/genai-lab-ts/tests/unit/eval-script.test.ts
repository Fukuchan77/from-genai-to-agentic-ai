import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  automationFiles,
  expectGateSuccess,
  isolatedEnv,
  resolveTool,
  runCommand,
  runScriptTask,
  taskArgv,
  WORKFLOW_PREFIX,
} from "./helpers/sandbox";

/**
 * The entry of `mise run eval`. `scripts/eval.ts` is read as text, and
 * started only with an invalid provider under the child network guard, so no model is ever called. What the
 * session prints and its exit codes are tested with fakes in `eval-session.test.ts`; that the script gets its
 * model from `model.ts` is also checked in `model-contract.test.ts`.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const SCRIPT_PATH = "scripts/eval.ts";
/** The files that start tasks without mise knowing about it. */
const WORKFLOW_DIR = ".github/workflows";
// Every workflow of this project, so that a new one is checked too. Nested in a larger repository the
// project's workflows carry the `lab-` prefix (see helpers/sandbox.ts).
const AUTOMATION_FILES = automationFiles().map(({ path }) => path);
const AUTOMATION_TEXT = new Map(automationFiles().map(({ path, text }) => [path, text]));
/** A way to start the evaluation: the task by name, or the script itself. */
const STARTS_EVAL = /\bmise (?:run |r )?eval\b|scripts\/eval\.ts/;

/** Obviously fake values that are not in any allowlist. */
const PROVIDER_MARKER = "marker-provider-value";
const MODEL_MARKER = "marker-model-value";
const FAKE_KEY = "changeme";

/** The message of `selectModel` for an unknown provider, written out from model.test.ts. */
const UNKNOWN_PROVIDER_MESSAGE = [
  "Invalid model settings (the values you set are not shown):",
  "- AI_PROVIDER: must be one of openai, anthropic, google, ollama",
  "See .env.example and docs/stages/6-provider-abstraction.md.",
].join("\n");

function readText(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

/** The source without comments, so that a word in a comment cannot satisfy or break a check. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

interface MiseTask {
  readonly commands: readonly string[];
  /** The tasks that this one starts: `run` references, `mise run x` in a command, `depends`, `depends_post`. */
  readonly references: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** Every task of `mise tasks ls --json`, under its name and under each alias. */
function loadMiseTasks(): Map<string, MiseTask> {
  const result = runCommand([resolveTool("mise"), "tasks", "ls", "--json"]);
  expectGateSuccess(result);
  const parsed: unknown = JSON.parse(result.stdout);
  if (!Array.isArray(parsed)) throw new Error("mise tasks ls --json: expected an array");
  const tasks = new Map<string, MiseTask>();
  for (const entry of parsed) {
    if (!isRecord(entry) || typeof entry.name !== "string") continue;
    const run: unknown[] = Array.isArray(entry.run) ? entry.run : [];
    const commands = strings(run);
    const task: MiseTask = {
      commands,
      references: [
        ...run
          .filter(isRecord)
          .flatMap((item) => (typeof item.task === "string" ? [item.task] : [])),
        ...commands.flatMap((command) => /^mise run (\S+)/.exec(command.trim())?.[1] ?? []),
        // A dependency may carry arguments after the name.
        ...[...strings(entry.depends), ...strings(entry.depends_post)].map(
          (name) => name.split(/\s+/)[0] ?? name,
        ),
      ],
    };
    for (const name of [entry.name, ...strings(entry.aliases)]) tasks.set(name, task);
  }
  return tasks;
}

/** Every task and command reached from `name` through references. Throws for a task that does not exist. */
function reach(tasks: ReadonlyMap<string, MiseTask>, name: string) {
  const reached = new Set<string>();
  const commands: string[] = [];
  const visit = (current: string) => {
    const task = tasks.get(current);
    if (task === undefined) throw new Error(`mise task "${current}" does not exist`);
    commands.push(...task.commands);
    for (const reference of task.references) {
      if (reached.has(reference)) continue;
      reached.add(reference);
      visit(reference);
    }
  };
  visit(name);
  return { tasks: reached, commands };
}

// Reads only text: the child processes that give the text (`mise`) run once, in the hook.
describe("the eval task and scripts/eval.ts, read as text (4.1, 4.7)", { timeout: 1000 }, () => {
  let argv: readonly string[] = [];
  let tasks: ReadonlyMap<string, MiseTask> = new Map();

  beforeAll(() => {
    argv = taskArgv("eval").slice(1);
    tasks = loadMiseTasks();
  }, 60_000);

  it("starts the script with .env.local and the react-server condition (4.1)", () => {
    expect(argv, "the arguments that node gets from the task").toEqual([
      "--env-file-if-exists=.env.local",
      "--conditions=react-server",
      "scripts/eval.ts",
    ]);
  });

  it.each(["verify", "security"])("is not reached from the %s task (4.7)", (name) => {
    const { tasks: reached, commands } = reach(tasks, name);

    expect(reached.size, `${name} must reach other tasks`).toBeGreaterThan(0);
    expect([...reached]).not.toContain("eval");
    for (const command of commands) {
      expect(command, `${name} runs "${command}"`).not.toMatch(STARTS_EVAL);
    }
  });

  it("reads the workflows of the repository (control)", () => {
    expect(AUTOMATION_FILES).toEqual(
      expect.arrayContaining([
        `${WORKFLOW_DIR}/${WORKFLOW_PREFIX}ci.yml`,
        `${WORKFLOW_DIR}/${WORKFLOW_PREFIX}security-daily.yml`,
      ]),
    );
  });

  it.each(AUTOMATION_FILES)("is not started by %s (4.7)", (path) => {
    const text = AUTOMATION_TEXT.get(path) ?? "";

    // The mise-run match is the control that the scan reads real automation. codeql.yml is the exception:
    // CodeQL analyzes the source itself and runs no project task, so it is checked for the eval start only.
    if (path !== `${WORKFLOW_DIR}/codeql.yml`) {
      expect(text, `${path} starts mise tasks`).toMatch(/\bmise run \S+/);
    }
    expect(text).not.toMatch(STARTS_EVAL);
  });

  it.each(["mise run eval", "mise r eval", "node scripts/eval.ts"])(
    "would see `%s` (control)",
    (command) => {
      expect(command).toMatch(STARTS_EVAL);
    },
  );

  it("wires the real model choice and the committed eval set to the session (4.1)", () => {
    const code = stripComments(readText(SCRIPT_PATH));
    const imports = [...code.matchAll(/^import \{ (\w+) \} from "([^"]+)";$/gm)].map(
      (match) => `${match[1]} from ${match[2]}`,
    );

    expect(imports.sort()).toEqual([
      "runEval from ../src/lib/ai/eval-run.ts",
      "runEvalSession from ./eval-session.ts",
      "selectModelFromEnv from ../src/lib/ai/model.ts",
    ]);
    expect(code.match(/\bimport\b/g), "no other import").toHaveLength(3);
    expect(code).toMatch(
      /process\.exitCode = await runEvalSession\(\{\s*select: selectModelFromEnv,\s*evaluate: \(model\) => runEval\(model\),\s*out: console\.log,\s*err: console\.error,?\s*\}\);/,
    );
  });
});

// A child process starts the script, so this part uses the longer timeout of the tests that run tools (NFR).
describe("mise run eval with an invalid AI_PROVIDER, run as a child process (4.4, 5.1)", {
  timeout: 120_000,
}, () => {
  it("ends with exit code 1 and the fixed message, tries no connection and shows no value", () => {
    // All five names are given, so that a `.env.local` or the shell cannot fill in a name that is left out.
    const env = {
      ...isolatedEnv(),
      AI_PROVIDER: PROVIDER_MARKER,
      AI_MODEL: MODEL_MARKER,
      OPENAI_API_KEY: FAKE_KEY,
      ANTHROPIC_API_KEY: "",
      GOOGLE_GENERATIVE_AI_API_KEY: "",
    };

    // runScriptTask fails the test when the child tries any connection.
    const result = runScriptTask("eval", { env, timeoutMs: 30_000 });

    expect(result.spawnError, "spawn error").toBeNull();
    expect(result.signal, "the script was not killed").toBeNull();
    expect(
      { status: result.status, stderr: result.stderr },
      "exit code and standard error",
    ).toEqual({ status: 1, stderr: expect.stringContaining(UNKNOWN_PROVIDER_MESSAGE) });
    expect(result.stdout, "the standard output").toBe("");
    const shown = `${result.stdout}\n${result.stderr}`;
    for (const value of [PROVIDER_MARKER, MODEL_MARKER, FAKE_KEY]) {
      expect(shown, "standard output and standard error").not.toContain(value);
    }
  });
});
