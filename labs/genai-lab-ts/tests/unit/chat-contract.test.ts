import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, resolve, sep } from "node:path";
import type { CallExpression, Node, SourceFile } from "typescript/ast";
import { ModifierFlags, SyntaxKind } from "typescript/ast";
import {
  isCallExpression,
  isElementAccessExpression,
  isExportAssignment,
  isExportDeclaration,
  isExpressionStatement,
  isExternalModuleReference,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isMetaProperty,
  isNamedExports,
  isNamedImports,
  isNoSubstitutionTemplateLiteral,
  isNumericLiteral,
  isPropertyAccessExpression,
  isReturnStatement,
  isStringLiteral,
  isTemplateHead,
  isTemplateMiddleOrTemplateTail,
  isTypeReferenceNode,
  isVariableStatement,
} from "typescript/ast/is";
import { API } from "typescript/sync";
import { afterAll, describe, expect, it } from "vitest";
import { MODEL_ALLOWLIST, PROVIDERS } from "@/lib/ai/model-allowlist";
import { expectGateSuccess, resolveTool, runCommand, taskRun } from "./helpers/sandbox";

/**
 * Contract of the Ollama connection and of the chat modules that a behavior test cannot show (spec 003,
 * 1.1, 1.7, 3.8, 7.1, 7.2, 7.3): the Ollama connection is defined in one file, its model ID comes from the
 * allowlist and nowhere else, it reads no environment variable, and it carries the `server-only` mark;
 * `chat.ts` creates no provider and no model; `chat.ts` and `chat-request.ts` carry the `server-only`
 * mark; the chat route only hands the request and the model that `model.ts` selects to `handleChatRequest`;
 * and no file under `src/` but the chat screen has the `"use client"` directive.
 * The checks read the source as text or as a syntax tree, or load a module in a child Node process. Nothing
 * here imports one of these modules into the test process or calls a model.
 *
 * It also checks the two mise tasks of stage 3, `dev` and `e2e:all`, and where they are and are not
 * reachable from. The CI step that runs `e2e:all` is checked in
 * `hooks-config.test.ts`, next to the other CI checks.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const OLLAMA_PATH = "src/lib/ai/ollama.ts";
const MODEL_PATH = "src/lib/ai/model.ts";
const HELLO_PATH = "scripts/hello.ts";
const SELF_PATH = "tests/unit/chat-contract.test.ts";

function readText(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

/** The text of `ollama.ts`. A missing file is the first thing to report, not a read error. */
function readOllama(): string {
  expect(existsSync(join(REPO_ROOT, OLLAMA_PATH)), `${OLLAMA_PATH} must exist`).toBe(true);
  return readText(OLLAMA_PATH);
}

// The syntax checks parse source text with the TypeScript compiler API that the `typescript` package already
// ships (`typescript/sync` talks to the native compiler over a pipe, so it needs neither the network nor a new
// dependency). The files are only read as text: they are never imported into this process.
let sharedApi: API | undefined;
let sourceCount = 0;

afterAll(() => {
  sharedApi?.close();
});

/** Parses `source` and hands its syntax tree to `use`. The tree is only valid while `use` runs. */
function withSourceFile<T>(
  source: string,
  use: (file: SourceFile) => T,
  extension: "ts" | "tsx" = "ts",
): T {
  sharedApi ??= new API({ cwd: REPO_ROOT });
  sourceCount += 1;
  using lease = sharedApi.createSourceFile(
    `/virtual/chat-contract-${sourceCount}.${extension}`,
    source,
  );
  return use(lease.sourceFile);
}

function* walk(node: Node): Generator<Node> {
  yield node;
  for (const child of node.childrenIter()) yield* walk(child);
}

/** The value imports (not `import type`, not renamed) that `file` takes from `moduleName`. */
function namedImports(file: SourceFile, moduleName: string): string[] {
  const names: string[] = [];
  for (const statement of file.statements) {
    if (!isImportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (!isStringLiteral(specifier) || specifier.text !== moduleName) continue;
    const clause = statement.importClause;
    if (clause === undefined || clause.phaseModifier !== undefined) continue;
    const bindings = clause.namedBindings;
    if (bindings === undefined || !isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (!element.isTypeOnly && element.propertyName === undefined) names.push(element.name.text);
    }
  }
  return names;
}

// Where the Ollama definition lives. The two marks are what only `ollama.ts` may contain.
const SCANNED_DIRECTORIES = ["src", "scripts", "tests"] as const;
// The fixtures hold inputs for the gate self-checks, which may name anything (plan review r2 L9). This test
// file holds the marks as the strings it searches for.
const UNSCANNED_PREFIXES = ["tests/fixtures/"] as const;
const DEFINITION_MARKS = ["createOpenAICompatible(", "11434"] as const;

function marksIn(text: string): string[] {
  return DEFINITION_MARKS.filter((mark) => text.includes(mark));
}

/** Every file under src, scripts and tests, as a repository-relative path with `/` separators. */
function scannedFiles(): string[] {
  const files: string[] = [];
  for (const directory of SCANNED_DIRECTORIES) {
    for (const entry of readdirSync(join(REPO_ROOT, directory), {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile()) continue;
      files.push(relative(REPO_ROOT, join(entry.parentPath, entry.name)).split(sep).join("/"));
    }
  }
  return files.filter(
    (file) => file !== SELF_PATH && !UNSCANNED_PREFIXES.some((prefix) => file.startsWith(prefix)),
  );
}

/**
 * Why `source` does not take its model from model.ts: the stage 6 form imports `selectModelFromEnv` from model.ts
 * and loads nothing from ollama.ts. The stage 2 to 5 form (`createOllamaModel` and `OLLAMA_MODEL_ID` from
 * ollama.ts) is refused since the hello task switched the script (006 task 4.3).
 */
function helloModelProblems(source: string): string[] {
  return withSourceFile(source, (file) => {
    const fromModel = namedImports(file, "../src/lib/ai/model.ts");
    const loadsOllama = moduleSpecifiers(file).some((name) => /(^|\/)ollama(\.ts)?$/.test(name));
    const stage6 = fromModel.length === 1 && fromModel[0] === "selectModelFromEnv" && !loadsOllama;
    return stage6
      ? []
      : ["does not import selectModelFromEnv from model.ts (and nothing from ollama.ts)"];
  });
}

describe("the Ollama definition is in one file (7.2)", () => {
  it("keeps the address and the model factory out of every other file in src, scripts and tests", () => {
    const files = scannedFiles();
    const offenders = files
      .filter((file) => file !== OLLAMA_PATH)
      .flatMap((file) => marksIn(readText(file)).map((mark) => `${file}: ${mark}`));
    expect(offenders).toEqual([]);

    // The scan must actually reach the two files it is about, or the empty list above proves nothing.
    expect(files, "the scan must reach the Ollama file").toContain(OLLAMA_PATH);
    expect(files, "the scan must reach the hello script").toContain(HELLO_PATH);
  });

  it("finds both marks in ollama.ts, so that the scan is not looking for text that nothing has", () => {
    expect(marksIn(readOllama())).toEqual([...DEFINITION_MARKS]);
  });

  it("finds each mark in a file that has it, and none in a file that has not (control)", () => {
    expect(marksIn('createOpenAICompatible({ baseURL: "http://localhost:11434/v1" })')).toEqual([
      ...DEFINITION_MARKS,
    ]);
    expect(marksIn('const url = "http://localhost:11434/v1";')).toEqual(["11434"]);
    expect(marksIn("const model = createOpenAICompatible({});")).toEqual([
      "createOpenAICompatible(",
    ]);
    expect(marksIn("export const model = createOllamaModel();")).toEqual([]);
  });

  it("is used by the hello script, which takes its model from model.ts (006: 4.1, 5.4)", () => {
    expect(helloModelProblems(readText(HELLO_PATH))).toEqual([]);
  });

  describe("controls: the hello check accepts each form it allows and refuses the rest", {
    timeout: 1000,
  }, () => {
    const FROM_MODEL = 'import { selectModelFromEnv } from "../src/lib/ai/model.ts";';
    const FROM_OLLAMA =
      'import { createOllamaModel, OLLAMA_MODEL_ID } from "../src/lib/ai/ollama.ts";';

    it("accepts the stage 6 form, the model from model.ts", () => {
      expect(helloModelProblems(FROM_MODEL)).toEqual([]);
    });

    it.each([
      ["no model import at all", "const model = undefined;"],
      ["the stage 2 to 5 form, the model from ollama.ts", FROM_OLLAMA],
      [
        "the stage 2 to 5 form, spread over two import statements",
        'import { createOllamaModel } from "../src/lib/ai/ollama.ts";\nimport { OLLAMA_MODEL_ID } from "../src/lib/ai/ollama.ts";',
      ],
      [
        "only the model factory of ollama.ts",
        'import { createOllamaModel } from "../src/lib/ai/ollama.ts";',
      ],
      ["both modules", `${FROM_MODEL}\n${FROM_OLLAMA}`],
      [
        "a stage 6 import beside a namespace import of ollama.ts",
        `${FROM_MODEL}\nimport * as ollama from "../src/lib/ai/ollama.ts";`,
      ],
      [
        "a type-only import of the selector",
        'import type { selectModelFromEnv } from "../src/lib/ai/model.ts";',
      ],
      ["another name from model.ts", 'import { selectModel } from "../src/lib/ai/model.ts";'],
    ])("refuses %s", (_name, source) => {
      expect(helloModelProblems(source)).not.toEqual([]);
    });
  });
});

/** Why `source` does not define OLLAMA_MODEL_ID as exactly `MODEL_ALLOWLIST.ollama[0]` from the allowlist file. */
function modelIdProblems(source: string): string[] {
  return withSourceFile(source, (file) => {
    const declarations = file.statements
      .filter(isVariableStatement)
      .flatMap((statement) => [...statement.declarationList.declarations])
      .filter(
        (declaration) =>
          isIdentifier(declaration.name) && declaration.name.text === "OLLAMA_MODEL_ID",
      );
    if (declarations.length !== 1) return ["OLLAMA_MODEL_ID must be declared exactly once"];

    const problems: string[] = [];
    const initializer = declarations[0]?.initializer;
    const isAllowlistEntry =
      initializer !== undefined &&
      isElementAccessExpression(initializer) &&
      isNumericLiteral(initializer.argumentExpression) &&
      initializer.argumentExpression.text === "0" &&
      isPropertyAccessExpression(initializer.expression) &&
      initializer.expression.name.text === "ollama" &&
      isIdentifier(initializer.expression.expression) &&
      initializer.expression.expression.text === "MODEL_ALLOWLIST";
    if (!isAllowlistEntry) problems.push("the initializer is not MODEL_ALLOWLIST.ollama[0]");
    if (!namedImports(file, "./model-allowlist.ts").includes("MODEL_ALLOWLIST")) {
      problems.push("MODEL_ALLOWLIST is not imported from ./model-allowlist.ts");
    }
    return problems;
  });
}

describe("the model ID comes from the allowlist only (7.1, 7.2)", () => {
  it("initializes OLLAMA_MODEL_ID with MODEL_ALLOWLIST.ollama[0] and nothing else", () => {
    expect(modelIdProblems(readOllama())).toEqual([]);
  });

  const ALLOWLIST_IMPORT = 'import { MODEL_ALLOWLIST } from "./model-allowlist.ts";';
  it.each([
    [
      "a model ID typed by hand",
      `${ALLOWLIST_IMPORT}\nexport const OLLAMA_MODEL_ID = "typed-by-hand";`,
      "the initializer is not MODEL_ALLOWLIST.ollama[0]",
    ],
    [
      "an entry of another provider",
      `${ALLOWLIST_IMPORT}\nexport const OLLAMA_MODEL_ID = MODEL_ALLOWLIST.openai[0];`,
      "the initializer is not MODEL_ALLOWLIST.ollama[0]",
    ],
    [
      "another entry of the ollama list",
      `${ALLOWLIST_IMPORT}\nexport const OLLAMA_MODEL_ID = MODEL_ALLOWLIST.ollama[1];`,
      "the initializer is not MODEL_ALLOWLIST.ollama[0]",
    ],
    [
      "an assertion around the entry",
      `${ALLOWLIST_IMPORT}\nexport const OLLAMA_MODEL_ID = MODEL_ALLOWLIST.ollama[0] as string;`,
      "the initializer is not MODEL_ALLOWLIST.ollama[0]",
    ],
    [
      "a fallback after the entry",
      `${ALLOWLIST_IMPORT}\nexport const OLLAMA_MODEL_ID = MODEL_ALLOWLIST.ollama[0] ?? "x";`,
      "the initializer is not MODEL_ALLOWLIST.ollama[0]",
    ],
    [
      "a local list that shadows the allowlist",
      'const MODEL_ALLOWLIST = { ollama: ["x"] };\nexport const OLLAMA_MODEL_ID = MODEL_ALLOWLIST.ollama[0];',
      "MODEL_ALLOWLIST is not imported from ./model-allowlist.ts",
    ],
    [
      "an allowlist imported from another file",
      'import { MODEL_ALLOWLIST } from "./other.ts";\nexport const OLLAMA_MODEL_ID = MODEL_ALLOWLIST.ollama[0];',
      "MODEL_ALLOWLIST is not imported from ./model-allowlist.ts",
    ],
    [
      "an allowlist imported as a type only",
      'import type { MODEL_ALLOWLIST } from "./model-allowlist.ts";\nexport const OLLAMA_MODEL_ID = MODEL_ALLOWLIST.ollama[0];',
      "MODEL_ALLOWLIST is not imported from ./model-allowlist.ts",
    ],
    [
      "an allowlist imported under another name",
      'import { MODEL_ALLOWLIST as LIST } from "./model-allowlist.ts";\nexport const OLLAMA_MODEL_ID = LIST.ollama[0];',
      "the initializer is not MODEL_ALLOWLIST.ollama[0]",
    ],
    [
      "no declaration",
      `${ALLOWLIST_IMPORT}\nexport const OTHER = MODEL_ALLOWLIST.ollama[0];`,
      "OLLAMA_MODEL_ID must be declared exactly once",
    ],
    [
      "two declarations",
      `${ALLOWLIST_IMPORT}\nconst OLLAMA_MODEL_ID = "x";\nexport { OLLAMA_MODEL_ID as ID };\nexport const OLLAMA_MODEL_ID = MODEL_ALLOWLIST.ollama[0];`,
      "OLLAMA_MODEL_ID must be declared exactly once",
    ],
  ])("refuses %s", (_name, source, reason) => {
    expect(modelIdProblems(source)).toContain(reason);
  });

  it("accepts the declared shape, with or without a type annotation (control)", () => {
    const annotated = [
      'import { type AllowedModelId, MODEL_ALLOWLIST } from "./model-allowlist.ts";',
      'export const OLLAMA_MODEL_ID: AllowedModelId<"ollama"> = MODEL_ALLOWLIST.ollama[0];',
    ].join("\n");
    expect(modelIdProblems(annotated)).toEqual([]);
    expect(
      modelIdProblems(
        `${ALLOWLIST_IMPORT}\nexport const OLLAMA_MODEL_ID = MODEL_ALLOWLIST.ollama[0];`,
      ),
    ).toEqual([]);
  });
});

// What reads the environment in a module: `process.env`, `import.meta.env`, and the runtimes' own handles
// (`Deno.env`, `Bun.env`). Comments do not count, because the syntax tree has no comment nodes to walk.
const ENVIRONMENT_NAMES = new Set(["process", "env", "globalThis", "Deno", "Bun"]);

function environmentReads(source: string): string[] {
  return withSourceFile(source, (file) => {
    const reads = new Set<string>();
    for (const node of walk(file)) {
      if (isMetaProperty(node)) reads.add("import.meta");
      if (isIdentifier(node) && ENVIRONMENT_NAMES.has(node.text)) reads.add(node.text);
    }
    return [...reads];
  });
}

describe("ollama.ts reads no environment variable (7.3)", () => {
  it("has no process, env, import.meta, globalThis, Deno, or Bun in its code", () => {
    expect(environmentReads(readOllama())).toEqual([]);
  });

  it.each([
    ["process.env", "const url = process.env.OLLAMA_URL;", "process"],
    ["a destructured env", "const { env } = process;", "env"],
    ["import.meta.env", "const url = import.meta.env.OLLAMA_URL;", "import.meta"],
    ["globalThis", "const url = globalThis.process;", "globalThis"],
    ["Deno.env", 'const url = Deno.env.get("OLLAMA_URL");', "Deno"],
    ["Bun.env", "const url = Bun.env.OLLAMA_URL;", "Bun"],
  ])("finds %s (control)", (_name, source, read) => {
    expect(environmentReads(source)).toContain(read);
  });

  it("finds nothing in a module that reads no environment, and ignores the words in comments (control)", () => {
    const source = [
      "// process.env is not read here.",
      "/** import.meta.env neither. */",
      'export const OLLAMA_BASE_URL = "http://example.test/v1";',
    ].join("\n");
    expect(environmentReads(source)).toEqual([]);
  });
});

describe("server-only mark of ollama.ts (1.7)", { timeout: 120_000 }, () => {
  it('has `import "server-only"` as a statement of its own', () => {
    const marked = withSourceFile(readOllama(), (file) =>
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

  /** Imports ollama.ts in a child Node process. The child runs Node's type stripping, as hello does. */
  function importOllama(extraArgs: readonly string[]) {
    expect(existsSync(join(REPO_ROOT, OLLAMA_PATH)), `${OLLAMA_PATH} must exist`).toBe(true);
    return runCommand(
      [
        resolveTool("node"),
        ...extraArgs,
        "--input-type=module",
        "--eval",
        `await import(${JSON.stringify(`./${OLLAMA_PATH}`)});`,
      ],
      { cwd: REPO_ROOT },
    );
  }

  it("fails to load under the default conditions, and the output names server-only", () => {
    const result = importOllama([]);

    expect(result.spawnError).toBeNull();
    expect(result.status, "default conditions: status").not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("server-only");
  });

  it("loads under the react-server condition", () => {
    const result = importOllama(["--conditions=react-server"]);

    expect(result.spawnError).toBeNull();
    expect(result.status, `react-server: status (stderr: ${result.stderr.slice(0, 500)})`).toBe(0);
  });
});

const CHAT_PATH = "src/lib/ai/chat.ts";
const CHAT_REQUEST_PATH = "src/lib/ai/chat-request.ts";

/** The text of a source file under src. A missing file is the first thing to report, not a read error. */
function readSource(path: string): string {
  expect(existsSync(join(REPO_ROOT, path)), `${path} must exist`).toBe(true);
  return readText(path);
}

/**
 * Every module name that `file` loads or re-exports: static imports (type-only ones too), `export ... from`,
 * `import x = require(...)`, `import(...)` and `require(...)` calls whose argument is a plain string.
 */
function moduleSpecifiers(file: SourceFile): string[] {
  const names: string[] = [];
  const add = (node: Node | undefined): void => {
    if (node !== undefined && (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node))) {
      names.push(node.text);
    }
  };
  for (const node of walk(file)) {
    if (isImportDeclaration(node) || isExportDeclaration(node)) {
      add(node.moduleSpecifier);
    } else if (isExternalModuleReference(node)) {
      add(node.expression);
    } else if (isCallExpression(node)) {
      const callee = node.expression;
      const loadsModule =
        callee.kind === SyntaxKind.ImportKeyword ||
        (isIdentifier(callee) && callee.text === "require");
      if (loadsModule) add(node.arguments[0]);
    }
  }
  return names;
}

/** What the model-injection rule refuses: a provider package, or the module that builds the Ollama model. */
function modelCreationImports(source: string): string[] {
  return withSourceFile(source, (file) =>
    moduleSpecifiers(file).filter(
      (name) => name.startsWith("@ai-sdk/") || /(^|\/)ollama(\.ts)?$/.test(name),
    ),
  );
}

describe("chat.ts does not create the model (1.1)", () => {
  it("imports no provider package and not ollama.ts", () => {
    expect(modelCreationImports(readSource(CHAT_PATH))).toEqual([]);
  });

  it("does import something, so that the check above is not reading an empty module list (control)", () => {
    const names = withSourceFile(readSource(CHAT_PATH), moduleSpecifiers);
    expect(names).toEqual(expect.arrayContaining(["ai", "server-only"]));
  });

  it.each([
    [
      "a static import of a provider",
      'import { createOpenAICompatible } from "@ai-sdk/openai-compatible";',
    ],
    ["a type import of a provider", 'import type { X } from "@ai-sdk/provider";'],
    ["a re-export from a provider", 'export * from "@ai-sdk/openai-compatible";'],
    ["a dynamic import of a provider", 'const mod = await import("@ai-sdk/openai-compatible");'],
    ["a require of a provider", 'const mod = require("@ai-sdk/openai-compatible");'],
    ["an import of ollama.ts", 'import { createOllamaModel } from "./ollama.ts";'],
    ["an import of ollama without the extension", 'import { createOllamaModel } from "./ollama";'],
    [
      "an import of ollama by its alias path",
      'import { createOllamaModel } from "@/lib/ai/ollama";',
    ],
  ])("finds %s (control)", (_name, source) => {
    expect(modelCreationImports(source)).not.toEqual([]);
  });

  it("accepts the modules that chat.ts is meant to use (control)", () => {
    const source = [
      'import "server-only";',
      'import { streamText } from "ai";',
      'import type { ModelObject } from "./basics.ts";',
      'import type { ChatMessage } from "./chat-request.ts";',
    ].join("\n");
    expect(modelCreationImports(source)).toEqual([]);
  });
});

describe.each([
  ["chat.ts", CHAT_PATH],
  ["chat-request.ts", CHAT_REQUEST_PATH],
])("server-only mark of %s (1.7)", { timeout: 120_000 }, (_name, path) => {
  it('has `import "server-only"` as a statement of its own', () => {
    const marked = withSourceFile(readSource(path), (file) =>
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

  /** Imports the module in a child Node process. The child runs Node's type stripping, as hello does. */
  function importModule(extraArgs: readonly string[]) {
    expect(existsSync(join(REPO_ROOT, path)), `${path} must exist`).toBe(true);
    return runCommand(
      [
        resolveTool("node"),
        ...extraArgs,
        "--input-type=module",
        "--eval",
        `await import(${JSON.stringify(`./${path}`)});`,
      ],
      { cwd: REPO_ROOT },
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
// The chat route. `src/app/api/chat/route.ts` is a
// thin layer: it hands the request and the model that `selectModelFromEnv()` selects to `handleChatRequest` and
// does nothing else. Validation, generation and logging live in `chat.ts`; `handleChatRequest` passes
// `request.signal` on, which is what satisfies 2.1 and 4.4. The route reads no environment variable itself:
// `selectModelFromEnv` in `model.ts` is the one place that does. It names no provider and no `ollama.ts`
// export. The checks read the route as a syntax tree: it is never imported into this process.
// ---------------------------------------------------------------------------------------------

const ROUTE_PATH = "src/app/api/chat/route.ts";
const ROUTE_DIRECTORY = posix.dirname(ROUTE_PATH);
/** The only bindings the route imports, as `importedBindings` writes them (sorted). */
const ROUTE_IMPORTS = [
  `handleChatRequest from ${CHAT_PATH}`,
  `selectModelFromEnv from ${MODEL_PATH}`,
];
const ALLOWLISTED_MODEL_IDS: readonly string[] = PROVIDERS.flatMap((provider) => [
  ...MODEL_ALLOWLIST[provider],
]);

/** The repository path that an import specifier names (`.ts` is added when it has no extension). A package stays as written. */
function importedPath(specifier: string, fromDirectory: string): string {
  let path: string;
  if (specifier.startsWith("@/")) path = posix.join("src", specifier.slice(2));
  else if (specifier.startsWith(".")) path = posix.join(fromDirectory, specifier);
  else return specifier;
  return /\.[cm]?[jt]sx?$/.test(path) ? path : `${path}.ts`;
}

/**
 * Every binding that `file` imports, as `<name> from <path>`. A form other than a plain named value
 * import (side effect, `import type`, default, namespace, renamed) shows as what it is, so that it never
 * equals an expected binding.
 */
function importedBindings(file: SourceFile, fromDirectory: string): string[] {
  const bindings: string[] = [];
  for (const statement of file.statements) {
    if (!isImportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    const target = isStringLiteral(specifier)
      ? importedPath(specifier.text, fromDirectory)
      : "<computed>";
    const clause = statement.importClause;
    const named = clause?.namedBindings;
    if (
      clause === undefined ||
      clause.phaseModifier !== undefined ||
      clause.name !== undefined ||
      named === undefined ||
      !isNamedImports(named)
    ) {
      bindings.push(`<side effect, type-only, default or namespace import> from ${target}`);
      continue;
    }
    for (const element of named.elements) {
      const plain = !element.isTypeOnly && element.propertyName === undefined;
      const imported = (element.propertyName ?? element.name).text;
      bindings.push(`${imported}${plain ? "" : " (type-only or renamed)"} from ${target}`);
    }
  }
  return bindings;
}

/** Why `source` does not import exactly `handleChatRequest` from chat.ts and `selectModelFromEnv` from model.ts. */
function routeImportProblems(source: string): string[] {
  return withSourceFile(source, (file) => {
    const problems: string[] = [];
    const bindings = importedBindings(file, ROUTE_DIRECTORY).toSorted();
    if (bindings.join("; ") !== ROUTE_IMPORTS.join("; ")) {
      problems.push(`imports [${bindings.join("; ")}] instead of [${ROUTE_IMPORTS.join("; ")}]`);
    }
    // `export ... from`, `import(...)` and `require(...)` also load a module without an import statement.
    const loads = moduleSpecifiers(file).length;
    if (loads !== file.statements.filter(isImportDeclaration).length) {
      problems.push("loads a module in a way other than an import statement");
    }
    return problems;
  });
}

/** The names that `file` exports: `*` for `export * from`, `default` for a default export. */
function exportedNames(source: string): string[] {
  return withSourceFile(source, (file) => {
    const names: string[] = [];
    for (const statement of file.statements) {
      if (isExportDeclaration(statement)) {
        const clause = statement.exportClause;
        if (clause === undefined) names.push("*");
        else if (isNamedExports(clause)) names.push(...clause.elements.map((e) => e.name.text));
        else names.push(clause.name.text);
        continue;
      }
      if (isExportAssignment(statement)) {
        names.push("default");
        continue;
      }
      const children = [...statement.childrenIter()];
      if (!children.some((child) => child.kind === SyntaxKind.ExportKeyword)) continue;
      if (children.some((child) => child.kind === SyntaxKind.DefaultKeyword)) {
        names.push("default");
      } else if (isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          names.push(isIdentifier(declaration.name) ? declaration.name.text : "<pattern>");
        }
      } else {
        names.push(children.find(isIdentifier)?.text ?? "<unnamed>");
      }
    }
    return names;
  });
}

/** A type written as the bare name `name`, without type arguments. */
function isPlainType(node: Node | undefined, name: string): boolean {
  return (
    node !== undefined &&
    isTypeReferenceNode(node) &&
    isIdentifier(node.typeName) &&
    node.typeName.text === name &&
    node.typeArguments === undefined
  );
}

/** `callee(...)` with a plain identifier as callee and no type arguments, or undefined. */
function plainCall(node: Node | undefined, callee: string): CallExpression | undefined {
  return node !== undefined &&
    isCallExpression(node) &&
    isIdentifier(node.expression) &&
    node.expression.text === callee &&
    node.typeArguments === undefined &&
    node.questionDotToken === undefined
    ? node
    : undefined;
}

const NOT_THE_HAND_OFF =
  "the body is not the single statement `return handleChatRequest(request, selectModelFromEnv().model);`";

/**
 * Why `source` is not a file of imports and `export async function POST(request: Request): Promise<Response>`
 * whose body is the single statement `return handleChatRequest(request, selectModelFromEnv().model);`.
 */
function routeShapeProblems(source: string): string[] {
  return withSourceFile(source, (file) => {
    const problems: string[] = [];
    const strangers = file.statements
      .filter((statement) => !isImportDeclaration(statement) && !isFunctionDeclaration(statement))
      .map((statement) => SyntaxKind[statement.kind]);
    if (strangers.length > 0) {
      problems.push(`has statements other than imports and POST: ${strangers.join(", ")}`);
    }

    const functions = file.statements.filter(isFunctionDeclaration);
    const [declaration] = functions;
    if (functions.length !== 1 || declaration === undefined) {
      problems.push("does not declare exactly one function");
      return problems;
    }

    if (declaration.name?.text !== "POST") problems.push("the function is not named POST");
    const flags = declaration.modifierFlags;
    if ((flags & ModifierFlags.Export) === 0 || (flags & ModifierFlags.Default) !== 0) {
      problems.push("POST is not declared as a named `export`");
    }
    if ((flags & ModifierFlags.Async) === 0) problems.push("POST is not async");
    if (declaration.asteriskToken !== undefined || declaration.typeParameters !== undefined) {
      problems.push("POST is a generator or has type parameters");
    }

    const [parameter, ...otherParameters] = declaration.parameters;
    const takesRequest =
      parameter !== undefined &&
      otherParameters.length === 0 &&
      isIdentifier(parameter.name) &&
      parameter.name.text === "request" &&
      parameter.dotDotDotToken === undefined &&
      parameter.questionToken === undefined &&
      parameter.initializer === undefined &&
      isPlainType(parameter.type, "Request");
    if (!takesRequest) problems.push("the only parameter is not `request: Request`");

    const returnType = declaration.type;
    const returnsResponse =
      returnType !== undefined &&
      isTypeReferenceNode(returnType) &&
      isIdentifier(returnType.typeName) &&
      returnType.typeName.text === "Promise" &&
      returnType.typeArguments?.length === 1 &&
      isPlainType(returnType.typeArguments[0], "Response");
    if (!returnsResponse) problems.push("the return type is not `Promise<Response>`");

    const body = declaration.body?.statements ?? [];
    const [only] = body;
    const call =
      body.length === 1 && only !== undefined && isReturnStatement(only)
        ? plainCall(only.expression, "handleChatRequest")
        : undefined;
    const [first, second] = call?.arguments ?? [];
    // The second argument is `selectModelFromEnv().model`: the `model` property of a plain call without
    // arguments, so that the selection is neither kept in a variable nor passed whole.
    const selectedModel =
      second !== undefined &&
      isPropertyAccessExpression(second) &&
      second.questionDotToken === undefined &&
      isIdentifier(second.name) &&
      second.name.text === "model" &&
      plainCall(second.expression, "selectModelFromEnv")?.arguments.length === 0;
    const handsOff =
      call !== undefined &&
      call.arguments.length === 2 &&
      first !== undefined &&
      isIdentifier(first) &&
      first.text === "request" &&
      selectedModel;
    if (!handsOff) problems.push(NOT_THE_HAND_OFF);
    return problems;
  });
}

/** The allowlisted model IDs that occur inside a string or a template text of `source`. Comments are not code. */
function modelIdStrings(source: string): string[] {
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

const GOOD_ROUTE = [
  'import { handleChatRequest } from "@/lib/ai/chat";',
  'import { selectModelFromEnv } from "@/lib/ai/model";',
  "",
  "export async function POST(request: Request): Promise<Response> {",
  "  return handleChatRequest(request, selectModelFromEnv().model);",
  "}",
  "",
].join("\n");

/** `GOOD_ROUTE` with `from` replaced by `to`. Fails when `from` is not there, so that no control is a no-op. */
function mutated(from: string, to: string): string {
  expect(GOOD_ROUTE, `GOOD_ROUTE must contain ${from}`).toContain(from);
  return GOOD_ROUTE.replace(from, to);
}

describe("the chat route is only a hand-off (2.1, 4.4, 7.1, 7.3; 006: 4.1, 4.8, 5.4)", () => {
  it("exports POST and nothing else", () => {
    expect(exportedNames(readSource(ROUTE_PATH))).toEqual(["POST"]);
  });

  it("imports handleChatRequest from chat.ts and selectModelFromEnv from model.ts, and nothing else", () => {
    expect(withSourceFile(readSource(ROUTE_PATH), (file) => moduleSpecifiers(file))).not.toEqual(
      [],
    );
    expect(routeImportProblems(readSource(ROUTE_PATH))).toEqual([]);
  });

  it("imports no provider package and not ollama.ts (006: 4.1, 5.4)", () => {
    expect(modelCreationImports(readSource(ROUTE_PATH))).toEqual([]);
  });

  it("is `export async function POST(request: Request): Promise<Response>` with the one-statement body", () => {
    expect(routeShapeProblems(readSource(ROUTE_PATH))).toEqual([]);
  });

  it("has no model ID in a string (7.1)", () => {
    expect(modelIdStrings(readSource(ROUTE_PATH))).toEqual([]);
  });

  it("reads no environment variable (7.3)", () => {
    expect(environmentReads(readSource(ROUTE_PATH))).toEqual([]);
  });

  describe("controls: each check refuses what it is about, and accepts the declared route", () => {
    it("accepts the declared route", () => {
      expect(exportedNames(GOOD_ROUTE)).toEqual(["POST"]);
      expect(routeImportProblems(GOOD_ROUTE)).toEqual([]);
      expect(routeShapeProblems(GOOD_ROUTE)).toEqual([]);
      expect(modelIdStrings(GOOD_ROUTE)).toEqual([]);
      expect(environmentReads(GOOD_ROUTE)).toEqual([]);
    });

    it("accepts the other ways to write the same two imports (relative path, `.ts` extension)", () => {
      const source = [
        'import { handleChatRequest } from "../../../lib/ai/chat.ts";',
        'import { selectModelFromEnv } from "../../../lib/ai/model";',
      ].join("\n");
      expect(routeImportProblems(source)).toEqual([]);
    });

    it.each([
      [
        "a route config constant",
        `${GOOD_ROUTE}export const runtime = "nodejs";`,
        ["POST", "runtime"],
      ],
      ["a second handler as a re-export", `${GOOD_ROUTE}export { POST as GET };`, ["POST", "GET"]],
      ["a star re-export", `${GOOD_ROUTE}export * from "./other";`, ["POST", "*"]],
      [
        "a namespace re-export",
        `${GOOD_ROUTE}export * as other from "./other";`,
        ["POST", "other"],
      ],
      ["a default export", `${GOOD_ROUTE}export default POST;`, ["POST", "default"]],
      [
        "a default function",
        mutated("export async function POST", "export default async function POST"),
        ["default"],
      ],
      ["a type export", `${GOOD_ROUTE}export interface Options {}`, ["POST", "Options"]],
      ["a destructured export", `${GOOD_ROUTE}export const { a } = o;`, ["POST", "<pattern>"]],
      ["a class", `${GOOD_ROUTE}export class Helper {}`, ["POST", "Helper"]],
      ["no export at all", mutated("export async function", "async function"), []],
    ])("finds the exports of %s", (_name, source, names) => {
      expect(source).not.toBe(GOOD_ROUTE);
      expect(exportedNames(source)).toEqual(names);
    });

    it.each([
      [
        "an import of ./chat, which is not chat.ts",
        mutated('"@/lib/ai/chat"', '"./chat"'),
        "handleChatRequest from src/app/api/chat/chat.ts",
      ],
      [
        "the selection from another module",
        mutated('"@/lib/ai/model"', '"@/lib/ai/ollama"'),
        "selectModelFromEnv from src/lib/ai/ollama.ts",
      ],
      [
        "an extra import of the Ollama factory",
        `import { createOllamaModel } from "@/lib/ai/ollama";\n${GOOD_ROUTE}`,
        "createOllamaModel from src/lib/ai/ollama.ts",
      ],
      [
        "an extra binding from model.ts",
        mutated("{ selectModelFromEnv }", "{ selectModel, selectModelFromEnv }"),
        "selectModel from src/lib/ai/model.ts",
      ],
      [
        "a type-only import",
        mutated("import { handleChatRequest }", "import type { handleChatRequest }"),
        "<side effect, type-only, default or namespace import> from src/lib/ai/chat.ts",
      ],
      [
        "a renamed import",
        mutated("{ handleChatRequest }", "{ handleChatRequest as handle }"),
        "handleChatRequest (type-only or renamed) from src/lib/ai/chat.ts",
      ],
      [
        "a default import",
        mutated("import { handleChatRequest }", "import handleChatRequest"),
        "<side effect, type-only, default or namespace import> from src/lib/ai/chat.ts",
      ],
      [
        "a namespace import",
        mutated("import { handleChatRequest }", "import * as chat"),
        "<side effect, type-only, default or namespace import> from src/lib/ai/chat.ts",
      ],
      [
        "an extra binding from chat.ts",
        mutated("{ handleChatRequest }", "{ CHAT_SYSTEM, handleChatRequest }"),
        "CHAT_SYSTEM from src/lib/ai/chat.ts",
      ],
      [
        "a server-only import",
        `import "server-only";\n${GOOD_ROUTE}`,
        "<side effect, type-only, default or namespace import> from server-only",
      ],
      [
        "a provider import",
        `import { createOpenAICompatible } from "@ai-sdk/openai-compatible";\n${GOOD_ROUTE}`,
        "createOpenAICompatible from @ai-sdk/openai-compatible",
      ],
      [
        "a missing import",
        GOOD_ROUTE.replace('import { handleChatRequest } from "@/lib/ai/chat";\n', ""),
        "imports [selectModelFromEnv from src/lib/ai/model.ts]",
      ],
      [
        "an import of the same module twice",
        `import { handleChatRequest } from "@/lib/ai/chat";\n${GOOD_ROUTE}`,
        "imports [handleChatRequest from src/lib/ai/chat.ts; handleChatRequest from src/lib/ai/chat.ts; selectModelFromEnv from src/lib/ai/model.ts]",
      ],
    ])("refuses %s", (_name, source, reason) => {
      expect(source).not.toBe(GOOD_ROUTE);
      expect(routeImportProblems(source)).toContainEqual(expect.stringContaining(reason));
    });

    it.each([
      ["a re-export", `${GOOD_ROUTE}export { x } from "./other";`],
      [
        "a dynamic import",
        mutated("selectModelFromEnv().model);", 'selectModelFromEnv(await import("./x")).model);'),
      ],
      ["a require call", `${GOOD_ROUTE}const x = require("./other");`],
    ])("refuses a module loaded by %s", (_name, source) => {
      expect(routeImportProblems(source)).toContain(
        "loads a module in a way other than an import statement",
      );
    });

    it.each([
      [
        "a function that is not async",
        mutated("export async function", "export function"),
        "POST is not async",
      ],
      [
        "a function that is not exported",
        mutated("export async function", "async function"),
        "POST is not declared as a named `export`",
      ],
      [
        "a default export",
        mutated("export async function POST", "export default async function POST"),
        "POST is not declared as a named `export`",
      ],
      ["another method", mutated("POST(", "GET("), "the function is not named POST"],
      [
        "a generator",
        mutated("async function POST", "async function* POST"),
        "POST is a generator or has type parameters",
      ],
      [
        "a type parameter",
        mutated("POST(", "POST<T>("),
        "POST is a generator or has type parameters",
      ],
      [
        "another parameter name",
        mutated("request: Request", "req: Request"),
        "the only parameter is not `request: Request`",
      ],
      [
        "another parameter type",
        mutated("request: Request", "request: NextRequest"),
        "the only parameter is not `request: Request`",
      ],
      [
        "no parameter type",
        mutated("request: Request", "request"),
        "the only parameter is not `request: Request`",
      ],
      [
        "an extra parameter",
        mutated("request: Request", "request: Request, context: unknown"),
        "the only parameter is not `request: Request`",
      ],
      [
        "a missing return type",
        mutated(": Promise<Response> {", " {"),
        "the return type is not `Promise<Response>`",
      ],
      [
        "another return type",
        mutated("Promise<Response>", "Promise<NextResponse>"),
        "the return type is not `Promise<Response>`",
      ],
      [
        "a return type that is not a promise",
        mutated("Promise<Response>", "Response"),
        "the return type is not `Promise<Response>`",
      ],
    ])("refuses %s", (_name, source, reason) => {
      expect(source).not.toBe(GOOD_ROUTE);
      expect(routeShapeProblems(source)).toContain(reason);
    });

    it.each([
      [
        "a statement before the return",
        mutated(
          "  return handleChatRequest",
          "  console.log(request.url);\n  return handleChatRequest",
        ),
      ],
      [
        "the model in a variable",
        mutated(
          "  return handleChatRequest(request, selectModelFromEnv().model);",
          "  const { model } = selectModelFromEnv();\n  return handleChatRequest(request, model);",
        ),
      ],
      [
        "the selection in a variable",
        mutated(
          "  return handleChatRequest(request, selectModelFromEnv().model);",
          "  const selected = selectModelFromEnv();\n  return handleChatRequest(request, selected.model);",
        ),
      ],
      [
        "the whole selection passed, not its model",
        mutated("selectModelFromEnv().model)", "selectModelFromEnv())"),
      ],
      [
        "another property of the selection",
        mutated("selectModelFromEnv().model", "selectModelFromEnv().modelId"),
      ],
      [
        "an optional chain on the model",
        mutated("selectModelFromEnv().model", "selectModelFromEnv()?.model"),
      ],
      [
        "an element access on the selection",
        mutated("selectModelFromEnv().model", 'selectModelFromEnv()["model"]'),
      ],
      [
        "the Ollama factory instead of the selection",
        mutated("selectModelFromEnv().model", "createOllamaModel()"),
      ],
      ["an awaited call", mutated("return handleChatRequest", "return await handleChatRequest")],
      ["no return", mutated("return handleChatRequest", "handleChatRequest")],
      [
        "an empty body",
        mutated("  return handleChatRequest(request, selectModelFromEnv().model);\n", ""),
      ],
      ["another callee", mutated("return handleChatRequest(", "return streamChat(")],
      [
        "a copied request",
        mutated("handleChatRequest(request,", "handleChatRequest(request.clone(),"),
      ],
      [
        "the selector passed, not called",
        mutated("selectModelFromEnv().model", "selectModelFromEnv.model"),
      ],
      [
        "the selector called with an argument",
        mutated("selectModelFromEnv()", "selectModelFromEnv(request)"),
      ],
      [
        "a third argument",
        mutated("selectModelFromEnv().model);", "selectModelFromEnv().model, 1);"),
      ],
      [
        "swapped arguments",
        mutated("(request, selectModelFromEnv().model)", "(selectModelFromEnv().model, request)"),
      ],
    ])("refuses %s", (_name, source) => {
      expect(source).not.toBe(GOOD_ROUTE);
      expect(routeShapeProblems(source)).toContain(NOT_THE_HAND_OFF);
    });

    it.each([
      ["a constant", `${GOOD_ROUTE}const PROMPT = "x";\n`],
      ["a route config export", `${GOOD_ROUTE}export const runtime = "nodejs";\n`],
      ["a module-level call", `console.log("loaded");\n${GOOD_ROUTE}`],
      ["a directive", `"use client";\n${GOOD_ROUTE}`],
    ])("refuses %s next to POST", (_name, source) => {
      expect(routeShapeProblems(source)).toContainEqual(
        expect.stringContaining("has statements other than imports and POST"),
      );
    });

    it.each(PROVIDERS)("finds the first %s model ID in a string", (provider) => {
      const id = MODEL_ALLOWLIST[provider][0];
      expect(modelIdStrings(`const model = "${id}";`)).toEqual([id]);
    });

    it("finds a model ID in each kind of string, and ignores a comment and a module name (controls)", () => {
      const id = MODEL_ALLOWLIST.ollama[0];
      expect(modelIdStrings(`const model = 'prefix-${id}';`)).toEqual([id]);
      expect(modelIdStrings(`const model = \`${id}\`;`)).toEqual([id]);
      expect(modelIdStrings(["const model = `", id, "$", "{suffix}`;"].join(""))).toEqual([id]);
      expect(
        modelIdStrings(["const model = `$", "{prefix}", id, "$", "{suffix}`;"].join("")),
      ).toEqual([id]);
      expect(modelIdStrings(`// ${id}\nconst model = selectModelFromEnv().model;`)).toEqual([]);
      expect(modelIdStrings('import { selectModelFromEnv } from "@/lib/ai/model";')).toEqual([]);
    });

    it("knows the allowlist it looks for, so that an empty result is not an empty list (control)", () => {
      expect(ALLOWLISTED_MODEL_IDS).toContain(MODEL_ALLOWLIST.ollama[0]);
      expect(ALLOWLISTED_MODEL_IDS.length).toBeGreaterThanOrEqual(PROVIDERS.length);
    });

    it("finds the environment read in a route that has one", () => {
      expect(
        environmentReads(
          mutated("selectModelFromEnv().model);", "selectModelFromEnv(process.env.X).model);"),
        ),
      ).toContain("process");
    });
  });
});

// ---------------------------------------------------------------------------------------------
// `"use client"`. The directive belongs to the interactive leaf, `src/app/chat.tsx`. This is a
// check on the other files: no file under `src/` outside the chat screen has it. It holds whether or not
// `chat.tsx` exists, and that `chat.tsx` has the directive is checked in repo-policy.test.ts.
// ---------------------------------------------------------------------------------------------

const CLIENT_COMPONENT_PATH = "src/app/chat.tsx";
const SOURCE_FILE_EXTENSION = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/** Whether `source` has the `"use client"` directive: a string statement among those that open the file. */
function hasUseClientDirective(source: string, extension: "ts" | "tsx" = "ts"): boolean {
  return withSourceFile(
    source,
    (file) => {
      for (const statement of file.statements) {
        if (!isExpressionStatement(statement) || !isStringLiteral(statement.expression))
          return false;
        if (statement.expression.text === "use client") return true;
      }
      return false;
    },
    extension,
  );
}

/** The files under `src/` that carry the directive. */
function filesWithUseClientDirective(): string[] {
  return scannedFiles().filter(
    (file) =>
      file.startsWith("src/") &&
      SOURCE_FILE_EXTENSION.test(file) &&
      hasUseClientDirective(readText(file), file.endsWith("x") ? "tsx" : "ts"),
  );
}

describe('"use client" is only in the chat screen (3.8)', () => {
  it("has no file under src/ with the directive except src/app/chat.tsx", () => {
    const files = scannedFiles().filter((file) => file.startsWith("src/"));
    // The scan must reach files that are always there, or the empty list below proves nothing.
    expect(files, "the scan must reach the page and the Ollama file").toEqual(
      expect.arrayContaining(["src/app/page.tsx", OLLAMA_PATH]),
    );
    expect(filesWithUseClientDirective().filter((file) => file !== CLIENT_COMPONENT_PATH)).toEqual(
      [],
    );
  });

  it.each([
    ["double quotes", '"use client";\nexport const A = 1;', true],
    ["single quotes", "'use client';\nexport const A = 1;", true],
    ["no semicolon", '"use client"\nexport const A = 1;', true],
    ["after another directive", "'use strict';\n\"use client\";\nexport const A = 1;", true],
    ["no directive", "export const A = 1;", false],
    ["an import first (not a directive)", 'import x from "y";\n"use client";', false],
    ["a comment", "// \"use client\"\n/* 'use client' */\nexport const A = 1;", false],
    ["a string constant", 'export const A = "use client";', false],
    ["a parenthesized string (not a directive)", '("use client");\nexport const A = 1;', false],
    ["another directive only", '"use server";\nexport const A = 1;', false],
    ["an empty file", "", false],
  ])("finds the directive in a file with %s (control)", (_name, source, expected) => {
    expect(hasUseClientDirective(source)).toBe(expected);
  });

  it("reads a component file with JSX (control)", () => {
    const source = '"use client";\nexport function A() {\n  return <div />;\n}\n';
    expect(hasUseClientDirective(source, "tsx")).toBe(true);
    expect(hasUseClientDirective(source.replace('"use client";\n', ""), "tsx")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// The two stage-3 mise tasks. `dev` starts the development server
// for a learner (ADR 3-10). `e2e:all` runs every E2E spec, `@smoke` included, and CI runs it as one step of
// the verify job (ADR 3-8, that step is checked in hooks-config.test.ts). Neither task joins `verify` or
// `security`, and no git hook calls either; CI never starts `dev`.
// ---------------------------------------------------------------------------------------------

const WORKFLOW_DIRECTORY = join(REPO_ROOT, ".github", "workflows");

/** The description of a mise task. Throws when the task does not exist. */
function descriptionOf(name: string): string {
  const result = runCommand([resolveTool("mise"), "tasks", "ls", "--json"]);
  expectGateSuccess(result);
  const tasks: unknown = JSON.parse(result.stdout);
  if (!Array.isArray(tasks)) throw new Error("mise tasks ls --json: expected an array");
  const task = tasks.find(
    (candidate): candidate is { name: string; description?: unknown } =>
      typeof candidate === "object" &&
      candidate !== null &&
      "name" in candidate &&
      candidate.name === name,
  );
  if (task === undefined) throw new Error(`mise task "${name}" does not exist`);
  return typeof task.description === "string" ? task.description : "";
}

/** Every task that `name` reaches through `{ task }` entries or `mise run` lines, and the leaf commands on the way. */
function reachedFrom(
  name: string,
  tasks = new Set<string>(),
  commands: string[] = [],
): { tasks: Set<string>; commands: string[] } {
  for (const entry of taskRun(name)) {
    const reference =
      typeof entry === "string" ? /^mise run (\S+)$/.exec(entry.trim())?.[1] : entry.task;
    if (reference !== undefined) {
      if (!tasks.has(reference)) {
        tasks.add(reference);
        reachedFrom(reference, tasks, commands);
      }
    } else if (typeof entry === "string") {
      commands.push(entry);
    }
  }
  return { tasks, commands };
}

// Child processes run mise.
describe("dev and e2e:all tasks (7.6, 7.7, 8.5, 8.6)", { timeout: 120_000 }, () => {
  it("starts the development server on the loopback address only, `pnpm exec next dev --hostname 127.0.0.1`", () => {
    expect(taskRun("dev")).toEqual(["pnpm exec next dev --hostname 127.0.0.1"]);
  });

  it("runs every E2E spec with one command and no tag filter, `pnpm exec playwright test` (8.5)", () => {
    expect(taskRun("e2e:all")).toEqual(["pnpm exec playwright test"]);
  });

  it.each(["dev", "e2e:all"])("gives %s a description (7.6, 8.5)", (name) => {
    expect(descriptionOf(name).trim()).not.toBe("");
  });

  it.each(["verify", "security"])(
    "does not reach dev or e2e:all from the %s task (7.7, 8.6)",
    (name) => {
      // Both tasks must exist first: a missing task is also unreachable, which would pass for the wrong reason.
      const devCommand = taskRun("dev")[0];
      const e2eAllCommand = taskRun("e2e:all")[0];
      const { tasks, commands } = reachedFrom(name);

      expect(tasks.size, `${name} must reach real tasks`).toBeGreaterThan(0);
      expect([...tasks]).not.toContain("dev");
      expect([...tasks]).not.toContain("e2e:all");
      expect(commands).not.toContain(devCommand);
      expect(commands).not.toContain(e2eAllCommand);
    },
  );

  it("is not called from lefthook.yml, so no git hook starts the server or the full E2E run (7.7, 8.6)", () => {
    taskRun("dev");
    taskRun("e2e:all");
    const text = readText("lefthook.yml");
    expect(text).not.toMatch(/mise run dev\b/);
    expect(text).not.toMatch(/next dev\b/);
    expect(text).not.toContain("e2e:all");
  });

  it("is not started by any workflow: CI never runs the development server (7.7)", () => {
    taskRun("dev");
    const files = readdirSync(WORKFLOW_DIRECTORY).filter((name) => /\.ya?ml$/.test(name));
    expect(files, "the workflows must be found").toContain("ci.yml");
    for (const file of files) {
      const text = readText(join(".github", "workflows", file));
      expect(text, `${file} must not run the dev task`).not.toMatch(/mise run dev\b/);
      expect(text, `${file} must not run next dev`).not.toMatch(/next dev\b/);
    }
  });
});
