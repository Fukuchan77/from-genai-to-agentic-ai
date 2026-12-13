import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  describeFindings,
  type Finding,
  findPattern,
  listFiles,
  scannedFiles,
} from "./helpers/repo-scan.ts";

/**
 * Scan for the two forbidden structured-output APIs (ADR 4-8). Structured
 * output goes through `Output.object`, so a file under `src/`, `scripts/` or `tests/` that names the two
 * old entry points fails `mise run verify`, whether the name sits in code or in a comment.
 *
 * The two names are written only in this file and in `tests/fixtures/forbidden-apis/`, which is why both
 * are outside the scan. Docs, specs, `AGENTS.md` and the steering files are outside the scanned
 * directories, so they may name the APIs.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const SELF_PATH = "tests/unit/forbidden-apis.test.ts";
const FIXTURE_DIRECTORY = "tests/fixtures/forbidden-apis";
const FIXTURE_PATH = `${FIXTURE_DIRECTORY}/uses-forbidden-api.txt`;

// The scan covers every file under these directories, whatever its extension.
const SCANNED_DIRECTORIES = ["src", "scripts", "tests"] as const;
const EXCLUDED_PATHS = [SELF_PATH] as const;
// The fixtures hold inputs for self-checks, which may name anything. This file holds the names as the
// strings it searches for.
const EXCLUDED_PREFIXES = ["tests/fixtures/"] as const;

// Whole words only: `generateObjectively` is not the API. The `g` flag finds every name on a line.
const FORBIDDEN_API_PATTERN = /\b(generateObject|streamObject)\b/g;

// The first line of the failure message; the helper adds one `path:line name` line per finding.
const FAILURE_TITLE = "Forbidden API found (use Output.object instead):";

/** Every use of a forbidden name in the scanned files, with the file, the 1-based line and the name. */
function findForbiddenApis(
  root: string,
  directories: readonly string[],
  excludedPaths: readonly string[],
  excludedPrefixes: readonly string[],
): readonly Finding[] {
  return findPattern(
    root,
    scannedFiles(root, directories, excludedPaths, excludedPrefixes),
    FORBIDDEN_API_PATTERN,
  );
}

// The fixture is the control: the same scan, pointed at it, must find what it holds. Its lines are
// fixed here from the fixture text, not read back from the scan. Lines 5 and 6 are code; lines 7, 8, 10 and
// 12 put a name in a line comment, a trailing comment, a doc comment and an inline block comment, so a scan
// that skipped comments would fail here (spec 004 前提: a name in a comment also fails the scan). Lines 13 and
// 14 hold the names only inside longer words (`regenerateObject`, `generateObjectively`, ...) and must give
// no finding, so a pattern that lost either word boundary would fail here.
const FIXTURE_FINDINGS: readonly Finding[] = [
  { path: FIXTURE_PATH, line: 5, name: "generateObject" },
  { path: FIXTURE_PATH, line: 6, name: "streamObject" },
  { path: FIXTURE_PATH, line: 7, name: "generateObject" },
  { path: FIXTURE_PATH, line: 8, name: "streamObject" },
  { path: FIXTURE_PATH, line: 10, name: "generateObject" },
  { path: FIXTURE_PATH, line: 12, name: "streamObject" },
];

describe("the scan finds a forbidden API where one is written (5.3)", { timeout: 1000 }, () => {
  it("reports the path, the line and the name of each use in the fixture, in code and in comments", () => {
    // The fixture directory is scanned with no exclusion, so a missing or empty fixture fails on the
    // mismatch below, not on a read error.
    expect(findForbiddenApis(REPO_ROOT, [FIXTURE_DIRECTORY], [], [])).toEqual(FIXTURE_FINDINGS);
  });
});

describe("the repository code names no forbidden API (5.1, 5.2)", { timeout: 1000 }, () => {
  it("finds none in src, scripts and tests, comments included", () => {
    const findings = findForbiddenApis(
      REPO_ROOT,
      SCANNED_DIRECTORIES,
      EXCLUDED_PATHS,
      EXCLUDED_PREFIXES,
    );
    expect(findings, describeFindings(FAILURE_TITLE, findings)).toEqual([]);
  });

  it("words the failure as one `path:line name` per finding", () => {
    expect(describeFindings(FAILURE_TITLE, FIXTURE_FINDINGS)).toBe(
      [
        "Forbidden API found (use Output.object instead):",
        `${FIXTURE_PATH}:5 generateObject`,
        `${FIXTURE_PATH}:6 streamObject`,
        `${FIXTURE_PATH}:7 generateObject`,
        `${FIXTURE_PATH}:8 streamObject`,
        `${FIXTURE_PATH}:10 generateObject`,
        `${FIXTURE_PATH}:12 streamObject`,
      ].join("\n"),
    );
  });
});

describe("the scan reaches the code it is about (5.1)", { timeout: 1000 }, () => {
  // Without this, a mistyped exclusion would make the empty list above prove nothing.
  it("reads a known file in each of src, scripts and tests, and skips only itself and the fixtures", () => {
    const all = listFiles(REPO_ROOT, SCANNED_DIRECTORIES);
    const scanned = scannedFiles(REPO_ROOT, SCANNED_DIRECTORIES, EXCLUDED_PATHS, EXCLUDED_PREFIXES);

    expect(scanned, "the scan must reach src").toContain("src/lib/ai/basics.ts");
    expect(scanned, "the scan must reach scripts").toContain("scripts/hello.ts");
    expect(scanned, "the scan must reach tests").toContain("tests/unit/llm-call-basics.test.ts");

    const skipped = all.filter((file) => !scanned.includes(file));
    const unexpected = skipped.filter(
      (file) => file !== SELF_PATH && !file.startsWith("tests/fixtures/"),
    );
    expect(unexpected, "the scan may skip only this file and tests/fixtures/").toEqual([]);
    expect(skipped, "this file and the fixture must be the skipped ones").toContain(SELF_PATH);
    expect(skipped, "this file and the fixture must be the skipped ones").toContain(FIXTURE_PATH);
  });
});
