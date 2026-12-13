import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import type { ModelObject } from "@/lib/ai/basics";
import {
  extractTask,
  TASK_FIELDS,
  TASK_PRIORITIES,
  TASK_SCHEMA,
  type Task,
  type TaskField,
} from "@/lib/ai/extract-task";
import { createOllamaModel } from "@/lib/ai/ollama";
import { resolveTool, runCommand } from "./helpers/sandbox";

/**
 * Contract of `src/lib/ai/extract-task.ts` that a behavior test cannot show (spec 004, 1.1, 1.3, 1.9,
 * 2.9, 5.5): the compile-time shape of the settings, the imports of the module, the `server-only` mark,
 * the type of a task and the use of `Output.object`. The `@ts-expect-error` lines are checked by
 * `mise run typecheck`, which is part of `mise run verify`: a directive that is no longer needed is
 * itself a type error.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const EXTRACT_PATH = "src/lib/ai/extract-task.ts";

function readSource(): string {
  return readFileSync(join(REPO_ROOT, EXTRACT_PATH), "utf8");
}

function model(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [
        {
          type: "text",
          text: JSON.stringify({ title: "t", priority: "low", dueDate: null }),
        },
      ],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
      warnings: [],
    },
  });
}

describe("types of the settings and the model (1.1, 1.2, 1.3)", { timeout: 1000 }, () => {
  it("rejects keys that are not settings at compile time (1.3)", () => {
    const mock = model();

    // The calls are never run: each directive covers one line with one extra key, so no other type
    // error can hide behind it. The run-time half (the keys do not reach the model) is in
    // extract-task.test.ts.
    const rejects = [
      // @ts-expect-error temperature is not a setting of this lab
      () => extractTask(mock, { text: "t", referenceDate: "2026-12-04", temperature: 0.5 }),
      // @ts-expect-error instructions is the SDK's name; the lab fixes the system text itself
      () => extractTask(mock, { text: "t", referenceDate: "2026-12-04", instructions: "i" }),
      // @ts-expect-error system is not a setting of this stage
      () => extractTask(mock, { text: "t", referenceDate: "2026-12-04", system: "s" }),
      // @ts-expect-error topP is not a setting of this lab
      () => extractTask(mock, { text: "t", referenceDate: "2026-12-04", topP: 0.5 }),
      // @ts-expect-error abortSignal belongs to a later stage
      () => extractTask(mock, { text: "t", referenceDate: "2026-12-04", abortSignal: undefined }),
    ];

    expect(rejects).toHaveLength(5);
  });

  it("requires text and referenceDate at compile time (1.3)", () => {
    const mock = model();

    // The calls are never run: the type error is the check.
    const rejects = [
      // @ts-expect-error text is required
      () => extractTask(mock, { referenceDate: "2026-12-04" }),
      // @ts-expect-error referenceDate is required
      () => extractTask(mock, { text: "t" }),
    ];

    expect(rejects).toHaveLength(2);
  });

  it("accepts a call that leaves maxRetries out (1.2)", async () => {
    // No directive here: if maxRetries became required, `mise run typecheck` fails on this line.
    const result = await extractTask(model(), { text: "t", referenceDate: "2026-12-04" });

    expect(result.task.priority).toBe("low");
  });

  it("takes a model object, not a string model ID, at compile time (1.1, 1.3)", () => {
    // The call is never run: a string would make the SDK build an AI Gateway model, which needs the
    // network and a key. The text is not shaped like a model ID, so check:model-ids does not match it.
    const rejects = () =>
      // @ts-expect-error a string is not a model object
      extractTask("not-a-model-object", { text: "t", referenceDate: "2026-12-04" });

    expect(typeof rejects).toBe("function");
  });
});

describe("imports of extract-task.ts (1.1)", () => {
  /** Specifiers of `import ... from "x"`, `import "x"`, `export ... from "x"`, `import("x")` and `require("x")`. */
  function importedSpecifiers(): string[] {
    const source = readSource();
    return [
      ...source.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+["']([^"']+)["']/g),
      ...source.matchAll(/(?:^|\n)\s*import\s+["']([^"']+)["']/g),
      ...source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
      ...source.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g),
    ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
  }

  it("imports only server-only, ai, zod, ./basics.ts and ./limits.ts", () => {
    const specifiers = importedSpecifiers();

    expect(specifiers.length, "extract-task.ts must import something").toBeGreaterThan(0);
    expect([...new Set(specifiers)].sort()).toEqual([
      "./basics.ts",
      "./limits.ts",
      "ai",
      "server-only",
      "zod",
    ]);
  });

  it("imports no provider package and not ollama.ts (the model is injected)", () => {
    const providers = importedSpecifiers().filter(
      (specifier) => specifier.startsWith("@ai-sdk/") || specifier.includes("ollama"),
    );

    expect(providers).toEqual([]);
  });
});

describe("server-only mark (1.9)", { timeout: 120_000 }, () => {
  it("imports server-only itself, not only through ./basics.ts", () => {
    // ./basics.ts imports server-only too, so the child-process runs below would still fail if this
    // module dropped its own mark. The source check closes that gap.
    expect(readSource()).toMatch(/^import\s+["']server-only["'];/m);
  });

  /** Imports extract-task.ts in a child Node process. The child runs Node's type stripping, as the scripts do. */
  function importExtractTask(extraArgs: readonly string[]) {
    return runCommand(
      [
        resolveTool("node"),
        ...extraArgs,
        "--input-type=module",
        "--eval",
        `await import(${JSON.stringify(`./${EXTRACT_PATH}`)});`,
      ],
      { cwd: REPO_ROOT },
    );
  }

  it("fails to load under the default conditions, and the output names server-only", () => {
    const result = importExtractTask([]);

    expect(result.spawnError).toBeNull();
    expect(result.status, "default conditions: status").not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("server-only");
  });

  it("loads under the react-server condition", () => {
    const result = importExtractTask(["--conditions=react-server"]);

    expect(result.spawnError).toBeNull();
    expect(result.status, `react-server: status (stderr: ${result.stderr.slice(0, 500)})`).toBe(0);
  });
});

describe("the type of a task comes from the schema (2.9)", () => {
  it("makes Task the inferred type of TASK_SCHEMA, with the three fields of the requirement", () => {
    expectTypeOf<Task>().toEqualTypeOf<z.infer<typeof TASK_SCHEMA>>();
    expectTypeOf<Task>().toEqualTypeOf<{
      title: string;
      priority: "low" | "medium" | "high";
      dueDate: string | null;
    }>();
    expectTypeOf<TaskField>().toEqualTypeOf<keyof Task>();
  });

  it("declares Task only as z.infer of TASK_SCHEMA, with no interface or field list of its own", () => {
    const source = readSource();
    const declaration = /\bexport\s+type\s+Task\s*=\s*([^;]+);/.exec(source);

    expect(declaration, "extract-task.ts must declare `export type Task = ...;`").not.toBeNull();
    expect(declaration?.[1]?.replace(/\s+/g, " ").trim()).toBe("z.infer<typeof TASK_SCHEMA>");
    expect(source).not.toMatch(/\binterface\s+Task\b/);
  });

  it("lists the fields in TASK_FIELDS in the order of the schema", () => {
    expect([...TASK_FIELDS]).toEqual(Object.keys(TASK_SCHEMA.shape));
    expect([...TASK_FIELDS]).toEqual(["title", "priority", "dueDate"]);
    expect([...TASK_PRIORITIES]).toEqual(["low", "medium", "high"]);
  });
});

describe("structured output goes through Output.object (5.5)", () => {
  it("passes Output.object({ schema: TASK_SCHEMA }) as the output of generateText", () => {
    const source = readSource();

    expect(source).toMatch(
      /\bgenerateText\(\s*\{[^}]*?\boutput:\s*Output\.object\(\s*\{\s*schema:\s*TASK_SCHEMA\s*\}\s*\)/s,
    );
  });
});

/**
 * What `supportsStructuredOutputs` of `model` holds, or `undefined` when the model has no such property.
 * The property is not part of `ModelObject`, so `in` narrows the type first: no `any`, no assertion.
 */
function readSupportsStructuredOutputs(model: ModelObject): unknown {
  return "supportsStructuredOutputs" in model ? model.supportsStructuredOutputs : undefined;
}

describe("the Ollama model sends the JSON schema (6.1, 9.4)", { timeout: 1000 }, () => {
  it("has supportsStructuredOutputs set to true, so that responseFormat reaches Ollama with its schema", () => {
    // Only creates the model object: nothing is sent, so the test stays offline (ADR 4-7). Without the
    // flag the provider keeps its default (false), drops the schema and warns.
    const model = createOllamaModel();

    expect(readSupportsStructuredOutputs(model)).toBe(true);
  });

  it("reports undefined, not true, for a model that has no such property (control)", () => {
    expect(readSupportsStructuredOutputs(model())).toBeUndefined();
  });
});
