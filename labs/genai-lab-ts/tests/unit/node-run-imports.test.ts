import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Code that Node runs directly (`scripts/*.ts` and the `src/` files they import) writes the `.ts` extension in every
 * relative import (AGENTS.md, "Code rules"). `mise run typecheck` catches a runtime import without it, but not a
 * type-only one: Node strips `import type` before it resolves anything, and tsc's bundler resolution accepts a
 * relative import without an extension. This test checks every relative specifier, type-only ones included, in the
 * scripts and in each file they reach through relative imports.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const SCRIPTS_DIR = join(REPO_ROOT, "scripts");

// Whitespace, block comments and line comments may stand between the keyword and the specifier.
const GAP = String.raw`(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*`;
const RELATIVE_SPECIFIER = new RegExp(
  String.raw`(?:\bfrom|\bimport${GAP}\(|\bimport(?=[\s/]))${GAP}(["'])(\.{1,2}\/[^"']*)\1`,
  "g",
);

/** The relative specifiers of a source text: `import`, `import type`, `export ... from`, side-effect and dynamic imports. */
function relativeSpecifiers(source: string): string[] {
  return [...source.matchAll(RELATIVE_SPECIFIER)].map((match) => match[2] ?? "");
}

interface MissingExtension {
  readonly file: string;
  readonly specifier: string;
}

/** Walks the relative imports from the entry files and lists every specifier that does not end in `.ts`. */
function findMissingExtensions(entries: readonly string[]): {
  readonly visited: readonly string[];
  readonly missing: readonly MissingExtension[];
} {
  const visited = new Set<string>();
  const missing: MissingExtension[] = [];
  const queue = [...entries];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (visited.has(file)) {
      continue;
    }
    visited.add(file);
    for (const specifier of relativeSpecifiers(readFileSync(file, "utf8"))) {
      const hasExtension = specifier.endsWith(".ts");
      if (!hasExtension) {
        missing.push({ file: relative(REPO_ROOT, file), specifier });
      }
      // Follow the import either way, so that a file reached only through a bad specifier is still checked.
      queue.push(resolve(dirname(file), hasExtension ? specifier : `${specifier}.ts`));
    }
  }
  return { visited: [...visited].map((file) => relative(REPO_ROOT, file)).sort(), missing };
}

describe("relative imports of code that Node runs directly (AGENTS.md, S28)", {
  timeout: 1000,
}, () => {
  const entries = readdirSync(SCRIPTS_DIR)
    .filter((name) => name.endsWith(".ts"))
    .map((name) => join(SCRIPTS_DIR, name));

  it("writes the .ts extension in every relative import, type-only ones included", () => {
    expect(findMissingExtensions(entries).missing).toEqual([]);
  });

  // src/lib/ai/agent.ts is imported only by the agent script, so finding it shows that script was walked. The script's
  // own path is not written here: agent-script.test.ts fails any other unit test that names it.
  it("reaches the src/ files that the scripts import (the check is not empty)", () => {
    const { visited } = findMissingExtensions(entries);

    expect(visited).toEqual(
      expect.arrayContaining([
        "scripts/agent-session.ts",
        "src/lib/ai/agent.ts",
        "src/lib/ai/extract-task.ts",
        "src/lib/ai/task-store.ts",
      ]),
    );
  });
});

describe("relativeSpecifiers finds what it looks for (control)", { timeout: 1000 }, () => {
  it("finds value, type-only, re-export, side-effect and dynamic imports", () => {
    const source = [
      'import { a } from "./a.ts";',
      'import type { B } from "../b";',
      "export { c } from './c';",
      'import "./d.ts";',
      'const e = await import("./e");',
    ].join("\n");

    expect(relativeSpecifiers(source)).toEqual(["./a.ts", "../b", "./c", "./d.ts", "./e"]);
  });

  it("finds a specifier that a comment or a line break separates from the keyword", () => {
    const source = [
      'import type { A } from /* why */ "./a";',
      "import {",
      "  b,",
      "} from // the next line",
      '  "./b";',
      'const c = await import(/* lazy */ "./c");',
      'export * from\n  "./d";',
    ].join("\n");

    expect(relativeSpecifiers(source)).toEqual(["./a", "./b", "./c", "./d"]);
  });

  it("ignores package, node: and alias imports", () => {
    const source = [
      'import { z } from "zod";',
      'import { readFileSync } from "node:fs";',
      'import { x } from "@/lib/x";',
    ].join("\n");

    expect(relativeSpecifiers(source)).toEqual([]);
  });
});
