import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MODEL_ALLOWLIST } from "@/lib/ai/model-allowlist";
import { expectGateSuccess, resolveTool, runCommand } from "./helpers/sandbox";

/**
 * Static checks of `scripts/task-agent.ts` and the `agent` task.
 * The script is only read, as text, and never imported or run here: it needs a local Ollama. The
 * approval loop, the messages and the exit code are tested with fakes in `agent-session.test.ts`; this file
 * checks the wiring that `runAgentSession` does not see.
 *
 * Threat scope: the checks stop an ordinary change from reading an API key from the
 * environment or writing the model and its address into the script. They do not try to stop a rewrite that is
 * written to evade them.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const SCRIPT_PATH = "scripts/task-agent.ts";
const SESSION_PATH = "scripts/agent-session.ts";
const THIS_FILE = "agent-script.test.ts";
const AGENT_COMMAND =
  "node --env-file-if-exists=.env.local --conditions=react-server scripts/task-agent.ts";
/** Every model ID of the allowlist. The script must not write any of them. */
const ALLOWED_IDS: readonly string[] = Object.values(MODEL_ALLOWLIST).flatMap((ids) => [...ids]);

function readText(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

/** The source without comments, so that a word in a comment cannot satisfy or break a check. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** `import { a, type b as c } from "m"` as `m` -> [a, b]. Only the named imports of the script are read. */
function namedImports(text: string): Map<string, string[]> {
  const imports = new Map<string, string[]>();
  for (const match of text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"([^"]+)"/g)) {
    const names = (match[1] ?? "")
      .split(",")
      .map((item) => item.trim().replace(/^type\s+/, ""))
      .map((item) => item.split(/\s+as\s+/)[0] ?? "")
      .filter((item) => item !== "");
    const module = match[2] ?? "";
    imports.set(module, [...(imports.get(module) ?? []), ...names]);
  }
  return imports;
}

/** The text from the first `{` at or after `from` to its matching `}`, with its start, or undefined. */
function blockFrom(text: string, from: number): { start: number; text: string } | undefined {
  const open = text.indexOf("{", from);
  if (from < 0 || open < 0) return undefined;
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === "{") depth += 1;
    if (text[index] === "}") depth -= 1;
    if (depth === 0) return { start: open, text: text.slice(open, index + 1) };
  }
  return undefined;
}

interface MiseTask {
  readonly description: string;
  /** The `run` entries as mise reports them: text commands and `{ task = "x" }` references. */
  readonly run: readonly unknown[];
  /** The text commands of `run`. */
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
      description: typeof entry.description === "string" ? entry.description : "",
      run,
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

let miseTasks: Map<string, MiseTask> | undefined;

/** The tasks of this repository, read once: `mise.toml` does not change while the tests run. */
function readMiseTasks(): Map<string, MiseTask> {
  miseTasks ??= loadMiseTasks();
  return miseTasks;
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

/** Tracked and untracked (not ignored) files of the repository. */
function repositoryFiles(): string[] {
  const result = runCommand([
    resolveTool("git"),
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  expectGateSuccess(result);
  return result.stdout.split("\0").filter((file) => file !== "");
}

// Reads only the script's text and the files of the repository: no process starts and no model is called.
describe("scripts/task-agent.ts, read as text only (9.2, 9.6, 9.8)", { timeout: 1000 }, () => {
  const code = () => stripComments(readText(SCRIPT_PATH));

  it("holds the request as one string constant and reads no command-line argument (9.2)", () => {
    const text = code();
    expect(
      text.match(/^const REQUEST =\s*"[^"\n]*\S[^"\n]*";$/gm),
      "one const REQUEST = '...'",
    ).toHaveLength(1);
    expect(text).not.toMatch(/\bargv\b/);
    expect(text).not.toContain("parseArgs");
  });

  it("holds the first tasks as one constant, one of them titled as done, and gives them to the store (9.2)", () => {
    const text = code();
    expect(text.match(/^const INITIAL_TASKS\b/gm), "one const INITIAL_TASKS").toHaveLength(1);
    expect(text).toMatch(/title:\s*"[^"\n]*\bdone\b[^"\n]*"/i);
    expect(text).toMatch(/createTaskStore\(\s*INITIAL_TASKS\s*\)/);
  });

  it("takes the model from chooseModel before the agent is built, and writes no model ID or address (9.6; spec 006, 4.2, 4.5)", () => {
    const text = code();
    expect(
      text.match(
        /^const selected = chooseModel\(\{\s*select:\s*selectModelFromEnv,\s*out:\s*console\.log,\s*err:\s*console\.error\s*\}\);$/gm,
      ),
      "one const selected = chooseModel({ select: selectModelFromEnv, out: console.log, err: console.error })",
    ).toHaveLength(1);
    expect(text, "the agent gets the chosen model").toMatch(
      /\bcreateGuardedAgent\(\{\s*model:\s*selected\.model,\s*store\s*\}\)/,
    );
    expect(
      text.indexOf("chooseModel("),
      "chooseModel( comes before createGuardedAgent(",
    ).toBeLessThan(text.indexOf("createGuardedAgent("));
    // The model and its connection come from model.ts only: nothing of ollama.ts is left.
    expect(text, "no word of Ollama in the code").not.toMatch(/ollama/i);
    // The port is left out on purpose: chat-contract.test.ts already fails any file under tests/ that
    // writes it, and this list must not repeat the literal there.
    for (const literal of ["localhost", "127.0.0.1", "createOpenAICompatible", ...ALLOWED_IDS]) {
      expect(text, `${literal} must not appear`).not.toContain(literal);
    }
  });

  it("builds no agent and sets exit code 1 when chooseModel gives null (spec 006, 3.4)", () => {
    const text = code();
    const branch = /^if \(selected === null\) \{\s*process\.exitCode = 1;\s*\} else \{$/m.exec(
      text,
    );
    expect(branch, "if (selected === null) { process.exitCode = 1; } else {").not.toBeNull();
    // The `else` block, matched brace by brace: the three calls are inside it and nowhere else, so no path
    // with `null` reaches them.
    const elseBlock = blockFrom(text, (branch?.index ?? -1) + (branch?.[0].length ?? 0) - 1);
    expect(elseBlock, "the block for a model must be found").toBeDefined();
    const outside =
      text.slice(0, elseBlock?.start ?? 0) +
      text.slice((elseBlock?.start ?? 0) + (elseBlock?.text.length ?? 0));
    for (const call of ["createGuardedAgent(", "runAgentSession(", "createInterface("]) {
      expect(elseBlock?.text, `${call} in the block for a model`).toContain(call);
      expect(outside, `${call} outside the block for a model`).not.toContain(call);
    }
  });

  it("imports the model choice, the store, the agent, the terminal and the session by name (9.6; spec 006, 4.2)", () => {
    const imports = namedImports(readText(SCRIPT_PATH));
    expect(imports.get("../src/lib/ai/model.ts")).toEqual(
      expect.arrayContaining(["selectModelFromEnv"]),
    );
    expect(imports.get("./model-choice.ts")).toEqual(
      expect.arrayContaining(["chooseModel", "connectionHelp"]),
    );
    expect(imports.get("../src/lib/ai/agent.ts")).toEqual(
      expect.arrayContaining(["createGuardedAgent"]),
    );
    expect(imports.get("../src/lib/ai/task-store.ts")).toEqual(
      expect.arrayContaining(["createTaskStore"]),
    );
    expect(imports.get("node:readline/promises")).toEqual(
      expect.arrayContaining(["createInterface"]),
    );
    expect(imports.get("./agent-session.ts")).toEqual(expect.arrayContaining(["runAgentSession"]));
    expect([...imports.keys()], "ollama.ts is not imported").not.toContain(
      "../src/lib/ai/ollama.ts",
    );
  });

  it("builds the agent once and runs runAgentSession once, its exit code to process.exitCode (9.5)", () => {
    const text = code();
    expect(text.match(/\bcreateGuardedAgent\(/g), "createGuardedAgent( once").toHaveLength(1);
    expect(text.match(/\brunAgentSession\(/g), "runAgentSession( once").toHaveLength(1);
    expect(text).toMatch(/process\.exitCode\s*=\s*await runAgentSession\(/);
    expect(text).not.toMatch(/\bprocess\.exit\(/);
  });

  it("passes the REQUEST constant itself as the request, and reads the final list from the store the agent works on (9.1, 9.2)", () => {
    const text = code();
    const call = /\brunAgentSession\(\{([\s\S]*?)\n\s*\}\)/.exec(text)?.[1];
    expect(call, "the runAgentSession({ ... }) call").toBeDefined();
    // One property per line: a value that only starts with REQUEST (a changed request) does not match.
    expect(call).toMatch(/^\s*request:\s*REQUEST,\s*$/m);
    expect(call).toMatch(/^\s*listTasks:\s*\(\)\s*=>\s*store\.list\(\),\s*$/m);
    // The one store of the script is the one that the agent is given, so the final list shows its writes.
    expect(text.match(/^const store = createTaskStore\(/gm), "one store").toHaveLength(1);
    expect(text).toMatch(/\bcreateGuardedAgent\(\{[^}]*,\s*store\s*\}\)/);
  });

  it("wires the terminal, the console and the help of the chosen provider as the plan says (9.3, 9.4, 9.7; spec 006, 4.6, 4.7)", () => {
    const text = code();
    expect(text).toMatch(/\binteractive:\s*process\.stdin\.isTTY === true\b/);
    expect(text).toMatch(/\bterminal\.question\(/);
    expect(text).toMatch(/\bconsole\.log\(/);
    expect(text).toMatch(/\bconsole\.error\(/);
    // The property is checked inside the object that runAgentSession gets, not anywhere in the file.
    const session = blockFrom(text, text.indexOf("runAgentSession("));
    expect(session, "the runAgentSession({ ... }) object must be found").toBeDefined();
    expect(session?.text).toMatch(
      /^\s*connectionHelp:\s*\(statusCode\)\s*=>\s*connectionHelp\(selected,\s*statusCode\),$/m,
    );
    expect(text.match(/\bconnectionHelp\(/g), "connectionHelp( is called once").toHaveLength(1);
    expect(text).not.toContain("pullCommand");
    expect(text).toMatch(/\bterminal\.close\(\)/);
  });

  it.each([SCRIPT_PATH, SESSION_PATH])("%s reads no environment variable (9.8)", (path) => {
    const text = stripComments(readText(path));
    expect(text).not.toMatch(/\bprocess\.env\b/);
    expect(text).not.toContain("import.meta.env");
    expect(text).not.toContain("node:process");
    expect(text).not.toMatch(/\benv\b/);
  });
});

// Reads only the text of the session module: it may import `../src/lib/ai/limits.ts` at run time (for
// MAX_APPROVAL_ROUNDS, spec 008 5.5) and nothing else, so the unit tests need no model and no SDK.
describe("scripts/agent-session.ts loads only limits.ts at run time (ADR-10; spec 008, 5.5)", {
  timeout: 1000,
}, () => {
  it("allows ../src/lib/ai/limits.ts as the sole runtime import, with no AI SDK, model, agent, dynamic import, require, or re-export", () => {
    const text = stripComments(readText(SESSION_PATH));
    const statements = text.match(/^\s*import\b[^;]*;/gm) ?? [];

    expect(
      statements.length,
      "the module imports the types of the agent and the store and MAX_APPROVAL_ROUNDS from limits.ts",
    ).toBeGreaterThan(0);

    const runtimeImports = statements.filter((statement) => !/^\s*import\s+type\s/.test(statement));
    expect(runtimeImports).toHaveLength(1);
    expect(runtimeImports[0]).toMatch(
      /^\s*import\s+\{\s*MAX_APPROVAL_ROUNDS\s*\}\s+from\s+"\.\.\/src\/lib\/ai\/limits\.ts";$/,
    );

    expect(text, "a dynamic import").not.toMatch(/\bimport\s*\(/);
    expect(text, "a require call").not.toMatch(/\brequire\s*\(/);
    expect(text, "a re-export from another module").not.toMatch(/^\s*export\b[^;]*\bfrom\b/m);
  });
});

// Child processes run mise and git.
describe("the agent task and the script's wiring (9.9, 9.10)", { timeout: 120_000 }, () => {
  it("runs one command that reads .env.local, `node --env-file-if-exists=.env.local --conditions=react-server scripts/task-agent.ts` (9.9; spec 006, 4.4)", () => {
    const task = readMiseTasks().get("agent");
    expect(task, "mise.toml must define [tasks.agent]").toBeDefined();
    expect(task?.run).toEqual([AGENT_COMMAND]);
  });

  it("has a description (9.9)", () => {
    const description = readMiseTasks().get("agent")?.description ?? "";
    expect(description.trim()).not.toBe("");
  });

  it.each(["verify", "security"])("is not reached from the %s task (9.10)", (name) => {
    const { tasks, commands } = reach(readMiseTasks(), name);

    expect(tasks.size, `${name} must reach other tasks`).toBeGreaterThan(0);
    expect([...tasks]).not.toContain("agent");
    for (const command of commands) {
      expect(command, `${name} runs "${command}"`).not.toMatch(/\bmise run agent\b/);
      expect(command, `${name} runs "${command}"`).not.toContain("task-agent");
    }
  });

  it("is not referenced by the git hooks or the CI workflows (9.10)", () => {
    const files = repositoryFiles().filter(
      (file) => file === "lefthook.yml" || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file),
    );
    expect(files, "lefthook.yml and the workflows must be found").toContain("lefthook.yml");
    expect(files.length).toBeGreaterThan(1);

    for (const file of files) {
      const text = readText(file);
      expect(text, `${file} mentions the agent task`).not.toMatch(/mise run agent\b/);
      expect(text, `${file} mentions the agent script`).not.toContain("task-agent");
    }
  });
});

describe("the unit tests do not run the agent script (10.13)", { timeout: 1000 }, () => {
  it("no other unit test starts the script or the agent task", () => {
    const files = readdirSync(join(REPO_ROOT, "tests/unit")).filter(
      (file) => file.endsWith(".test.ts") && file !== THIS_FILE,
    );
    expect(files.length).toBeGreaterThan(1);

    for (const file of files) {
      const text = stripComments(readText(`tests/unit/${file}`));
      expect(text, `${file} starts the agent script`).not.toMatch(
        /\bmise run agent\b|task-agent|taskRun\(\s*"agent"/,
      );
    }
  });
});
