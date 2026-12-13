import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  AgentConfigError,
  type AgentConfigField,
  type AgentLimits,
  createGuardedAgent,
  type GuardedAgentOptions,
  STOP_REASONS,
  type StopReason,
} from "@/lib/ai/agent";
import { CallConfigError, CallFailedError } from "@/lib/ai/basics";
import { ExtractConfigError } from "@/lib/ai/extract-task";
import { createTaskStore } from "@/lib/ai/task-store";
import { scriptedModel, textReply } from "./helpers/agent-mock";
import { findPattern } from "./helpers/repo-scan";
import { resolveTool, runCommand } from "./helpers/sandbox";

/**
 * Contract of `src/lib/ai/agent.ts` and `src/lib/ai/task-store.ts` that a behavior test cannot show (spec 005,
 * 1.1, 1.2, 1.3, 1.7, 1.8, 2.8, 6.5, 8.5): the compile-time shape of the options, the imports of the two
 * modules, the `server-only` mark, the ban on reading the clock, the error types, and the one place where
 * `ToolLoopAgent` is created. The `@ts-expect-error` lines are checked by `mise run typecheck`, which is part of
 * `mise run verify`: a directive that is no longer needed is itself a type error.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const AGENT_PATH = "src/lib/ai/agent.ts";
const STORE_PATH = "src/lib/ai/task-store.ts";

function readSource(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

const model = scriptedModel([textReply("ok")]);
const store = createTaskStore();

describe("types of the options (1.1, 1.2, 1.3)", { timeout: 1000 }, () => {
  it("rejects keys that are not options in an object literal (1.2, 1.3)", () => {
    // The calls are never run: each directive covers one line with one extra key, so no other type error can
    // hide behind it. The tools, the approval rules and the system text are the three things the lab fixes
    // itself (Requirement 1).
    const rejects = [
      // @ts-expect-error tools are fixed by the lab, not an option
      () => createGuardedAgent({ model, store, tools: {} }),
      // @ts-expect-error the approval rules are fixed by the lab, not an option
      () => createGuardedAgent({ model, store, toolApproval: {} }),
      // @ts-expect-error the system text is fixed by the lab, not an option
      () => createGuardedAgent({ model, store, system: "s" }),
      // @ts-expect-error a key that is not an option at all
      () => createGuardedAgent({ model, store, unknownKey: 1 }),
    ];

    expect(rejects).toHaveLength(4);
  });

  it("rejects the same keys when the object is held in a variable first (1.3)", () => {
    // A variable has no excess property check of its own: only the `Exact` type of the signature refuses it.
    const withTools = { model, store, tools: {} };
    const withToolApproval = { model, store, toolApproval: {} };
    const withSystem = { model, store, system: "s" };
    const withUnknownKey = { model, store, unknownKey: 1 };

    // The calls are never run: the type error is the check.
    const rejects = [
      // @ts-expect-error tools are fixed by the lab, not an option
      () => createGuardedAgent(withTools),
      // @ts-expect-error the approval rules are fixed by the lab, not an option
      () => createGuardedAgent(withToolApproval),
      // @ts-expect-error the system text is fixed by the lab, not an option
      () => createGuardedAgent(withSystem),
      // @ts-expect-error a key that is not an option at all
      () => createGuardedAgent(withUnknownKey),
    ];

    expect(rejects).toHaveLength(4);
  });

  it("requires a model and a store at compile time (1.1)", () => {
    // The calls are never run: the type error is the check.
    const rejects = [
      // @ts-expect-error the model is required
      () => createGuardedAgent({ store }),
      // @ts-expect-error the store is required
      () => createGuardedAgent({ model }),
    ];

    expect(rejects).toHaveLength(2);
  });

  it("accepts a call with a model and a store, with or without limits (1.2)", () => {
    // No directive here: if `limits` became required, or the signature refused a valid shape, `mise run
    // typecheck` fails on these lines.
    const withoutLimits = createGuardedAgent({ model, store });
    const withLimits = createGuardedAgent({ model, store, limits: { maxSteps: 3 } });

    expect(typeof withoutLimits.start).toBe("function");
    expect(typeof withoutLimits.resume).toBe("function");
    expect(typeof withLimits.start).toBe("function");
  });

  it("accepts the valid shapes when they are held in a variable (1.2)", () => {
    // `Exact` must not be so strict that a variable with exactly the three options is refused.
    const declared: GuardedAgentOptions = { model, store, limits: { maxSteps: 2 } };
    const inferred = { model, store, limits: { maxTotalTokens: 500 } };

    expect(typeof createGuardedAgent(declared).start).toBe("function");
    expect(typeof createGuardedAgent(inferred).start).toBe("function");
  });

  it("takes a model object, not a string model ID, at compile time (1.1)", () => {
    // The call is never run: a string would make the SDK build an AI Gateway model, which needs the
    // network and a key. The text is not shaped like a model ID, so check:model-ids does not match it.
    const rejects = () =>
      // @ts-expect-error a string is not a model object
      createGuardedAgent({ model: "not-a-model-object", store });

    expect(typeof rejects).toBe("function");
  });

  it("has exactly the three limits as keys of AgentLimits (6.6)", () => {
    expectTypeOf<keyof AgentLimits>().toEqualTypeOf<"maxSteps" | "maxTotalTokens" | "timeoutMs">();
  });
});

describe("the closed set of stop reasons (5.9, constitution 6)", { timeout: 1000 }, () => {
  it("lists the six reasons in a fixed order, and StopReason is exactly that set", () => {
    expect([...STOP_REASONS]).toEqual([
      "completed",
      "step-limit",
      "token-budget",
      "timeout",
      "aborted",
      "error",
    ]);
    expectTypeOf<StopReason>().toEqualTypeOf<
      "completed" | "step-limit" | "token-budget" | "timeout" | "aborted" | "error"
    >();
  });
});

/** Specifiers of `import ... from "x"`, `import "x"`, `export ... from "x"`, `import("x")` and `require("x")`. */
function importedSpecifiers(source: string): string[] {
  return [
    ...source.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+["']([^"']+)["']/g),
    ...source.matchAll(/(?:^|\n)\s*import\s+["']([^"']+)["']/g),
    ...source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
    ...source.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g),
  ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

describe("imports of agent.ts (1.1)", { timeout: 1000 }, () => {
  // The seven modules that plan C3 / spec 008 C5 allow, and that the finished module uses: the import set must be exactly these.
  const ALLOWED = [
    "./basics.ts",
    "./extract-task.ts",
    "./limits.ts",
    "./task-store.ts",
    "ai",
    "server-only",
    "zod",
  ] as const;

  it("imports exactly server-only, ai, zod, ./basics.ts, ./extract-task.ts, ./limits.ts and ./task-store.ts", () => {
    const specifiers = [...new Set(importedSpecifiers(readSource(AGENT_PATH)))].sort();

    expect(specifiers).toEqual([...ALLOWED].sort());
  });

  it("loads the code of ./basics.ts, not only its types: the failure rule of stage 2 is shared (5.7)", () => {
    // `toCallFailedError` is the one rule that sorts a failed call into the two kinds. A type-only import of
    // basics.ts would mean that the agent sorts failures by a rule of its own.
    const source = readSource(AGENT_PATH);

    expect(source).toMatch(
      /^import\s+\{[^}]*\btoCallFailedError\b[^}]*\}\s+from\s+"\.\/basics\.ts";$/m,
    );
  });

  it("imports no provider package and not ollama.ts (the model is injected)", () => {
    const providers = importedSpecifiers(readSource(AGENT_PATH)).filter(
      (specifier) => specifier.startsWith("@ai-sdk/") || specifier.includes("ollama"),
    );

    expect(providers).toEqual([]);
  });
});

describe("server-only mark (1.7)", { timeout: 120_000 }, () => {
  it("imports server-only itself, not only through ./basics.ts", () => {
    // ./basics.ts imports server-only too, so the child-process runs below would still fail if this module
    // dropped its own mark. The source check closes that gap.
    expect(readSource(AGENT_PATH)).toMatch(/^import\s+["']server-only["'];/m);
  });

  /** Imports agent.ts in a child Node process. The child runs Node's type stripping, as the scripts do. */
  function importAgent(extraArgs: readonly string[]) {
    return runCommand(
      [
        resolveTool("node"),
        ...extraArgs,
        "--input-type=module",
        "--eval",
        `await import(${JSON.stringify(`./${AGENT_PATH}`)});`,
      ],
      { cwd: REPO_ROOT },
    );
  }

  it("fails to load under the default conditions, and the output names server-only", () => {
    const result = importAgent([]);

    expect(result.spawnError).toBeNull();
    expect(result.status, "default conditions: status").not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("server-only");
  });

  it("loads under the react-server condition", () => {
    const result = importAgent(["--conditions=react-server"]);

    expect(result.spawnError).toBeNull();
    expect(result.status, `react-server: status (stderr: ${result.stderr.slice(0, 500)})`).toBe(0);
  });
});

/** A word that the two modules must not contain: the clock and the places the store must not touch. */
const FORBIDDEN_WORDS = [
  { name: "Date", pattern: /\bDate\b/g },
  { name: "process.env", pattern: /\bprocess\.env\b/g },
  { name: "fetch", pattern: /\bfetch\b/g },
  { name: "node:", pattern: /node:/g },
] as const;

const BY_NAME = new Map<string, RegExp>(FORBIDDEN_WORDS.map((word) => [word.name, word.pattern]));

function patternOf(name: string): RegExp {
  const pattern = BY_NAME.get(name);
  if (pattern === undefined) {
    throw new Error(`no forbidden word is named ${name}`);
  }
  return pattern;
}

describe("the static scans find what they look for (control)", { timeout: 1000 }, () => {
  it("finds each forbidden word, in code and in a comment, in a file that holds them", () => {
    // A scan that cannot see anything passes every check below, so the same patterns are pointed at a file
    // that holds each word, and must find it on the lines written here.
    const directory = mkdtempSync(join(tmpdir(), "agent-contract-"));
    try {
      writeFileSync(
        join(directory, "bad.ts"),
        [
          "const a = new Date();", // 1: code
          "// Date.now() in a comment", // 2: comment
          "const b = process.env.HOME;", // 3
          "await fetch(url);", // 4
          'import { x } from "node:fs";', // 5
          "const c = dueDate;", // 6: not the word Date
        ].join("\n"),
      );

      const lines = (name: string) =>
        findPattern(directory, ["bad.ts"], patternOf(name)).map((finding) => finding.line);

      expect(lines("Date")).toEqual([1, 2]);
      expect(lines("process.env")).toEqual([3]);
      expect(lines("fetch")).toEqual([4]);
      expect(lines("node:")).toEqual([5]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("agent.ts and task-store.ts do not read the clock (1.8)", { timeout: 1000 }, () => {
  it("contains no Date, in code or in a comment", () => {
    const findings = findPattern(REPO_ROOT, [AGENT_PATH, STORE_PATH], patternOf("Date"));

    expect(findings).toEqual([]);
  });
});

describe("task-store.ts touches nothing outside itself (2.8)", { timeout: 1000 }, () => {
  it("has one import, and it is the type of a task", () => {
    const source = readSource(STORE_PATH);

    expect(importedSpecifiers(source)).toEqual(["./extract-task.ts"]);
    // The one import is the type-only form, so the file loads no code at run time.
    expect(source).toMatch(/^import\s+type\s+\{\s*Task\s*\}\s+from\s+"\.\/extract-task\.ts";$/m);
    expect(source.match(/^\s*import\b/gm) ?? []).toHaveLength(1);
  });

  it.each(FORBIDDEN_WORDS.map((word) => word.name))("does not contain %s", (name) => {
    const findings = findPattern(REPO_ROOT, [STORE_PATH], patternOf(name));

    expect(findings).toEqual([]);
  });
});

describe("AgentConfigError is its own type (6.5)", { timeout: 1000 }, () => {
  it("is not a CallFailedError, and a CallFailedError is not an AgentConfigError", () => {
    const config = new AgentConfigError("maxSteps", "a positive integer");
    const failed = new CallFailedError("not-retryable", 1, undefined);

    expect(config).toBeInstanceOf(AgentConfigError);
    expect(config).not.toBeInstanceOf(CallFailedError);
    expect(failed).toBeInstanceOf(CallFailedError);
    expect(failed).not.toBeInstanceOf(AgentConfigError);
  });

  it("is not one of the configuration errors of the earlier stages either", () => {
    const config = new AgentConfigError("timeoutMs", "a positive integer");

    expect(config).not.toBeInstanceOf(CallConfigError);
    expect(config).not.toBeInstanceOf(ExtractConfigError);
    expect(new CallConfigError("prompt", "x")).not.toBeInstanceOf(AgentConfigError);
    expect(new ExtractConfigError("text", "x")).not.toBeInstanceOf(AgentConfigError);
  });

  it("is an Error that names the item and carries no approval IDs unless it is about decisions", () => {
    const limit = new AgentConfigError("maxTotalTokens", "a positive integer");
    const decisions = new AgentConfigError("decisions", "one decision per request", ["a-1", "a-2"]);

    expect(limit).toBeInstanceOf(Error);
    expect(limit.name).toBe("AgentConfigError");
    expect(limit.field).toBe("maxTotalTokens");
    expect(limit.message).toContain("maxTotalTokens");
    expect(limit.approvalIds).toEqual([]);
    expect(decisions.field).toBe("decisions");
    expect(decisions.approvalIds).toEqual(["a-1", "a-2"]);
  });

  it("keeps its own copy of the approval IDs: changing the caller's array later does not change the error", () => {
    const ids = ["a-1", "a-2"];
    const error = new AgentConfigError("decisions", "one decision per request", ids);

    ids.push("a-3");
    ids[0] = "changed";

    expect(error.approvalIds).toEqual(["a-1", "a-2"]);
  });

  it("names the five items by type", () => {
    expectTypeOf<AgentConfigField>().toEqualTypeOf<
      "maxSteps" | "maxTotalTokens" | "timeoutMs" | "decisions" | "request"
    >();
    expectTypeOf<AgentConfigError["approvalIds"]>().toEqualTypeOf<readonly string[]>();
  });
});

describe("ToolLoopAgent is created in one place (8.5)", { timeout: 1000 }, () => {
  const NEW_TOOL_LOOP_AGENT = /\bnew\s+ToolLoopAgent\b/g;

  it("finds the pattern in a file that holds it, so a count of 1 means something", () => {
    const directory = mkdtempSync(join(tmpdir(), "agent-contract-"));
    try {
      // The phrase is built from parts: the repository scan of a later task reads every file under
      // tests/, so this file must not contain the phrase itself.
      const phrase = (gap: string) => ["new", "ToolLoopAgent"].join(gap);
      writeFileSync(
        join(directory, "two.ts"),
        [`const a = ${phrase(" ")}({});`, `const b = ${phrase("   ")}({});`].join("\n"),
      );

      expect(findPattern(directory, ["two.ts"], NEW_TOOL_LOOP_AGENT)).toHaveLength(2);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("has exactly one construction of the SDK agent in agent.ts", () => {
    const findings = findPattern(REPO_ROOT, [AGENT_PATH], NEW_TOOL_LOOP_AGENT);

    expect(findings, JSON.stringify(findings)).toHaveLength(1);
  });
});
