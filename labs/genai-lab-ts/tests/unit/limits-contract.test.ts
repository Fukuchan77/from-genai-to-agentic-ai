import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { Node, SourceFile } from "typescript/ast";
import {
  isCallExpression,
  isIdentifier,
  isImportDeclaration,
  isMetaProperty,
  isNoSubstitutionTemplateLiteral,
  isPropertyAccessExpression,
  isStringLiteral,
  isTemplateHead,
  isTemplateMiddleOrTemplateTail,
  isVariableStatement,
} from "typescript/ast/is";
import { API } from "typescript/sync";
import { afterAll, describe, expect, it } from "vitest";
import {
  AGENT_LIMIT_CEILINGS,
  AGENT_MAX_REQUEST_CHARS,
  CHAT_MAX_BODY_BYTES,
  CHAT_MAX_ID_CHARS,
  CHAT_MAX_MESSAGE_CHARS,
  CHAT_MAX_MESSAGES,
  CHAT_MAX_OUTPUT_TOKENS,
  CHAT_MAX_TOTAL_CHARS,
  CHAT_RATE_LIMIT,
  CHAT_RATE_LIMIT_KEY,
  DEFAULT_AGENT_LIMITS,
  EXTRACT_MAX_TEXT_CHARS,
  MAX_APPROVAL_ROUNDS,
} from "@/lib/ai/limits.ts";
import { MODEL_ALLOWLIST, PROVIDERS } from "@/lib/ai/model-allowlist.ts";
import { resolveTool, runCommand } from "./helpers/sandbox.ts";

/**
 * Contract and Single Point of Definition checks for `src/lib/ai/limits.ts`.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const LIMITS_PATH = "src/lib/ai/limits.ts";
const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|[jt]sx)$/;

const LIMIT_CONSTANT_NAMES = [
  "CHAT_MAX_BODY_BYTES",
  "CHAT_MAX_MESSAGES",
  "CHAT_MAX_MESSAGE_CHARS",
  "CHAT_MAX_TOTAL_CHARS",
  "CHAT_MAX_ID_CHARS",
  "CHAT_MAX_OUTPUT_TOKENS",
  "CHAT_RATE_LIMIT",
  "CHAT_RATE_LIMIT_KEY",
  "EXTRACT_MAX_TEXT_CHARS",
  "AGENT_MAX_REQUEST_CHARS",
  "DEFAULT_AGENT_LIMITS",
  "AGENT_LIMIT_CEILINGS",
  "MAX_APPROVAL_ROUNDS",
] as const;

const LIMIT_NAME_SET: ReadonlySet<string> = new Set(LIMIT_CONSTANT_NAMES);

const ALLOWLISTED_MODEL_IDS: readonly string[] = PROVIDERS.flatMap((provider) => [
  ...MODEL_ALLOWLIST[provider],
]);

const FORBIDDEN_GLOBALS = new Set(["process", "env", "globalThis", "Deno", "Bun", "fetch"]);

let sharedApi: API | undefined;
let sourceCount = 0;

afterAll(() => {
  sharedApi?.close();
});

function withSourceFile<T>(
  source: string,
  use: (file: SourceFile) => T,
  extension: "ts" | "tsx" = "ts",
): T {
  sharedApi ??= new API({ cwd: REPO_ROOT });
  sourceCount += 1;
  using lease = sharedApi.createSourceFile(
    `/virtual/limits-contract-${sourceCount}.${extension}`,
    source,
  );
  return use(lease.sourceFile);
}

function* walk(node: Node): Generator<Node> {
  yield node;
  for (const child of node.childrenIter()) yield* walk(child);
}

function readSource(repoPath: string): string {
  return readFileSync(join(REPO_ROOT, repoPath), "utf8");
}

function listSourceFiles(roots: readonly string[]): string[] {
  const files: string[] = [];
  for (const root of roots) {
    for (const entry of readdirSync(join(REPO_ROOT, root), {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile()) continue;
      const rel = relative(REPO_ROOT, join(entry.parentPath, entry.name)).split(sep).join("/");
      if (SOURCE_EXTENSION.test(rel)) files.push(rel);
    }
  }
  return files.sort();
}

/** Checks that `source` has a standalone top-level `import "server-only";` statement. */
function hasServerOnlyImport(source: string): boolean {
  return withSourceFile(source, (file) =>
    file.statements.some(
      (statement) =>
        isImportDeclaration(statement) &&
        statement.importClause === undefined &&
        isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text === "server-only",
    ),
  );
}

/** Collects disallowed imports (`node:*`, `ai`, `@ai-sdk/*`) in `source`. */
function disallowedImports(source: string): string[] {
  return withSourceFile(source, (file) => {
    const bad: string[] = [];
    for (const node of walk(file)) {
      if (isImportDeclaration(node) && isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text;
        if (spec.startsWith("node:") || spec === "ai" || spec.startsWith("@ai-sdk/")) {
          bad.push(spec);
        }
      }
      if (
        isCallExpression(node) &&
        isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        node.arguments[0] !== undefined &&
        isStringLiteral(node.arguments[0])
      ) {
        bad.push(`require(${node.arguments[0].text})`);
      }
    }
    return bad;
  });
}

/** Collects references to environment / global / network identifiers or `import.meta`. */
function forbiddenEnvironmentOrNetworkRefs(source: string): string[] {
  return withSourceFile(source, (file) => {
    const found = new Set<string>();
    for (const node of walk(file)) {
      if (isMetaProperty(node)) {
        found.add("import.meta");
        continue;
      }
      if (isPropertyAccessExpression(node) && isIdentifier(node.name) && node.name.text === "env") {
        found.add(".env");
        continue;
      }
      if (isIdentifier(node) && FORBIDDEN_GLOBALS.has(node.text)) {
        // Ignore property names on other objects (e.g. `foo.process`), unless it is `.env` above.
        const parent = node.parent;
        if (parent !== undefined && isPropertyAccessExpression(parent) && parent.name === node) {
          continue;
        }
        found.add(node.text);
      }
    }
    return [...found].sort();
  });
}

/** Collects any allowlisted model ID appearing inside a string or template literal. */
function modelIdLiterals(source: string): string[] {
  return withSourceFile(source, (file) => {
    const found = new Set<string>();
    for (const node of walk(file)) {
      if (
        !(
          isStringLiteral(node) ||
          isNoSubstitutionTemplateLiteral(node) ||
          isTemplateHead(node) ||
          isTemplateMiddleOrTemplateTail(node)
        )
      ) {
        continue;
      }
      for (const id of ALLOWLISTED_MODEL_IDS) {
        if (node.text.includes(id)) found.add(id);
      }
    }
    return [...found];
  });
}

/**
 * Finds variable declarations with initializers (e.g. `const MAX_APPROVAL_ROUNDS = 5;`)
 * for any of the 12 limit constant names or the bucket key. Plain imports and re-exports are allowed.
 */
function duplicateLimitDeclarations(source: string, extension: "ts" | "tsx" = "ts"): string[] {
  return withSourceFile(
    source,
    (file) => {
      const found: string[] = [];
      for (const node of walk(file)) {
        if (!isVariableStatement(node)) continue;
        for (const decl of node.declarationList.declarations) {
          if (
            isIdentifier(decl.name) &&
            LIMIT_NAME_SET.has(decl.name.text) &&
            decl.initializer !== undefined
          ) {
            found.push(decl.name.text);
          }
        }
      }
      return found;
    },
    extension,
  );
}

describe("limits.ts invariants and positive finite integers (1.1, 1.2, 1.3)", {
  timeout: 1000,
}, () => {
  it("keeps every numeric limit a positive finite integer, frozen objects immutable, and defaults <= ceilings", () => {
    const numericValues: Record<string, number> = {
      CHAT_MAX_BODY_BYTES,
      CHAT_MAX_MESSAGES,
      CHAT_MAX_MESSAGE_CHARS,
      CHAT_MAX_TOTAL_CHARS,
      CHAT_MAX_ID_CHARS,
      CHAT_MAX_OUTPUT_TOKENS,
      "CHAT_RATE_LIMIT.maxRequests": CHAT_RATE_LIMIT.maxRequests,
      "CHAT_RATE_LIMIT.windowMs": CHAT_RATE_LIMIT.windowMs,
      EXTRACT_MAX_TEXT_CHARS,
      AGENT_MAX_REQUEST_CHARS,
      "DEFAULT_AGENT_LIMITS.maxSteps": DEFAULT_AGENT_LIMITS.maxSteps,
      "DEFAULT_AGENT_LIMITS.maxTotalTokens": DEFAULT_AGENT_LIMITS.maxTotalTokens,
      "DEFAULT_AGENT_LIMITS.timeoutMs": DEFAULT_AGENT_LIMITS.timeoutMs,
      "AGENT_LIMIT_CEILINGS.maxSteps": AGENT_LIMIT_CEILINGS.maxSteps,
      "AGENT_LIMIT_CEILINGS.maxTotalTokens": AGENT_LIMIT_CEILINGS.maxTotalTokens,
      "AGENT_LIMIT_CEILINGS.timeoutMs": AGENT_LIMIT_CEILINGS.timeoutMs,
      MAX_APPROVAL_ROUNDS,
    };

    for (const [name, value] of Object.entries(numericValues)) {
      expect(Number.isInteger(value), `${name} must be an integer`).toBe(true);
      expect(value, `${name} must be >= 1`).toBeGreaterThanOrEqual(1);
    }

    expect(DEFAULT_AGENT_LIMITS.maxSteps).toBeLessThanOrEqual(AGENT_LIMIT_CEILINGS.maxSteps);
    expect(DEFAULT_AGENT_LIMITS.maxTotalTokens).toBeLessThanOrEqual(
      AGENT_LIMIT_CEILINGS.maxTotalTokens,
    );
    expect(DEFAULT_AGENT_LIMITS.timeoutMs).toBeLessThanOrEqual(AGENT_LIMIT_CEILINGS.timeoutMs);

    expect(Object.isFrozen(CHAT_RATE_LIMIT)).toBe(true);
    expect(Object.isFrozen(DEFAULT_AGENT_LIMITS)).toBe(true);
    expect(Object.isFrozen(AGENT_LIMIT_CEILINGS)).toBe(true);

    expect(typeof CHAT_RATE_LIMIT_KEY).toBe("string");
    expect(CHAT_RATE_LIMIT_KEY.trim().length).toBeGreaterThan(0);
  });
});

describe("limits.ts server-only mark (1.4, 8.7)", { timeout: 120_000 }, () => {
  it('has a standalone `import "server-only";` statement', () => {
    expect(hasServerOnlyImport(readSource(LIMITS_PATH))).toBe(true);
    expect(hasServerOnlyImport("export const X = 1;")).toBe(false);
  });

  function importLimits(extraArgs: readonly string[]) {
    return runCommand(
      [
        resolveTool("node"),
        ...extraArgs,
        "--input-type=module",
        "--eval",
        `await import(${JSON.stringify(`./${LIMITS_PATH}`)});`,
      ],
      { cwd: REPO_ROOT },
    );
  }

  it("fails to load under default Node conditions and names server-only", () => {
    const result = importLimits([]);
    expect(result.spawnError).toBeNull();
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("server-only");
  });

  it("loads cleanly under --conditions=react-server", () => {
    const result = importLimits(["--conditions=react-server"]);
    expect(result.spawnError).toBeNull();
    expect(result.status, result.stderr.slice(0, 500)).toBe(0);
  });
});

describe("limits.ts isolation and single point of definition (1.4, 1.5, 5.5, 8.7)", {
  timeout: 1000,
}, () => {
  it("contains no model IDs, env/global/network refs, or node:/ai/@ai-sdk imports", () => {
    const source = readSource(LIMITS_PATH);
    expect(disallowedImports(source)).toEqual([]);
    expect(forbiddenEnvironmentOrNetworkRefs(source)).toEqual([]);
    expect(modelIdLiterals(source)).toEqual([]);
  });

  it("controls: isolation scanners catch violations when present", () => {
    expect(
      disallowedImports('import fs from "node:fs"; import { generateText } from "ai";'),
    ).toEqual(["node:fs", "ai"]);
    expect(
      forbiddenEnvironmentOrNetworkRefs(
        "const a = process.env.X; const b = import.meta.url; const c = fetch('/'); const d = globalThis; const e = Deno; const f = Bun;",
      ),
    ).toEqual([".env", "Bun", "Deno", "fetch", "globalThis", "import.meta", "process"]);
    const sampleModelId = MODEL_ALLOWLIST.ollama[0];
    expect(modelIdLiterals(`const m = "${sampleModelId}";`)).toEqual([sampleModelId]);
  });

  it("declares all 12 limit constants and the bucket key in limits.ts and nowhere else under src/ or scripts/", () => {
    const files = listSourceFiles(["src", "scripts"]);
    expect(files).toContain(LIMITS_PATH);
    expect(files).toContain("src/lib/ai/agent.ts");
    expect(files).toContain("scripts/agent-session.ts");

    // Positive check: limits.ts itself declares all 12 constants and the bucket key
    const inLimits = duplicateLimitDeclarations(readSource(LIMITS_PATH));
    expect([...inLimits].sort()).toEqual([...LIMIT_CONSTANT_NAMES].sort());

    // Negative check: no other file under src/ or scripts/ declares any of them with an initializer
    const duplicates: string[] = [];
    for (const file of files) {
      if (file === LIMITS_PATH) continue;
      const ext = file.endsWith("x") ? "tsx" : "ts";
      for (const name of duplicateLimitDeclarations(readSource(file), ext)) {
        duplicates.push(`${file}: ${name}`);
      }
    }
    expect(duplicates).toEqual([]);
  });

  it("controls: duplicate scanner flags initialized declarations and allows imports/re-exports", () => {
    expect(duplicateLimitDeclarations("export const MAX_APPROVAL_ROUNDS = 5;")).toEqual([
      "MAX_APPROVAL_ROUNDS",
    ]);
    expect(duplicateLimitDeclarations("const CHAT_MAX_BODY_BYTES = 100;")).toEqual([
      "CHAT_MAX_BODY_BYTES",
    ]);
    expect(
      duplicateLimitDeclarations(
        'import { MAX_APPROVAL_ROUNDS } from "../src/lib/ai/limits.ts";\nexport { MAX_APPROVAL_ROUNDS };\nexport { DEFAULT_AGENT_LIMITS } from "./limits.ts";',
      ),
    ).toEqual([]);
  });
});
