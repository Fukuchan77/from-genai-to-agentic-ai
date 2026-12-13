import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import vitestConfig from "../../vitest.config";
import { taskArgv } from "./helpers/sandbox";

/**
 * Spec 007, 6.3, 7.2, 8.3: the coverage threshold and the time limit each have exactly one place.
 * The tests count places and never copy a number, so that raising a value in its one place needs no change here.
 *   - threshold: `test.coverage.thresholds` in `vitest.config.ts`; the `test` task only turns coverage on.
 *   - time limit: the `--global-timeout` argument of the `e2e` task; `e2e:all` and `playwright.config.ts` have none.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

/** Drops `//` line comments and block comments, so that a comment that names a setting is not a setting. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** The `--global-timeout` arguments of an argv, each with its value (`--flag=value` or `--flag value`). */
function globalTimeouts(argv: readonly string[]): string[] {
  const found: string[] = [];
  argv.forEach((arg, index) => {
    if (arg === "--global-timeout") found.push(argv[index + 1] ?? "");
    else if (arg.startsWith("--global-timeout=")) found.push(arg.slice("--global-timeout=".length));
  });
  return found;
}

describe("gate values have one place each", { timeout: 1000 }, () => {
  let testArgv: string[] = [];
  let e2eArgv: string[] = [];
  let e2eAllArgv: string[] = [];

  beforeAll(() => {
    testArgv = taskArgv("test");
    e2eArgv = taskArgv("e2e");
    e2eAllArgv = taskArgv("e2e:all");
  });

  it("the test task turns coverage on with one --coverage and overrides no threshold", () => {
    expect(testArgv.filter((arg) => arg === "--coverage")).toHaveLength(1);
    expect(testArgv.filter((arg) => arg.startsWith("--coverage."))).toEqual([]);
  });

  it("vitest.config.ts holds one threshold, branches, and does not enable coverage by itself", () => {
    const coverage = vitestConfig.test?.coverage;
    expect(coverage, "test.coverage in vitest.config.ts").toBeDefined();
    expect(Object.keys(coverage?.thresholds ?? {})).toEqual(["branches"]);
    const branches = coverage?.thresholds?.branches;
    expect(typeof branches === "number" && branches > 0, "a positive branches threshold").toBe(
      true,
    );
    expect(Object.keys(coverage ?? {})).not.toContain("enabled");
  });

  it("the e2e task has one --global-timeout whose value is a positive integer", () => {
    const limits = globalTimeouts(e2eArgv);
    expect(limits).toHaveLength(1);
    expect(limits[0]).toMatch(/^[1-9]\d*$/);
  });

  it("e2e:all has no --global-timeout, and playwright.config.ts has no globalTimeout", () => {
    expect(globalTimeouts(e2eAllArgv)).toEqual([]);
    expect(e2eAllArgv.some((arg) => arg.startsWith("--global-timeout"))).toBe(false);
    // Read as text: loading @playwright/test inside Vitest is not allowed.
    const config = withoutComments(
      readFileSync(resolve(REPO_ROOT, "playwright.config.ts"), "utf8"),
    );
    expect(config).not.toContain("globalTimeout");
  });
});
