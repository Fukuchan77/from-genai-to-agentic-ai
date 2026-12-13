import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Node, SourceFile } from "typescript/ast";
import { SyntaxKind } from "typescript/ast";
import {
  isCallExpression,
  isExportDeclaration,
  isExternalModuleReference,
  isIdentifier,
  isImportDeclaration,
  isNoSubstitutionTemplateLiteral,
  isPropertyAccessExpression,
  isRegularExpressionLiteral,
  isStringLiteral,
  isTemplateHead,
  isTemplateMiddle,
  isTemplateTail,
} from "typescript/ast/is";
import { API } from "typescript/sync";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Contract of the three eval modules that a behavior test cannot show:
 * `eval-run.ts` carries the `server-only` mark, the case set and the scoring import only what plan C1 and
 * C2 allow (so no clock, environment, file, network or model module), none of the three reads a clock, and
 * `extractTask` is called in one place of them. The scans guard against ordinary regressions, not against a
 * rewrite that sets out to evade them.
 *
 * The files are read as text and parsed with the TypeScript compiler API that the `typescript` package
 * ships, the same way as chat-contract.test.ts. They are never imported here.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const CASES_PATH = "src/lib/ai/eval-cases.ts";
const SCORE_PATH = "src/lib/ai/eval-score.ts";
const RUN_PATH = "src/lib/ai/eval-run.ts";
const EVAL_PATHS = [CASES_PATH, SCORE_PATH, RUN_PATH] as const;

function readSource(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

let sharedApi: API | undefined;
let sourceCount = 0;

/** Parses `source` and hands its syntax tree to `use`. The tree is only valid while `use` runs. */
function withSourceFile<T>(source: string, use: (file: SourceFile) => T): T {
  sharedApi ??= new API({ cwd: REPO_ROOT });
  sourceCount += 1;
  using lease = sharedApi.createSourceFile(`/virtual/eval-contract-${sourceCount}.ts`, source);
  return use(lease.sourceFile);
}

// The first parse starts the native compiler, which can take most of the 1 s of a test, so a hook does it.
beforeAll(() => {
  withSourceFile("", () => undefined);
});

afterAll(() => {
  sharedApi?.close();
});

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

/** A module that a source loads. `typeOnly` marks an `import type` or `export type`, which is erased. */
interface LoadedModule {
  readonly specifier: string;
  readonly typeOnly: boolean;
}

/**
 * Every module that `source` names: imports, re-exports, `import x = require()`, `import()` and `require()`.
 * A specifier that is not a string literal is reported as its source text, which no allow list holds.
 * `import { type X }` is not type-only: with `verbatimModuleSyntax` it still loads the module.
 */
function loadedModules(source: string): LoadedModule[] {
  return withSourceFile(source, (file) => {
    const modules: LoadedModule[] = [];
    const add = (name: Node | undefined, typeOnly: boolean) => {
      if (name === undefined) return;
      const specifier = isStringLiteral(name) ? name.text : name.getText(file);
      modules.push({ specifier, typeOnly });
    };
    for (const node of walk(file)) {
      if (isImportDeclaration(node)) {
        add(node.moduleSpecifier, node.importClause?.phaseModifier === SyntaxKind.TypeKeyword);
      } else if (isExportDeclaration(node)) {
        add(node.moduleSpecifier, node.isTypeOnly);
      } else if (isExternalModuleReference(node)) {
        add(node.expression, false);
      } else if (
        isCallExpression(node) &&
        (node.expression.kind === SyntaxKind.ImportKeyword ||
          (isIdentifier(node.expression) && node.expression.text === "require"))
      ) {
        add(node.arguments[0], false);
      }
    }
    return modules;
  });
}

/** How a module may be imported: `type` allows only an erased `import type`. */
type AllowedImports = ReadonlyMap<string, "type" | "value">;

// Plan C1: the case set needs Zod and the priorities. Plan C2: the scoring takes types only.
const CASES_IMPORTS: AllowedImports = new Map([
  ["zod", "value"],
  ["./extract-task.ts", "value"],
]);
const SCORE_IMPORTS: AllowedImports = new Map([
  ["./extract-task.ts", "type"],
  ["./eval-cases.ts", "type"],
]);

/** The imports of `source` that `allowed` refuses, each as the specifier, with `type` before an erased one. */
function refusedImports(source: string, allowed: AllowedImports): string[] {
  return loadedModules(source)
    .filter(({ specifier, typeOnly }) => {
      const use = allowed.get(specifier);
      return use === undefined || (use === "type" && !typeOnly);
    })
    .map(({ specifier, typeOnly }) => (typeOnly ? `type ${specifier}` : specifier));
}

const COMMENT = /\/\/[^\n]*|\/\*[\s\S]*?\*\//y;

/**
 * `source` with every comment blanked and every line kept. The literals of the syntax tree are copied whole,
 * so a comment mark inside a string, a template or a regular expression hides no code.
 */
function withoutComments(source: string): string {
  return withSourceFile(source, (file) => {
    const literalEnds = new Map<number, number>();
    for (const node of walk(file)) {
      if (
        isStringLiteral(node) ||
        isNoSubstitutionTemplateLiteral(node) ||
        isTemplateHead(node) ||
        isTemplateMiddle(node) ||
        isTemplateTail(node) ||
        isRegularExpressionLiteral(node)
      ) {
        const start = node.getStart(file);
        // A literal of no length would stop the loop below, which copies from literal to literal.
        if (node.end > start) literalEnds.set(start, node.end);
      }
    }
    let code = "";
    let at = 0;
    while (at < source.length) {
      const literalEnd = literalEnds.get(at);
      if (literalEnd !== undefined) {
        code += source.slice(at, literalEnd);
        at = literalEnd;
        continue;
      }
      COMMENT.lastIndex = at;
      const comment = COMMENT.exec(source)?.[0];
      code += comment === undefined ? source.charAt(at) : comment.replace(/[^\n]/g, " ");
      at += comment?.length ?? 1;
    }
    return code;
  });
}

// What reads a clock. `Date` and `performance` are matched as whole words, so that `dueDate` and
// `referenceDate`, which the three modules are full of, are no hits.
const CLOCK_PATTERNS = [
  { name: "Date", pattern: /\bDate\b/g },
  { name: "performance", pattern: /\bperformance\b/g },
  { name: "process.hrtime", pattern: /\bprocess\s*\.\s*hrtime\b/g },
  { name: "node:perf_hooks", pattern: /\bnode:perf_hooks\b/g },
  // Added after stage 7 (act.md Next Actions 3): both read a clock and the four names above missed them.
  { name: "process.uptime", pattern: /\bprocess\s*\.\s*uptime\b/g },
  { name: "Temporal", pattern: /\bTemporal\b/g },
] as const;

/** Every clock pattern in the code of `source`, comments left out, as `line <n>: <name>` in line order. */
function clockReads(source: string): string[] {
  const code = withoutComments(source);
  return CLOCK_PATTERNS.flatMap(({ name, pattern }) =>
    [...code.matchAll(pattern)].map((match) => ({
      line: code.slice(0, match.index).split("\n").length,
      name,
    })),
  )
    .sort((first, second) => first.line - second.line)
    .map(({ line, name }) => `line ${line}: ${name}`);
}

/** How many calls of `extractTask`, as a name or as a property, `source` holds. */
function extractTaskCalls(source: string): number {
  return withSourceFile(source, (file) => {
    let count = 0;
    for (const node of walk(file)) {
      if (!isCallExpression(node)) continue;
      const callee = node.expression;
      const name = isPropertyAccessExpression(callee) ? callee.name : callee;
      if (isIdentifier(name) && name.text === "extractTask") count += 1;
    }
    return count;
  });
}

describe("server-only mark of eval-run.ts (plan C3)", { timeout: 1000 }, () => {
  it('has `import "server-only"` as a statement of its own', () => {
    expect(hasServerOnlyMark(readSource(RUN_PATH))).toBe(true);
  });

  it.each([
    ["a line comment", '// import "server-only";'],
    ["a block comment", '/*\nimport "server-only";\n*/'],
    ["an import that binds a name", 'import marker from "server-only";'],
    ["another module", 'import "server-only-not";'],
  ])("finds no mark in %s (control)", (_name, source) => {
    expect(hasServerOnlyMark(source)).toBe(false);
  });
});

describe("the case set and the scoring import only what the plan allows (1.8)", {
  timeout: 1000,
}, () => {
  it.each([
    [CASES_PATH, CASES_IMPORTS],
    [SCORE_PATH, SCORE_IMPORTS],
  ])("finds no other import in %s", (path, allowed) => {
    const source = readSource(path);

    expect(loadedModules(source), `${path}: the scan must see the imports`).not.toEqual([]);
    expect(refusedImports(source, allowed), `${path}: imports that are not allowed`).toEqual([]);
  });

  it.each([
    ["a file module", 'import { readFileSync } from "node:fs";', "node:fs"],
    ["a network module", 'import { request } from "node:http";', "node:http"],
    ["a model package", 'import { generateText } from "ai";', "ai"],
    ["a side-effect import", 'import "server-only";', "server-only"],
    ["a type of another module", 'import type { Stats } from "node:fs";', "type node:fs"],
    ["a re-export", 'export { readFile } from "node:fs";', "node:fs"],
    ["a star re-export", 'export * from "node:net";', "node:net"],
    ["an import-equals", 'import fs = require("node:fs");', "node:fs"],
    ["a dynamic import", 'export const load = () => import("node:dns");', "node:dns"],
    ["a require call", 'const os = require("node:os");', "node:os"],
    ["a computed specifier", "export const load = (name: string) => import(name);", "name"],
  ])("refuses %s (control)", (_name, source, refused) => {
    expect(refusedImports(source, CASES_IMPORTS)).toEqual([refused]);
  });

  it.each([
    ["a value import", 'import { parseEvalSet } from "./eval-cases.ts";'],
    ["an inline type, which still loads", 'import { type EvalCase } from "./eval-cases.ts";'],
    ["a value re-export", 'export { parseEvalSet } from "./eval-cases.ts";'],
  ])("refuses %s where only types are allowed (control)", (_name, source) => {
    expect(refusedImports(source, SCORE_IMPORTS)).toEqual(["./eval-cases.ts"]);
  });

  it("accepts the imports of the plan (control)", () => {
    const cases = 'import { z } from "zod";\nimport { TASK_PRIORITIES } from "./extract-task.ts";';
    const score = [
      'import type { EvalCase } from "./eval-cases.ts";',
      'import type { Task } from "./extract-task.ts";',
    ].join("\n");

    expect(refusedImports(cases, CASES_IMPORTS)).toEqual([]);
    expect(refusedImports(score, SCORE_IMPORTS)).toEqual([]);
  });
});

describe("the three eval modules read no clock (1.8, 3.6)", { timeout: 1000 }, () => {
  it.each(EVAL_PATHS)("finds no clock read in %s", (path) => {
    expect(clockReads(readSource(path)), `${path}: reads of a clock`).toEqual([]);
  });

  // The samples are written out here and not built from CLOCK_PATTERNS, so a pattern that is dropped from
  // the list fails its sample.
  it.each([
    ["a new date", "const now = new Date();", ["Date"]],
    ["the static clock of Date", "const at = Date.now();", ["Date"]],
    ["the performance clock", "const at = performance.now();", ["performance"]],
    ["the high-resolution clock", "const at = process.hrtime.bigint();", ["process.hrtime"]],
    ["a chain broken over two lines", "const at = process\n  .hrtime();", ["process.hrtime"]],
    ["the timing module", 'import { x } from "node:perf_hooks";', ["node:perf_hooks"]],
    ["the process uptime", "const at = process.uptime();", ["process.uptime"]],
    ["the Temporal clock", "const at = Temporal.Now.instant();", ["Temporal"]],
  ])("finds %s (control)", (_name, source, names) => {
    expect(clockReads(source)).toEqual(names.map((name) => `line 1: ${name}`));
  });

  it("does not take dueDate, referenceDate and other longer words for a clock (control)", () => {
    const source = [
      "const { referenceDate } = evalCase;",
      "const same = task.dueDate === expected.dueDate;",
      'const rule = "due-date-match";',
      "const schema = z.iso.date().nullable();",
      "type DateLabel = string;",
      "const underperformance = performanceNote;",
      "const id = process.pid + hrtime;",
    ].join("\n");

    expect(clockReads(source)).toEqual([]);
  });

  it("ignores the patterns in comments (control)", () => {
    const source = [
      "// const now = new Date();",
      "/* performance.now() and",
      "   process.hrtime() */",
      '/** import { x } from "node:perf_hooks"; */',
      "const a = 1; // Date",
      `const b = \`\${a /* Date */}\`;`,
    ].join("\n");

    expect(clockReads(source)).toEqual([]);
  });

  it("reads past a comment mark inside a string, a template or a regular expression (control)", () => {
    const source = [
      'const url = "http://example.test"; const a = Date.now();',
      "const glob = '/*'; const b = performance.now();",
      "const slashes = /\\/*/; const c = process.hrtime();",
      `const text = \`//\${a}/*\${new Date()}//\`;`,
      'const end = "*/";',
    ].join("\n");

    expect(clockReads(source)).toEqual([
      "line 1: Date",
      "line 2: performance",
      "line 3: process.hrtime",
      "line 4: Date",
    ]);
  });

  // For a template that is not closed the parser adds a literal of no length. A scan that stopped there
  // would hang the run, which no test timeout can end.
  it("ends on a source that does not parse (control)", () => {
    expect(clockReads("const a = `x$" + "{b c; Date")).toEqual(["line 1: Date"]);
  });
});

describe("extractTask is called in one place of the eval modules (plan C3)", {
  timeout: 1000,
}, () => {
  // The call of stage 4 in scripts/extract-task.ts is not one of the three files.
  it("finds the one call in eval-run.ts and none in the other two", () => {
    const calls = Object.fromEntries(
      EVAL_PATHS.map((path) => [path, extractTaskCalls(readSource(path))]),
    );

    expect(calls).toEqual({ [CASES_PATH]: 0, [SCORE_PATH]: 0, [RUN_PATH]: 1 });
  });

  it("counts calls only, not the name in an import, a comment or a string (control)", () => {
    const source = [
      'import { extractTask } from "./extract-task.ts";',
      "// extractTask(model, input)",
      'const label = "extractTask(";',
      "const reference = extractTask;",
      "const other = extractTasks(model);",
      "export const a = extractTask(model, input);",
      "export const b = tasks.extractTask(model, input);",
    ].join("\n");

    expect(extractTaskCalls(source)).toBe(2);
  });
});
