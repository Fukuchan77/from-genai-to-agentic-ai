import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  BindingElement,
  CallExpression,
  Node,
  PropertyAccessExpression,
  SourceFile,
} from "typescript/ast";
import { SyntaxKind } from "typescript/ast";
import {
  isBindingElement,
  isCallExpression,
  isElementAccessExpression,
  isExportDeclaration,
  isExternalModuleReference,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isNoSubstitutionTemplateLiteral,
  isObjectBindingPattern,
  isPropertyAccessExpression,
  isStringLiteral,
} from "typescript/ast/is";
import { API } from "typescript/sync";
import { afterAll, describe, expect, it } from "vitest";
import { MODEL_ALLOWLIST, PROVIDERS } from "@/lib/ai/model-allowlist";
import { describeFindings, type Finding, scannedFiles } from "./helpers/repo-scan.ts";
import { resolveTool, runCommand, taskArgv } from "./helpers/sandbox";

/**
 * Contract of the model selection that a behavior test cannot show. This part checks the
 * dependency declaration: the three cloud provider packages that plan C9 declares are in
 * `dependencies`, each pinned to an exact version. No version number is used as an expected value
 * (constitution principle 9); the numbers live in `package.json` and `pnpm-lock.yaml` only.
 *
 * The checks read `package.json` as text. Nothing here imports a provider package or calls a model.
 *
 * The second part checks `src/lib/ai/model.ts` as a syntax tree: it carries the
 * `server-only` mark and loads only under the `react-server` condition, it writes no model ID of its
 * own, and it holds exactly one Zod object schema. The file is parsed as text, or imported in a child
 * Node process; it is never imported into this process here.
 *
 * The third part scans `src/`, `scripts/` and `tests/` for the one-place rules: only
 * `model.ts` builds a cloud provider and reads the five variables, and only `instrumentation.ts` may reach
 * the environment object, for `process.env.NEXT_RUNTIME`. A fixture in `tests/fixtures/model-scans/` holds
 * the forms each scan must find and must leave alone, so that an empty result on the repository is not an
 * empty scan.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

/** The packages plan C9 declares, one per cloud provider. */
const PROVIDER_PACKAGES = ["@ai-sdk/openai", "@ai-sdk/anthropic", "@ai-sdk/google"] as const;

/**
 * An exact stable version such as `1.2.3`. A range (`^1.2.3`, `~1.2.3`, `>=1`, `*`), a dist-tag
 * (`latest`, `canary`, `beta`), or a pre-release does not match (AGENTS.md "Scope and dependencies").
 */
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The `dependencies` field of `package.json`, as a name-to-spec map. */
function readDependencies(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  if (!isRecord(parsed)) throw new Error("package.json: expected a JSON object");
  const dependencies = parsed.dependencies;
  if (!isRecord(dependencies)) throw new Error('package.json: "dependencies" is missing');
  return dependencies;
}

describe("provider package declarations (spec 006, 9.1)", { timeout: 1000 }, () => {
  it("declares the three cloud provider packages in dependencies", () => {
    const declared = Object.keys(readDependencies());
    const missing = PROVIDER_PACKAGES.filter((name) => !declared.includes(name));
    expect(missing, "provider packages missing from dependencies").toEqual([]);
  });

  it("pins each cloud provider package to an exact version", () => {
    const dependencies = readDependencies();
    const notExact = PROVIDER_PACKAGES.filter((name) => {
      const spec = dependencies[name];
      return typeof spec !== "string" || !EXACT_VERSION.test(spec);
    });
    expect(notExact, "provider packages without an exact version").toEqual([]);
  });
});

const MODEL_PATH = "src/lib/ai/model.ts";

/** The text of `model.ts`. A missing file is the first thing to report, not a read error. */
function readModel(): string {
  expect(existsSync(join(REPO_ROOT, MODEL_PATH)), `${MODEL_PATH} must exist`).toBe(true);
  return readFileSync(join(REPO_ROOT, MODEL_PATH), "utf8");
}

// The syntax checks use the TypeScript compiler API that the `typescript` package ships (`typescript/sync`
// talks to the native compiler over a pipe), the same way as chat-contract.test.ts. No new dependency.
let sharedApi: API | undefined;
let sourceCount = 0;

afterAll(() => {
  sharedApi?.close();
});

/**
 * Parses `source` and hands its syntax tree to `use`. The tree is only valid while `use` runs. The
 * extension (`ts` by default) picks the language variant: `tsx` for JSX, `mjs` for plain JavaScript.
 */
function withSourceFile<T>(source: string, use: (file: SourceFile) => T, extension = "ts"): T {
  sharedApi ??= new API({ cwd: REPO_ROOT });
  sourceCount += 1;
  using lease = sharedApi.createSourceFile(
    `/virtual/model-contract-${sourceCount}.${extension}`,
    source,
  );
  return use(lease.sourceFile);
}

function* walk(node: Node): Generator<Node> {
  yield node;
  for (const child of node.childrenIter()) yield* walk(child);
}

/** Whether `source` has `import "server-only";` as a statement of its own. */
function hasServerOnlyMark(source: string): boolean {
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

/** The allowlisted model IDs written as string literals in `source`. Comments do not count. */
function modelIdLiterals(source: string): string[] {
  const ids = new Set<string>(PROVIDERS.flatMap((provider) => [...MODEL_ALLOWLIST[provider]]));
  return withSourceFile(source, (file) => {
    const found: string[] = [];
    for (const node of walk(file)) {
      if ((isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) && ids.has(node.text)) {
        found.push(node.text);
      }
    }
    return found;
  });
}

/** How many calls of the form `z.object(...)` `source` holds. Comments and strings do not count. */
function zodObjectCalls(source: string): number {
  return withSourceFile(source, (file) => {
    let count = 0;
    for (const node of walk(file)) {
      if (
        isCallExpression(node) &&
        isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "object" &&
        isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "z"
      ) {
        count += 1;
      }
    }
    return count;
  });
}

describe("server-only mark of model.ts (5.1)", { timeout: 120_000 }, () => {
  it('has `import "server-only"` as a statement of its own', () => {
    expect(hasServerOnlyMark(readModel())).toBe(true);
  });

  /** Imports model.ts in a child Node process, with the type stripping the scripts use. */
  function importModel(extraArgs: readonly string[]) {
    readModel();
    return runCommand(
      [
        resolveTool("node"),
        ...extraArgs,
        "--input-type=module",
        "--eval",
        `await import(${JSON.stringify(`./${MODEL_PATH}`)});`,
      ],
      { cwd: REPO_ROOT },
    );
  }

  it("fails to load under the default conditions, and the output names server-only", () => {
    const result = importModel([]);

    expect(result.spawnError).toBeNull();
    expect(result.status, "default conditions: status").not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("server-only");
  });

  it("loads under the react-server condition", () => {
    const result = importModel(["--conditions=react-server"]);

    expect(result.spawnError).toBeNull();
    expect(result.status, `react-server: status (stderr: ${result.stderr.slice(0, 500)})`).toBe(0);
  });

  it("finds no mark in a file without one (control)", () => {
    expect(hasServerOnlyMark('import { z } from "zod";\nexport const a = 1;')).toBe(false);
  });
});

describe("model.ts writes no model ID and has one schema (1.8, 2.8)", { timeout: 1000 }, () => {
  it("has no allowlisted model ID as a string literal", () => {
    expect(modelIdLiterals(readModel())).toEqual([]);
  });

  it("holds exactly one z.object schema", () => {
    expect(zodObjectCalls(readModel())).toBe(1);
  });

  it("finds a typed model ID and counts each schema (control)", () => {
    const id = MODEL_ALLOWLIST.anthropic[0];
    const source = [
      `// ${MODEL_ALLOWLIST.openai[0]} in a comment and z.object( in a comment do not count`,
      `const a = ${JSON.stringify(id)};`,
      "const b = z.object({});",
      "const c = z.object({ d: z.string() });",
      'const e = other.object({}); const f = "z.object(";',
    ].join("\n");
    expect({ ids: modelIdLiterals(source), schemas: zodObjectCalls(source) }).toEqual({
      ids: [id],
      schemas: 2,
    });
  });
});

// ---------------------------------------------------------------------------------------------------
// Scans of the provider creation and of the environment reads. They keep the settings in
// one place: only `model.ts` builds a cloud provider and reads the five variables, and only
// `instrumentation.ts` may touch the environment object, for `process.env.NEXT_RUNTIME` alone. Each scan
// reads the syntax tree, so a word in a comment or in a string does not count. They guard against ordinary
// regressions, not against a rewrite that sets out to evade them (a name held in a variable and used as an
// index, `x[name]`, is out of reach; tasks.md, 脅威の範囲).
// ---------------------------------------------------------------------------------------------------

const SELF_PATH = "tests/unit/model-contract.test.ts";
const INSTRUMENTATION_PATH = "src/instrumentation.ts";
const FIXTURE_PATH = "tests/fixtures/model-scans/uses-provider-and-env.txt";
const SCANNED_DIRECTORIES = ["src", "scripts", "tests"] as const;
// Scan A covers the code that runs in the app and in the manual scripts. A test copies the whole
// environment into a child process on purpose (tests/unit/helpers/sandbox.ts), which is a hand-over and
// not a read, so the tests are covered by scans B and C only.
const REACH_DIRECTORIES = ["src", "scripts"] as const;
// The fixtures hold inputs for self-checks, which may name anything.
const UNSCANNED_PREFIXES = ["tests/fixtures/"] as const;
// Files that are parsed as code.
const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/** The five variables that `model.ts` reads (ADR 6-8). */
const ENVIRONMENT_VARIABLES: ReadonlySet<string> = new Set([
  "AI_PROVIDER",
  "AI_MODEL",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
]);

/** The factories that build a cloud provider. `createOpenAICompatible` (the Ollama connection) is another name. */
const PROVIDER_FACTORIES: ReadonlySet<string> = new Set([
  "createOpenAI",
  "createAnthropic",
  "createGoogleGenerativeAI",
]);

/** A module specifier of one of the three cloud provider packages, or of a sub-path of one. `@ai-sdk/openai-compatible` is another package. */
const PROVIDER_PACKAGE = /^@ai-sdk\/(?:openai|anthropic|google)(?:\/.*)?$/;

/** One match inside a source text: the 1-based line and the name the scan reports. */
interface Hit {
  readonly line: number;
  readonly name: string;
}

/** A way to reach an environment object; `nextRuntime` marks the `process.env` of `process.env.NEXT_RUNTIME`. */
interface ReachHit extends Hit {
  readonly nextRuntime: boolean;
}

interface SourceScan {
  /** Scan A: every property access, string index, or destructuring that takes `env` from a value. */
  readonly reaches: readonly ReachHit[];
  /** Scan B: every property access, string index, or destructuring that takes one of the five variables by name. */
  readonly nameReads: readonly Hit[];
  /** Scan C: every call of a cloud provider factory, and every module specifier of a cloud provider package. */
  readonly creations: readonly Hit[];
}

/** The text of a string literal or a template without substitutions, or `undefined` for any other node. */
function literalText(node: Node): string | undefined {
  return isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node) ? node.text : undefined;
}

/**
 * The property that a destructuring element takes: `env` in `{ env }` and in `{ env: e }`, and
 * `AI_MODEL` in `{ AI_MODEL }`. A rest element (`{ ...rest }`), an array pattern and a computed key take no
 * property by name.
 */
function destructuredName(element: BindingElement): string | undefined {
  if (!isObjectBindingPattern(element.parent) || element.dotDotDotToken !== undefined) {
    return undefined;
  }
  const key = element.propertyName ?? element.name;
  if (key === undefined) return undefined;
  return isIdentifier(key) ? key.text : literalText(key);
}

/** Whether the `.env` access `access` is the `process.env` of `process.env.NEXT_RUNTIME` or `process.env["NEXT_RUNTIME"]`. */
function isNextRuntimeRead(access: PropertyAccessExpression): boolean {
  if (!isIdentifier(access.expression) || access.expression.text !== "process") return false;
  const outer = access.parent;
  if (isPropertyAccessExpression(outer)) return outer.name.text === "NEXT_RUNTIME";
  return (
    isElementAccessExpression(outer) && literalText(outer.argumentExpression) === "NEXT_RUNTIME"
  );
}

/** The name that a call uses for its function: `f` in `f(x)` and in `object.f(x)`. */
function calledName(call: CallExpression): string | undefined {
  const callee = call.expression;
  if (isIdentifier(callee)) return callee.text;
  return isPropertyAccessExpression(callee) ? callee.name.text : undefined;
}

/**
 * The module name that `node` loads or re-exports, as the string literal node that names it: the `from "x"`
 * of an import or an export, `import x = require("x")`, `import("x")` and `require("x")` calls, and the
 * `vi.mock("x")` and `vi.doMock("x")` calls of a test, which stand in for the module. A package name written in
 * some other place (a list of dependency names, say) loads nothing.
 */
function loadedModule(node: Node): Node | undefined {
  if (isImportDeclaration(node) || isExportDeclaration(node)) return node.moduleSpecifier;
  if (isExternalModuleReference(node)) return node.expression;
  if (!isCallExpression(node)) return undefined;
  const callee = node.expression;
  const mocks =
    isPropertyAccessExpression(callee) &&
    isIdentifier(callee.expression) &&
    callee.expression.text === "vi" &&
    (callee.name.text === "mock" || callee.name.text === "doMock");
  const loads =
    mocks ||
    callee.kind === SyntaxKind.ImportKeyword ||
    (isIdentifier(callee) && callee.text === "require");
  return loads ? node.arguments[0] : undefined;
}

/**
 * Scans one source text for the three scans at once, so that a file is parsed once. The accesses are
 * property accesses (`x.name`), string indexes (`x["name"]`) and destructuring (`{ name } = x`); the keys of
 * an object literal (`{ AI_PROVIDER: "" }`) and every other string are values being passed, not reads. The
 * hits of each scan come sorted by line.
 */
function scanSource(source: string, extension: string): SourceScan {
  return withSourceFile(
    source,
    (file) => {
      const reaches: ReachHit[] = [];
      const nameReads: Hit[] = [];
      const creations: Hit[] = [];
      const lineOf = (node: Node) =>
        file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      /** Records the access `shown`, which takes the property `key` by name, on the line of `at`. */
      const recordAccess = (
        at: Node,
        shown: Node,
        key: string | undefined,
        nextRuntime = false,
      ) => {
        if (key === "env") {
          reaches.push({ line: lineOf(at), name: shown.getText(file), nextRuntime });
        }
        if (key !== undefined && ENVIRONMENT_VARIABLES.has(key)) {
          nameReads.push({ line: lineOf(at), name: key });
        }
      };
      for (const node of walk(file)) {
        if (isPropertyAccessExpression(node)) {
          recordAccess(node.name, node, node.name.text, isNextRuntimeRead(node));
        } else if (isElementAccessExpression(node)) {
          recordAccess(node.argumentExpression, node, literalText(node.argumentExpression));
        } else if (isBindingElement(node)) {
          recordAccess(node, node, destructuredName(node));
        } else if (isCallExpression(node)) {
          const factory = calledName(node);
          if (factory !== undefined && PROVIDER_FACTORIES.has(factory)) {
            creations.push({ line: lineOf(node), name: `${factory}(` });
          }
        }
        const loaded = loadedModule(node);
        const specifier = loaded === undefined ? undefined : literalText(loaded);
        if (loaded !== undefined && specifier !== undefined && PROVIDER_PACKAGE.test(specifier)) {
          creations.push({ line: lineOf(loaded), name: JSON.stringify(specifier) });
        }
      }
      const byLine = (a: Hit, b: Hit) => a.line - b.line;
      return {
        reaches: reaches.sort(byLine),
        nameReads: nameReads.sort(byLine),
        creations: creations.sort(byLine),
      };
    },
    extension,
  );
}

/** The extension that picks the parser for a path; a file that is not code (the `.txt` fixture) is parsed as TypeScript. */
function parserExtension(path: string): string {
  return CODE_FILE.test(path) ? path.slice(path.lastIndexOf(".") + 1) : "ts";
}

const sourceScans = new Map<string, SourceScan>();

/** The scans of one repository file. A file is parsed once per run, for all three scans. */
function scanFile(path: string): SourceScan {
  let scan = sourceScans.get(path);
  if (scan === undefined) {
    scan = scanSource(readFileSync(join(REPO_ROOT, path), "utf8"), parserExtension(path));
    sourceScans.set(path, scan);
  }
  return scan;
}

/** The code files under `directories`, fixtures left out. Each rule below owns its exceptions (`model.ts`, `instrumentation.ts`). */
function codeFiles(directories: readonly string[]): string[] {
  return scannedFiles(REPO_ROOT, directories, [], UNSCANNED_PREFIXES).filter((file) =>
    CODE_FILE.test(file),
  );
}

/** The files that scan A reads: the code of the app and of the manual scripts. */
function reachFiles(): string[] {
  return codeFiles(REACH_DIRECTORIES);
}

/** The files that scans B and C read: all the code of the three directories. */
function guardedFiles(): string[] {
  return codeFiles(SCANNED_DIRECTORIES);
}

/** What scan A reports for `path`: nothing for `model.ts`, and everything but `process.env.NEXT_RUNTIME` for `instrumentation.ts`. */
function reportedReaches(path: string, reaches: readonly ReachHit[]): readonly ReachHit[] {
  if (path === MODEL_PATH) return [];
  return path === INSTRUMENTATION_PATH ? reaches.filter((reach) => !reach.nextRuntime) : reaches;
}

/** What scans B and C report for `path`: nothing for `model.ts`, the one place that reads the variables and builds the providers. */
function reportedHits(path: string, hits: readonly Hit[]): readonly Hit[] {
  return path === MODEL_PATH ? [] : hits;
}

function toFindings(path: string, hits: readonly Hit[]): Finding[] {
  return hits.map(({ line, name }) => ({ path, line, name }));
}

/** Scan A over `files`, with the exceptions of `reportedReaches`. */
function findReaches(files: readonly string[]): Finding[] {
  return files.flatMap((path) => toFindings(path, reportedReaches(path, scanFile(path).reaches)));
}

/** Scan B over `files`, with the exception of `reportedHits`. */
function findNameReads(files: readonly string[]): Finding[] {
  return files.flatMap((path) => toFindings(path, reportedHits(path, scanFile(path).nameReads)));
}

/** Scan C over `files`, with the exception of `reportedHits`. */
function findCreations(files: readonly string[]): Finding[] {
  return files.flatMap((path) => toFindings(path, reportedHits(path, scanFile(path).creations)));
}

// What each scan must find in the fixture, fixed here from the fixture text (lines 5 to 23 hold the forms
// to find, lines 27 to 39 the forms to leave alone) and not read back from the scans.
const FIXTURE_REACHES: readonly Finding[] = [
  { path: FIXTURE_PATH, line: 5, name: "process.env" },
  { path: FIXTURE_PATH, line: 6, name: "process.env" },
  { path: FIXTURE_PATH, line: 7, name: "process.env" },
  { path: FIXTURE_PATH, line: 9, name: "process.env" },
  { path: FIXTURE_PATH, line: 10, name: "import.meta.env" },
  { path: FIXTURE_PATH, line: 11, name: "globalThis.process.env" },
  { path: FIXTURE_PATH, line: 12, name: "Deno.env" },
  { path: FIXTURE_PATH, line: 13, name: "Bun.env" },
  { path: FIXTURE_PATH, line: 14, name: 'runtime["env"]' },
  { path: FIXTURE_PATH, line: 15, name: "env" },
  // Line 27 hands the environment to a child process; it is allowed in a test because scan A does not run on tests/.
  { path: FIXTURE_PATH, line: 27, name: "process.env" },
];

const FIXTURE_NAME_READS: readonly Finding[] = [
  { path: FIXTURE_PATH, line: 5, name: "AI_PROVIDER" },
  { path: FIXTURE_PATH, line: 6, name: "AI_MODEL" },
  { path: FIXTURE_PATH, line: 8, name: "OPENAI_API_KEY" },
  { path: FIXTURE_PATH, line: 9, name: "ANTHROPIC_API_KEY" },
  { path: FIXTURE_PATH, line: 10, name: "AI_PROVIDER" },
  { path: FIXTURE_PATH, line: 11, name: "GOOGLE_GENERATIVE_AI_API_KEY" },
  { path: FIXTURE_PATH, line: 16, name: "AI_MODEL" },
  { path: FIXTURE_PATH, line: 17, name: "OPENAI_API_KEY" },
];

const FIXTURE_CREATIONS: readonly Finding[] = [
  { path: FIXTURE_PATH, line: 18, name: "createOpenAI(" },
  { path: FIXTURE_PATH, line: 19, name: "createAnthropic(" },
  { path: FIXTURE_PATH, line: 20, name: "createGoogleGenerativeAI(" },
  { path: FIXTURE_PATH, line: 21, name: '"@ai-sdk/openai"' },
  { path: FIXTURE_PATH, line: 22, name: '"@ai-sdk/anthropic"' },
  { path: FIXTURE_PATH, line: 23, name: '"@ai-sdk/google"' },
];

describe("each scan finds the forms in the fixture and leaves the others alone (7.8)", {
  timeout: 1000,
}, () => {
  // The fixture is read with no exception applied, so a missing or empty fixture fails on the mismatch, not on a read error.
  it("scan A reports each way to reach an environment object, by line", () => {
    expect(findReaches([FIXTURE_PATH])).toEqual(FIXTURE_REACHES);
  });

  it("scan B reports each read of one of the five variables by name, by line", () => {
    expect(findNameReads([FIXTURE_PATH])).toEqual(FIXTURE_NAME_READS);
  });

  it("scan C reports each provider factory call and provider package specifier, by line", () => {
    expect(findCreations([FIXTURE_PATH])).toEqual(FIXTURE_CREATIONS);
  });
});

// The first scan of the repository parses every code file through the compiler API (about 0.1 s alone), and
// the other tests of these blocks reuse the result; the limit leaves room for a loaded machine.
describe("provider creation is written only in model.ts (5.3)", { timeout: 5000 }, () => {
  it("calls no provider factory and loads no provider package outside model.ts", () => {
    const findings = findCreations(guardedFiles());
    expect(
      findings,
      describeFindings(
        "A cloud provider is created or its package is loaded outside src/lib/ai/model.ts (build every model with selectModel):",
        findings,
      ),
    ).toEqual([]);
  });

  it("finds the factories and the packages in model.ts, so that its exception is what keeps the list empty (control)", () => {
    readModel();
    expect(scanFile(MODEL_PATH).creations.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "createOpenAI(",
        "createAnthropic(",
        "createGoogleGenerativeAI(",
        '"@ai-sdk/openai"',
        '"@ai-sdk/anthropic"',
        '"@ai-sdk/google"',
      ]),
    );
  });

  it.each([
    ["a static import", 'import { createOpenAI } from "@ai-sdk/openai";'],
    ["a type-only import", 'import type { OpenAIProvider } from "@ai-sdk/openai";'],
    ["a re-export", 'export { createAnthropic } from "@ai-sdk/anthropic";'],
    ["an import of a sub-path", 'import { x } from "@ai-sdk/google/internal";'],
    ["a dynamic import", 'const sdk = await import("@ai-sdk/google");'],
    ["a require call", 'const sdk = require("@ai-sdk/openai");'],
    ["an import-equals", 'import sdk = require("@ai-sdk/anthropic");'],
    ["a vi.mock of a package", 'vi.mock("@ai-sdk/openai");'],
    ["a vi.doMock of a package", 'vi.doMock("@ai-sdk/google", () => ({}));'],
    ["a call of a factory", "const make = createGoogleGenerativeAI({ apiKey });"],
    ["a call of a factory held by an object", "const make = sdk.createOpenAI({ apiKey });"],
  ])("finds %s (control)", (_name, source) => {
    expect(scanSource(source, "ts").creations).not.toEqual([]);
  });

  it.each([
    ["a list of package names", 'const names = ["@ai-sdk/openai", "@ai-sdk/anthropic"];'],
    ["a word in a comment", "// createOpenAI( and an import of @ai-sdk/google\nconst a = 1;"],
    ["the OpenAI-compatible package", 'import { x } from "@ai-sdk/openai-compatible";'],
    [
      "another AI SDK package",
      'import { streamText } from "ai";\nimport { y } from "@ai-sdk/provider";',
    ],
  ])("leaves %s alone (control)", (_name, source) => {
    expect(scanSource(source, "ts").creations).toEqual([]);
  });
});

describe("environment reads are in model.ts only (5.2, 6.3)", { timeout: 5000 }, () => {
  it("reaches no environment object in src or scripts outside model.ts, and in instrumentation.ts none but process.env.NEXT_RUNTIME", () => {
    const findings = findReaches(reachFiles());
    expect(
      findings,
      describeFindings(
        "An environment object is reached outside src/lib/ai/model.ts (read the settings through selectModel; src/instrumentation.ts may read process.env.NEXT_RUNTIME only):",
        findings,
      ),
    ).toEqual([]);
  });

  it("reads none of the five variables by name in src, scripts or tests outside model.ts", () => {
    const findings = findNameReads(guardedFiles());
    expect(
      findings,
      describeFindings(
        "AI_PROVIDER, AI_MODEL or an API key variable is read by name outside src/lib/ai/model.ts (pass values as object keys; read them through selectModel):",
        findings,
      ),
    ).toEqual([]);
  });

  it("reaches the process environment in model.ts, so that its exception is what keeps the list empty (control)", () => {
    readModel();
    expect(scanFile(MODEL_PATH).reaches.map(({ name }) => name)).toContain("process.env");
  });
});

describe("the scans reach the code they are about (5.2, 5.3)", { timeout: 1000 }, () => {
  // Without this, a mistyped directory or extension would make the empty lists above prove nothing.
  it("scans B and C cover the code in src, scripts and tests, this file included and the fixtures left out", () => {
    const files = guardedFiles();
    expect(files).toEqual(
      expect.arrayContaining([
        "src/lib/ai/basics.ts",
        "src/app/chat.tsx",
        "scripts/hello.ts",
        "scripts/check-model-ids.mjs",
        "tests/unit/llm-call-basics.test.ts",
        SELF_PATH,
      ]),
    );
    // The prefix is written out here and not taken from the constant that the scan uses. The gate
    // fixtures under tests/fixtures/gate/ are .ts files that hold no environment read; they must stay out.
    expect(files).toContain("tests/unit/helpers/sandbox.ts");
    expect(files.filter((file) => file.startsWith("tests/fixtures/"))).toEqual([]);
  });

  it("scan A covers the code in src and scripts, in each of .ts, .tsx and .mjs, and not tests", () => {
    const files = reachFiles();
    expect(files).toEqual(
      expect.arrayContaining([
        "src/lib/ai/basics.ts",
        "src/app/chat.tsx",
        "scripts/hello.ts",
        "scripts/check-model-ids.mjs",
      ]),
    );
    expect(files.filter((file) => file.startsWith("tests/"))).toEqual([]);
  });
});

/** The names that scan A reports for `source`, when it is the file `path`. */
function reachNames(path: string, source: string): string[] {
  return reportedReaches(path, scanSource(source, "ts").reaches).map(({ name }) => name);
}

describe("instrumentation.ts may read process.env.NEXT_RUNTIME and nothing else (5.2)", {
  timeout: 1000,
}, () => {
  // These run on text as if it were that file, so that each form is checked whatever the file holds today.
  it.each([
    ["the dot form", 'if (process.env.NEXT_RUNTIME === "nodejs") { start(); }'],
    ["the index form", 'if (process.env["NEXT_RUNTIME"] === "nodejs") { start(); }'],
  ])("allows %s", (_name, source) => {
    expect(reachNames(INSTRUMENTATION_PATH, source)).toEqual([]);
  });

  it.each([
    ["another variable", "const home = process.env.HOME;", ["process.env"]],
    ["one of the five variables", "const provider = process.env.AI_PROVIDER;", ["process.env"]],
    ["the whole object", "const all = Object.entries(process.env);", ["process.env"]],
    ["another object that has an env", "const r = other.env.NEXT_RUNTIME;", ["other.env"]],
    ["a destructured env", "const { env } = process;", ["env"]],
    [
      "NEXT_RUNTIME beside another variable",
      "const a = process.env.NEXT_RUNTIME; const b = process.env.HOME;",
      ["process.env"],
    ],
  ])("rejects %s", (_name, source, expected) => {
    expect(reachNames(INSTRUMENTATION_PATH, source)).toEqual(expected);
  });

  it("reports process.env.NEXT_RUNTIME in every other file of src and scripts", () => {
    const source = 'if (process.env.NEXT_RUNTIME === "nodejs") { start(); }';
    expect(reachNames("src/app/api/chat/route.ts", source)).toEqual(["process.env"]);
    expect(reachNames("scripts/hello.ts", source)).toEqual(["process.env"]);
  });

  it("reports nothing in model.ts, which reads the environment", () => {
    expect(reachNames(MODEL_PATH, "const all = process.env;")).toEqual([]);
  });

  it("scans the real instrumentation.ts, whose one reach is process.env.NEXT_RUNTIME (control)", () => {
    // Without this, the empty repository list of scan A would prove nothing about the exception it grants.
    expect(
      existsSync(join(REPO_ROOT, INSTRUMENTATION_PATH)),
      `${INSTRUMENTATION_PATH} must exist`,
    ).toBe(true);
    expect(reachFiles()).toContain(INSTRUMENTATION_PATH);
    expect(
      scanFile(INSTRUMENTATION_PATH).reaches.map(({ name, nextRuntime }) => ({
        name,
        nextRuntime,
      })),
    ).toEqual([{ name: "process.env", nextRuntime: true }]);
  });
});

describe("the syntax scans read code and nothing else (5.2)", { timeout: 1000 }, () => {
  it("does not count a word in a comment or in a string", () => {
    const source = [
      "// process.env.AI_PROVIDER and const { env } = process",
      'const text = "process.env.AI_MODEL";',
      "/* x.OPENAI_API_KEY and y[`env`] */",
    ].join("\n");
    expect(scanSource(source, "ts")).toEqual({ reaches: [], nameReads: [], creations: [] });
  });

  it.each([
    ["a property access", "const a = settings.AI_MODEL;"],
    ["an optional property access", "const a = settings?.AI_MODEL;"],
    ["a string index", 'const a = settings["AI_MODEL"];'],
    ["a template index", "const a = settings[`AI_MODEL`];"],
    ["a destructured name", "const { AI_MODEL } = settings;"],
    ["a renamed destructured name", "const { AI_MODEL: model } = settings;"],
    ["a destructured string key", 'const { "AI_MODEL": model } = settings;'],
    ["a destructured parameter", "function pick({ AI_MODEL }: Settings) { return AI_MODEL; }"],
  ])("finds %s as a read of AI_MODEL (control)", (_name, source) => {
    expect(scanSource(source, "ts").nameReads).toEqual([{ line: 1, name: "AI_MODEL" }]);
  });

  it("leaves a rest element, an array pattern, a type member and an object key alone", () => {
    const source = [
      "const { ...AI_MODEL } = settings;",
      "const [AI_PROVIDER] = list;",
      "type T = { AI_MODEL: string; env: string };",
      'const o = { AI_PROVIDER: "x", env: {}, OPENAI_API_KEY };',
    ].join("\n");
    expect(scanSource(source, "ts")).toEqual({ reaches: [], nameReads: [], creations: [] });
  });

  it.each([
    ["a .ts file", "src/lib/ai/basics.ts", "ts"],
    ["a .tsx file", "src/app/chat.tsx", "tsx"],
    ["a .mjs file", "scripts/check-model-ids.mjs", "mjs"],
    ["the .txt fixture, which is TypeScript text", FIXTURE_PATH, "ts"],
  ])("parses %s as %s", (_name, path, extension) => {
    expect(parserExtension(path)).toBe(extension);
  });

  it("parses JSX in a .tsx file, and a shebang line in a .mjs file (control)", () => {
    // Read as .ts, this attribute is garbage that yields no string index, so the hit shows the .tsx parse.
    const jsx = scanSource('const a = <Comp prop={settings["AI_MODEL"]} />;', "tsx");
    expect(jsx.nameReads).toEqual([{ line: 1, name: "AI_MODEL" }]);
    const script = scanSource("#!/usr/bin/env node\nconst a = process.env.AI_MODEL;", "mjs");
    expect(script.nameReads).toEqual([{ line: 2, name: "AI_MODEL" }]);
    expect(script.reaches).toEqual([{ line: 2, name: "process.env", nextRuntime: false }]);
  });

  it("reports each hit on the line of its property, in a chain over several lines", () => {
    const source = ["const a = process", "  .env", "  .AI_PROVIDER;"].join("\n");
    const scan = scanSource(source, "ts");
    expect(scan.reaches).toEqual([{ line: 2, name: "process\n  .env", nextRuntime: false }]);
    expect(scan.nameReads).toEqual([{ line: 3, name: "AI_PROVIDER" }]);
  });

  it("sorts the hits by line when the tree order is not the line order", () => {
    // The outer access `.AI_PROVIDER` (line 3) comes before the inner `.AI_MODEL` (line 2) in the tree.
    const source = ["const a = settings", "  .AI_MODEL", "  .AI_PROVIDER;"].join("\n");
    expect(scanSource(source, "ts").nameReads).toEqual([
      { line: 2, name: "AI_MODEL" },
      { line: 3, name: "AI_PROVIDER" },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------------
// The variable list that learners copy, and the one place each entry gets its model from (4.1, 4.2,
// 4.3). `.env.example` is read as text, line by line; the code is read as a syntax tree like the scans above.
// ---------------------------------------------------------------------------------------------------

const ENV_EXAMPLE_PATH = ".env.example";
const ALLOWLIST_PATH = "src/lib/ai/model-allowlist.ts";

/** One assignment line of `.env.example`, with the comment lines right above it as its description. */
interface EnvExampleEntry {
  readonly name: string;
  /** Whether the line has the `=` of an assignment; a bare name is not one. */
  readonly assigns: boolean;
  readonly value: string;
  readonly description: string;
}

/**
 * The assignments of an env file, in order. A comment line (`#`) belongs to the next assignment when no
 * blank line comes between them; a blank line ends a description.
 */
function envExampleEntries(text: string): EnvExampleEntry[] {
  const entries: EnvExampleEntry[] = [];
  let comments: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") {
      comments = [];
    } else if (line.startsWith("#")) {
      comments.push(line.slice(1).trim());
    } else {
      const equals = line.indexOf("=");
      const name = equals === -1 ? line : line.slice(0, equals).trim();
      const value = equals === -1 ? "" : line.slice(equals + 1).trim();
      entries.push({ name, assigns: equals !== -1, value, description: comments.join(" ") });
      comments = [];
    }
  }
  return entries;
}

/** What 5.6 asks of `.env.example`, as a list of problems; an empty list is a pass. */
function envExampleProblems(text: string): string[] {
  const entries = envExampleEntries(text);
  const problems: string[] = [];
  const names = entries.map(({ name }) => name).sort();
  const expected = [...ENVIRONMENT_VARIABLES].sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    problems.push(`names: expected exactly ${expected.join(", ")}, found ${names.join(", ")}`);
  }
  for (const { name, assigns, value } of entries) {
    if (!assigns) problems.push(`${name}: not an assignment; write NAME=`);
    if (value !== "") problems.push(`${name}: has a value; write the name only`);
  }
  if (entries.some(({ name }) => name === "OLLAMA_BASE_URL")) {
    problems.push(
      "OLLAMA_BASE_URL: the Ollama address is fixed in ollama.ts and read from no variable",
    );
  }
  // The defaults of 1.2 and 1.3, in the words a learner reads: an empty provider is ollama, and an empty
  // model is the default of the chosen provider.
  const provider = entries.find(({ name }) => name === "AI_PROVIDER");
  if (provider !== undefined && !/\bempty means ollama\b/i.test(provider.description)) {
    problems.push('AI_PROVIDER: the description must say "Empty means ollama"');
  }
  const model = entries.find(({ name }) => name === "AI_MODEL");
  if (model !== undefined && !model.description.includes(ALLOWLIST_PATH)) {
    problems.push(`AI_MODEL: the description must point to ${ALLOWLIST_PATH}`);
  }
  if (model !== undefined && !/\bchosen provider\b/i.test(model.description)) {
    problems.push(
      'AI_MODEL: the description must say the allowlist is that of the "chosen provider"',
    );
  }
  if (model !== undefined && !/\bempty means the default\b/i.test(model.description)) {
    problems.push('AI_MODEL: the description must say "Empty means the default"');
  }
  return problems;
}

describe(".env.example lists the five variables by name only (5.6)", { timeout: 1000 }, () => {
  it("holds the five names with no value, no OLLAMA_BASE_URL, and an AI_MODEL description that points to the allowlist", () => {
    expect(envExampleProblems(readFileSync(join(REPO_ROOT, ENV_EXAMPLE_PATH), "utf8"))).toEqual([]);
  });

  const valid = [
    "# AI_PROVIDER: openai | anthropic | google | ollama. Empty means ollama.",
    "AI_PROVIDER=",
    `# A value of the allowlist of the chosen provider (${ALLOWLIST_PATH}). Empty means the default.`,
    "AI_MODEL=",
    "",
    "OPENAI_API_KEY=",
    "ANTHROPIC_API_KEY=",
    "GOOGLE_GENERATIVE_AI_API_KEY=",
  ];

  it("passes a file that meets 5.6 (control)", () => {
    expect(envExampleProblems(valid.join("\n"))).toEqual([]);
  });

  it.each([
    [
      "an extra OLLAMA_BASE_URL line",
      [...valid, "OLLAMA_BASE_URL="],
      ["names:", "OLLAMA_BASE_URL:"],
    ],
    ["a missing key line", valid.filter((line) => !line.startsWith("GOOGLE_")), ["names:"]],
    [
      "a bare name with no =",
      valid.map((line) => (line === "AI_PROVIDER=" ? "AI_PROVIDER" : line)),
      ["AI_PROVIDER: not an assignment"],
    ],
    [
      "an AI_PROVIDER description without the ollama default",
      valid.map((line) => line.replace(" Empty means ollama.", "")),
      ["AI_PROVIDER: the description"],
    ],
    [
      "an AI_MODEL description without the chosen provider",
      valid.map((line) => line.replace("of the chosen provider", "")),
      ["AI_MODEL: the description must say the allowlist"],
    ],
    [
      "an AI_MODEL description without the default",
      valid.map((line) => line.replace(" Empty means the default.", "")),
      ['AI_MODEL: the description must say "Empty'],
    ],
    [
      "a value",
      valid.map((line) => (line === "AI_PROVIDER=" ? "AI_PROVIDER=ollama" : line)),
      ["AI_PROVIDER: has a value"],
    ],
    [
      "an AI_MODEL description without the path",
      valid.map((line) => line.replace(` (${ALLOWLIST_PATH})`, "")),
      ["AI_MODEL:"],
    ],
    [
      "the path only in a description cut off by a blank line",
      valid.flatMap((line) => (line === "AI_MODEL=" ? ["", line] : [line])),
      [
        "AI_MODEL: the description must point",
        "AI_MODEL: the description must say",
        "AI_MODEL: the description must say",
      ],
    ],
  ])("rejects %s (control)", (_name, lines, prefixes) => {
    const problems = envExampleProblems(lines.join("\n"));
    expect(
      problems.map((problem) => prefixes.some((prefix) => problem.startsWith(prefix))),
    ).toEqual(problems.map(() => true));
    expect(problems.length).toBe(prefixes.length);
  });
});

const OLLAMA_PATH = "src/lib/ai/ollama.ts";
const OLLAMA_FACTORY = "createOllamaModel";

/** Scan D: the lines that call `createOllamaModel`, as `f(x)` or `object.f(x)`. Comments, imports and references do not count. */
function ollamaModelCalls(source: string, extension: string): Hit[] {
  return withSourceFile(
    source,
    (file) => {
      const hits: Hit[] = [];
      for (const node of walk(file)) {
        if (isCallExpression(node) && calledName(node) === OLLAMA_FACTORY) {
          const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
          hits.push({ line, name: `${OLLAMA_FACTORY}(` });
        }
      }
      return hits.sort((a, b) => a.line - b.line);
    },
    extension,
  );
}

/** Scan D over `files`: nothing for `model.ts`, which builds the Ollama model, and `ollama.ts`, which defines it. */
function findOllamaModelCalls(files: readonly string[]): Finding[] {
  return files.flatMap((path) =>
    path === MODEL_PATH || path === OLLAMA_PATH
      ? []
      : toFindings(
          path,
          ollamaModelCalls(readFileSync(join(REPO_ROOT, path), "utf8"), parserExtension(path)),
        ),
  );
}

describe("createOllamaModel is called in model.ts only (4.3)", { timeout: 5000 }, () => {
  it("finds each call in the fixture by line, and leaves the import and the reference alone", () => {
    expect(findOllamaModelCalls([FIXTURE_PATH])).toEqual([
      { path: FIXTURE_PATH, line: 42, name: "createOllamaModel(" },
      { path: FIXTURE_PATH, line: 43, name: "createOllamaModel(" },
    ]);
  });

  it("calls createOllamaModel nowhere in src or scripts but model.ts", () => {
    const findings = findOllamaModelCalls(reachFiles());
    expect(
      findings,
      describeFindings(
        "createOllamaModel is called outside src/lib/ai/model.ts (get the model from selectModelFromEnv):",
        findings,
      ),
    ).toEqual([]);
  });

  it("finds the call in model.ts, so that its exception is what keeps the list empty (control)", () => {
    expect(ollamaModelCalls(readModel(), "ts")).not.toEqual([]);
  });
});

const ROUTE_PATH = "src/app/api/chat/route.ts";
/** The mise tasks of the manual scripts that call a model (`eval` is spec 007). */
const MANUAL_MODEL_TASKS = ["hello", "extract", "agent", "eval"] as const;

/**
 * The five entries that call a model: the chat route, and the script that each manual task runs.
 * The scripts come from the `run` line of each task (`mise tasks ls --json`), so that the check follows what a
 * learner starts; nothing here runs a task.
 */
function entryPaths(): string[] {
  const scripts = MANUAL_MODEL_TASKS.map((name) => {
    const script = taskArgv(name).at(-1);
    if (script === undefined) throw new Error(`mise task "${name}" names no script`);
    return script;
  });
  return [ROUTE_PATH, ...scripts];
}

/** A module specifier of `model.ts`: the `@/` alias or a relative path, with or without `.ts`. */
const MODEL_MODULE = /(?:^@\/|\/)lib\/ai\/model(?:\.ts)?$/;
/** A module specifier of `ollama.ts`, written the same ways. */
const OLLAMA_MODULE = /(?:^@\/|\/|^\.\/)(?:lib\/ai\/)?ollama(?:\.ts)?$/;

/** How an entry gets its model: whether it imports `selectModelFromEnv` as a value from `model.ts`, and the `ollama.ts` specifiers it loads in any form. */
function entryImports(source: string): {
  selectsFromEnv: boolean;
  ollamaLoads: string[];
} {
  return withSourceFile(source, (file) => {
    let selectsFromEnv = false;
    const ollamaLoads: string[] = [];
    for (const node of walk(file)) {
      if (
        isImportDeclaration(node) &&
        isStringLiteral(node.moduleSpecifier) &&
        MODEL_MODULE.test(node.moduleSpecifier.text) &&
        node.importClause !== undefined &&
        node.importClause.phaseModifier === undefined &&
        node.importClause.namedBindings !== undefined &&
        isNamedImports(node.importClause.namedBindings) &&
        node.importClause.namedBindings.elements.some(
          (element) => !element.isTypeOnly && element.name.text === "selectModelFromEnv",
        )
      ) {
        selectsFromEnv = true;
      }
      const loaded = loadedModule(node);
      const specifier = loaded === undefined ? undefined : literalText(loaded);
      if (specifier !== undefined && OLLAMA_MODULE.test(specifier)) ollamaLoads.push(specifier);
    }
    return { selectsFromEnv, ollamaLoads };
  });
}

// Reading the four tasks starts `mise tasks ls` four times (well under a second each).
describe("the five entries get their model from selectModelFromEnv (4.1, 4.2)", {
  timeout: 10_000,
}, () => {
  it("finds five distinct entries: the route, and four scripts under scripts/ that exist", () => {
    const paths = entryPaths();
    expect(new Set(paths).size).toBe(5);
    for (const path of paths.slice(1)) {
      expect(path, "a manual task runs a script under scripts/").toMatch(/^scripts\/[^/]+\.ts$/);
    }
    expect(paths.filter((path) => !existsSync(join(REPO_ROOT, path)))).toEqual([]);
  });

  it("each entry imports selectModelFromEnv from model.ts and does not load ollama.ts", () => {
    const paths = entryPaths();
    const found = Object.fromEntries(
      paths.map((path) => [path, entryImports(readFileSync(join(REPO_ROOT, path), "utf8"))]),
    );
    expect(found).toEqual(
      Object.fromEntries(paths.map((path) => [path, { selectsFromEnv: true, ollamaLoads: [] }])),
    );
  });

  it.each([
    ["the alias form", 'import { selectModelFromEnv } from "@/lib/ai/model";'],
    [
      "the relative form of a script",
      'import { selectModelFromEnv } from "../src/lib/ai/model.ts";',
    ],
  ])("accepts %s (control)", (_name, source) => {
    expect(entryImports(source)).toEqual({ selectsFromEnv: true, ollamaLoads: [] });
  });

  it.each([
    ["a type-only import", 'import type { selectModelFromEnv } from "@/lib/ai/model";'],
    ["a type-only element", 'import { type selectModelFromEnv } from "@/lib/ai/model";'],
    ["another module", 'import { selectModelFromEnv } from "@/lib/ai/model-startup";'],
    ["another name", 'import { selectModel } from "../src/lib/ai/model.ts";'],
  ])("does not count %s as the selection (control)", (_name, source) => {
    expect(entryImports(source).selectsFromEnv).toBe(false);
  });

  it.each([
    ["the alias form", 'import { createOllamaModel } from "@/lib/ai/ollama";', "@/lib/ai/ollama"],
    [
      "the relative form of a script",
      'import { OLLAMA_MODEL_ID } from "../src/lib/ai/ollama.ts";',
      "../src/lib/ai/ollama.ts",
    ],
    ["a dynamic import", 'const m = await import("./ollama.ts");', "./ollama.ts"],
  ])("reports %s of ollama.ts (control)", (_name, source, specifier) => {
    expect(entryImports(source).ollamaLoads).toEqual([specifier]);
  });

  it("does not count the OpenAI-compatible package or a word in a comment as ollama.ts (control)", () => {
    const source = [
      'import { createOpenAICompatible } from "@ai-sdk/openai-compatible";',
      '// import { createOllamaModel } from "@/lib/ai/ollama";',
    ].join("\n");
    expect(entryImports(source).ollamaLoads).toEqual([]);
  });
});
