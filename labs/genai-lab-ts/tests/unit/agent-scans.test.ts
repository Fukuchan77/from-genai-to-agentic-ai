import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  describeFindings,
  type Finding,
  findPattern,
  listFiles,
  scannedFiles,
} from "./helpers/repo-scan.ts";

/**
 * Scan for the agent and dynamic-code patterns that stage 5 forbids (spec 005, requirement 8, plan C4,
 * ADR-9). Every agent is built by `createGuardedAgent` in `src/lib/ai/agent.ts`, and no code runs a string
 * as code, so a file under `src/`, `scripts/` or `tests/` that writes one of the three patterns below fails
 * `mise run verify`, whether the pattern sits in code or in a comment. The first pattern is the agent
 * constructor call, which only `src/lib/ai/agent.ts` may hold; the other two are the string-evaluation calls
 * `eval(` and `new Function`, which no file may hold.
 *
 * The patterns are written here and in `tests/fixtures/agent-scans/`, which is why this file and the fixtures
 * are outside the scan. Docs, specs, `AGENTS.md` and the steering files are outside the scanned directories,
 * so they may name the patterns. That `agent.ts` holds exactly one constructor call is checked by
 * `agent-contract.test.ts`, which uses the same helper, so that this scan depends on no later task.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const SELF_PATH = "tests/unit/agent-scans.test.ts";
const AGENT_PATH = "src/lib/ai/agent.ts";
const FIXTURE_DIRECTORY = "tests/fixtures/agent-scans";
const FIXTURE_PATH = `${FIXTURE_DIRECTORY}/uses-forbidden-agent-code.txt`;

// The scan covers every file under these directories, whatever its extension.
const SCANNED_DIRECTORIES = ["src", "scripts", "tests"] as const;
// The fixtures hold inputs for self-checks, which may name anything. This file holds the patterns as the
// expressions it searches with.
const EXCLUDED_PREFIXES = ["tests/fixtures/"] as const;

interface AgentScan {
  /** The pattern as it is written in code; it names the scan in the test titles. */
  readonly label: string;
  /** Whole words only (`evaluate(` and `new ToolLoopAgentFactory` are not hits). The `g` flag finds every hit on a line. */
  readonly pattern: RegExp;
  /** The one file that may hold the pattern, or `undefined` when no file may. */
  readonly exceptionPath: string | undefined;
  /** The first line of the failure message; the helper adds one `path:line name` line per finding. */
  readonly title: string;
  /** What the scan must find in the fixture, fixed here from the fixture text and not read back from the scan. */
  readonly fixtureFindings: readonly Finding[];
}

// The fixture holds each pattern four times: in a code line (lines 5 to 7), in a line comment (8 to 10), in a
// trailing comment (11 to 13) and in a block comment (15 to 17), so that a scan that skipped comments would
// fail here (spec 005: a pattern in a comment also fails the scan). Lines 16 and 17 put extra spaces inside
// the pattern, which the whitespace in the pattern must still match. Lines 19 to 25 hold only longer words
// (`evaluate(`, `retrieval(`, `newFunctional`, `new ToolLoopAgentFactory`, `new Functional`, `renew ...`) and
// must give no finding, so a pattern that lost a word boundary would fail here.
const AGENT_SCAN: AgentScan = {
  label: "new ToolLoopAgent",
  pattern: /\bnew\s+ToolLoopAgent\b/g,
  exceptionPath: AGENT_PATH,
  title:
    "new ToolLoopAgent found outside src/lib/ai/agent.ts (build every agent with createGuardedAgent):",
  fixtureFindings: [
    { path: FIXTURE_PATH, line: 5, name: "new ToolLoopAgent" },
    { path: FIXTURE_PATH, line: 8, name: "new ToolLoopAgent" },
    { path: FIXTURE_PATH, line: 11, name: "new ToolLoopAgent" },
    { path: FIXTURE_PATH, line: 15, name: "new ToolLoopAgent" },
  ],
};

const EVAL_SCAN: AgentScan = {
  label: "eval(",
  pattern: /\beval\s*\(/g,
  exceptionPath: undefined,
  title: "eval( found (never run a string as code):",
  fixtureFindings: [
    { path: FIXTURE_PATH, line: 6, name: "eval(" },
    { path: FIXTURE_PATH, line: 9, name: "eval(" },
    { path: FIXTURE_PATH, line: 12, name: "eval(" },
    { path: FIXTURE_PATH, line: 16, name: "eval (" },
  ],
};

const FUNCTION_SCAN: AgentScan = {
  label: "new Function",
  pattern: /\bnew\s+Function\b/g,
  exceptionPath: undefined,
  title: "new Function found (never run a string as code):",
  fixtureFindings: [
    { path: FIXTURE_PATH, line: 7, name: "new Function" },
    { path: FIXTURE_PATH, line: 10, name: "new Function" },
    { path: FIXTURE_PATH, line: 13, name: "new Function" },
    { path: FIXTURE_PATH, line: 17, name: "new  Function" },
  ],
};

const SCANS: readonly AgentScan[] = [AGENT_SCAN, EVAL_SCAN, FUNCTION_SCAN];

/** The files a scan leaves out by path: this file, and the one file that may hold the pattern. */
function excludedPathsOf(scan: AgentScan): string[] {
  return scan.exceptionPath === undefined ? [SELF_PATH] : [SELF_PATH, scan.exceptionPath];
}

/** Every use of the scan's pattern in the scanned files, with the file, the 1-based line and the name. */
function findScan(
  scan: AgentScan,
  directories: readonly string[],
  excludedPaths: readonly string[],
  excludedPrefixes: readonly string[],
): readonly Finding[] {
  return findPattern(
    REPO_ROOT,
    scannedFiles(REPO_ROOT, directories, excludedPaths, excludedPrefixes),
    scan.pattern,
  );
}

describe("each scan finds its pattern where one is written (8.4)", { timeout: 2000 }, () => {
  it.each(SCANS)(
    "reports the path, the line and the name of each $label in the fixture, in code and in comments",
    (scan) => {
      // The fixture directory is scanned with no exclusion, so a missing or empty fixture fails on the
      // mismatch below, not on a read error.
      expect(findScan(scan, [FIXTURE_DIRECTORY], [], [])).toEqual(scan.fixtureFindings);
    },
  );
});

describe("the repository code holds none of the forbidden patterns (8.1, 8.2)", {
  timeout: 2000,
}, () => {
  it.each(SCANS)("finds no $label in src, scripts and tests, comments included", (scan) => {
    const findings = findScan(scan, SCANNED_DIRECTORIES, excludedPathsOf(scan), EXCLUDED_PREFIXES);
    expect(findings, describeFindings(scan.title, findings)).toEqual([]);
  });

  it("words the failure as one `path:line name` per finding, under the scan's own title (8.3)", () => {
    expect(describeFindings(EVAL_SCAN.title, EVAL_SCAN.fixtureFindings)).toBe(
      [
        "eval( found (never run a string as code):",
        `${FIXTURE_PATH}:6 eval(`,
        `${FIXTURE_PATH}:9 eval(`,
        `${FIXTURE_PATH}:12 eval(`,
        `${FIXTURE_PATH}:16 eval (`,
      ].join("\n"),
    );
  });
});

describe("the scans reach the code they are about (8.6)", { timeout: 2000 }, () => {
  // Without this, a mistyped exclusion would make the empty lists above prove nothing.
  it.each(SCANS)(
    "reads a known file in each of src, scripts and tests, and skips only itself, the fixtures and its exception ($label)",
    (scan) => {
      const all = listFiles(REPO_ROOT, SCANNED_DIRECTORIES);
      const scanned = scannedFiles(
        REPO_ROOT,
        SCANNED_DIRECTORIES,
        excludedPathsOf(scan),
        EXCLUDED_PREFIXES,
      );

      expect(scanned, "the scan must reach src").toContain("src/lib/ai/basics.ts");
      expect(scanned, "the scan must reach scripts").toContain("scripts/hello.ts");
      expect(scanned, "the scan must reach tests").toContain("tests/unit/llm-call-basics.test.ts");

      const skipped = all.filter((file) => !scanned.includes(file));
      const unexpected = skipped.filter(
        (file) =>
          file !== SELF_PATH && file !== scan.exceptionPath && !file.startsWith("tests/fixtures/"),
      );
      expect(
        unexpected,
        "the scan may skip only this file, tests/fixtures/ and its exception",
      ).toEqual([]);
      expect(skipped, "this file and the fixture must be the skipped ones").toContain(SELF_PATH);
      expect(skipped, "this file and the fixture must be the skipped ones").toContain(FIXTURE_PATH);
    },
  );
});

/** A temporary root that holds these files (path -> text); it is removed when `use` returns. */
function withTree<T>(files: Readonly<Record<string, string>>, use: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), "agent-scans-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    return use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// The checks above run the helpers on the real repository, where the patterns have no capture group, no line
// holds two matches, no hidden file exists and no path repeats an excluded prefix. A small tree built here has
// them all, so a helper that drops one of these cases cannot pass unseen.
describe("the scan helpers on a small tree (8.3, 8.6)", { timeout: 1000 }, () => {
  it("reports the first capture group as the name, and each match of a line on its own", () => {
    withTree({ "src/a.ts": ["foo=1", "none", "foo=2 foo=3", "bar bar"].join("\n") }, (root) => {
      expect(findPattern(root, ["src/a.ts"], /foo=(\d)/g)).toEqual([
        { path: "src/a.ts", line: 1, name: "1" },
        { path: "src/a.ts", line: 3, name: "2" },
        { path: "src/a.ts", line: 3, name: "3" },
      ]);
      // With no capture group the whole match is the name.
      expect(findPattern(root, ["src/a.ts"], /bar/g)).toEqual([
        { path: "src/a.ts", line: 4, name: "bar" },
        { path: "src/a.ts", line: 4, name: "bar" },
      ]);
    });
  });

  it("lists hidden files and the files of hidden directories, sorted whatever order the directories come in", () => {
    withTree(
      {
        "tests/visible.ts": "",
        "src/.hidden.ts": "",
        "scripts/.config/inner.ts": "",
        "scripts/plain.ts": "",
      },
      (root) => {
        expect(listFiles(root, ["tests", "src", "scripts"])).toEqual([
          "scripts/.config/inner.ts",
          "scripts/plain.ts",
          "src/.hidden.ts",
          "tests/visible.ts",
        ]);
      },
    );
  });

  it("leaves out only the excluded path and the excluded prefix at the start of a path", () => {
    withTree(
      {
        "src/kept.ts": "",
        // Excluded: the prefix at the start, and the path itself.
        "tests/fixtures/skipped.txt": "",
        "tests/unit/agent-scans.test.ts": "",
        // Kept: the prefix in the middle of a path, and a path that only ends with the excluded path.
        "scripts/examples/tests/fixtures/example.ts": "",
        "tests/unit/examples/tests/unit/agent-scans.test.ts": "",
      },
      (root) => {
        expect(
          scannedFiles(
            root,
            ["src", "scripts", "tests"],
            ["tests/unit/agent-scans.test.ts"],
            ["tests/fixtures/"],
          ),
        ).toEqual([
          "scripts/examples/tests/fixtures/example.ts",
          "src/kept.ts",
          "tests/unit/examples/tests/unit/agent-scans.test.ts",
        ]);
      },
    );
  });
});
