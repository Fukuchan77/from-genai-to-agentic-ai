import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  type CommandResult,
  editArgv,
  expectGateFailure,
  expectGateSuccess,
  isolatedEnv,
  runCommand,
  taskArgv,
} from "./helpers/sandbox";

/**
 * Self-checks of the gate itself. The argv under test is read from the `test` task in
 * mise.toml, so a flag such as --passWithNoTests added to the task makes these tests fail.
 */

function runNested(argv: readonly string[]): CommandResult {
  return runCommand(argv, { env: isolatedEnv({ nested: true }) });
}

/**
 * The real `test` argv with its own coverage report directory, removed when the test finishes. Vitest
 * refuses a report directory that the parent run already uses (ADR 7-3).
 */
function nestedTestArgv(): string[] {
  const dir = mkdtempSync(join(tmpdir(), "genai-lab-coverage-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return editArgv(taskArgv("test"), { coverageDir: dir });
}

// Nested runs start real Vitest processes.
describe("gate self-check: Vitest", { timeout: 120_000 }, () => {
  it("(a) fails when no test file matches", () => {
    const result = runNested([
      ...nestedTestArgv(),
      "--maxWorkers=1",
      "tests/does-not-exist/zzz-no-such-file",
    ]);
    expectGateFailure(result, { output: "No test files found" });
  });

  it("(b) fails when files exist but no test is executed (todo only)", () => {
    const result = runNested([
      ...nestedTestArgv(),
      "--maxWorkers=1",
      "--config",
      "tests/fixtures/gate/vitest.fixture.config.ts",
      "tests/fixtures/gate/all-todo.fixture.ts",
    ]);
    expectGateFailure(result, { output: "no tests were executed" });
  });

  // One small test file covers little of src/lib, so the real threshold is not met.
  // No number is written here: the threshold is defined in vitest.config.ts only.
  it("(g) fails when branch coverage is below the threshold, naming both values", () => {
    const result = runNested([
      ...nestedTestArgv(),
      "--maxWorkers=1",
      "tests/unit/task-store.test.ts",
    ]);
    expectGateFailure(result, {
      output:
        /Coverage for branches \(\d+(\.\d+)?%\) does not meet global threshold \(\d+(\.\d+)?%\)/,
    });
    // The tests themselves passed: only the coverage failed the run.
    expect(`${result.stdout}${result.stderr}`).toMatch(/Test Files\s+1 passed \(1\)/);
  });
});

// Nested Playwright runs. They use the fixture config, which loads the real reporter.
describe("gate self-check: Playwright", { timeout: 120_000 }, () => {
  const FIXTURE_CONFIG = "tests/fixtures/gate/e2e/playwright.fixture.config.ts";

  it("(c) fails when the only @smoke test is skipped, and passes when one test runs", () => {
    const skipped = runNested([
      ...editArgv(taskArgv("e2e"), { config: FIXTURE_CONFIG }),
      "tests/fixtures/gate/e2e/all-skip.fixture.ts",
    ]);
    expectGateFailure(skipped, { output: "no tests were executed" });

    const passed = runNested([
      ...editArgv(taskArgv("e2e"), { config: FIXTURE_CONFIG }),
      "tests/fixtures/gate/e2e/one-pass.fixture.ts",
    ]);
    expectGateSuccess(passed);
  });

  // The limit covers the whole run, so a limit of 1 ms ends even a run whose only test passes at once (spec 007,
  // 7.1, 7.2). The control is (c): the same fixture with the real limit passes.
  it("(h) fails with 'Timed out waiting' when the run outlasts the time limit", () => {
    const limited = runNested([
      ...editArgv(taskArgv("e2e"), { config: FIXTURE_CONFIG, globalTimeout: "1" }),
      "tests/fixtures/gate/e2e/one-pass.fixture.ts",
    ]);
    expectGateFailure(limited, { output: "Timed out waiting" });
  });

  it("(d) fails with 'No tests found' when no @smoke test matches, and lists them otherwise", () => {
    const base = editArgv(taskArgv("e2e"), { reporter: "list" });
    const none = runNested([...editArgv(base, { grep: "@no-such-tag" }), "--list"]);
    expectGateFailure(none, { output: "No tests found" });

    const listed = runNested([...base, "--list"]);
    expectGateSuccess(listed);
    const listing = `${listed.stdout}${listed.stderr}`;
    expect(listing).toContain("chat-streaming.smoke.spec.ts");
    expect(listing).toContain("network-guard.smoke.spec.ts");
    expect(listing).not.toContain("placeholder.smoke.spec.ts");
    // pre-push runs these; the budget is one or two smoke tests (plan D5).
    expect(listing).toMatch(/Total: 2 tests in 2 files/);
  });

  it("(e) fails an E2E test in teardown when it requests an external origin, naming the origin only", () => {
    const argv = editArgv(taskArgv("e2e"), { config: FIXTURE_CONFIG });
    const blocked = runNested([...argv, "tests/fixtures/gate/e2e/external-request.fixture.ts"]);
    expectGateFailure(blocked, {
      output: /external origin\(s\) without a mock: http:\/\/127\.0\.0\.1:\d+\./,
    });
    expect(`${blocked.stdout}${blocked.stderr}`).not.toContain("not-a-secret");

    const clean = runNested([...argv, "tests/fixtures/gate/e2e/no-external-request.fixture.ts"]);
    expectGateSuccess(clean);
  });
});

/**
 * The pathnames a fixture's loopback server received, from the line the fixture prints. `label` is
 * the text before the colon: `server-received-paths`, or `server-received-paths-below` for the test
 * that requests a path below `/api/chat`.
 */
function serverReceivedPaths(
  result: CommandResult,
  label = "server-received-paths",
): readonly string[] {
  const output = `${result.stdout}${result.stderr}`;
  const match = new RegExp(`^${label}: (\\[.*\\])$`, "m").exec(output);
  expect(match, `the fixture printed no ${label} line:\n${output}`).not.toBeNull();
  const parsed: unknown = JSON.parse(match?.[1] ?? "null");
  expect(Array.isArray(parsed) && parsed.every((path) => typeof path === "string")).toBe(true);
  return parsed as string[];
}

// The guard also fails a test that reaches the SAME origin's /api/chat without a mock (spec 003, 7.7,
// 8.3, 8.8; plan ADR-11). The fixture serves its own loopback origin as `baseURL`, opens `/`, then
// POSTs to `/api/chat?token=...` with a body. One nested run feeds (f-1) to (f-3).
describe("gate self-check: unmocked /api/chat", { timeout: 120_000 }, () => {
  const FIXTURE_CONFIG = "tests/fixtures/gate/e2e/playwright.fixture.config.ts";

  let cached: CommandResult | undefined;
  function unmockedChatRun(): CommandResult {
    cached ??= runNested([
      ...editArgv(taskArgv("e2e"), { config: FIXTURE_CONFIG }),
      "tests/fixtures/gate/e2e/unmocked-chat.fixture.ts",
    ]);
    return cached;
  }

  it("(f-1) fails the test in teardown and names the /api/chat violation, never the query or the body", () => {
    const result = unmockedChatRun();
    expectGateFailure(result, {
      output: /the test requested \/api\/chat 1 time\(s\) on the app origin without a mock\./,
    });
    const output = `${result.stdout}${result.stderr}`;
    expect(output).not.toContain("not-a-secret");
    // same origin only: no external origin is named
    expect(output).not.toContain("external origin(s)");
  });

  it("(f-2) aborts the request before it leaves the browser: the server receives no /api/chat", () => {
    expect(serverReceivedPaths(unmockedChatRun())).not.toContain("/api/chat");
  });

  it("(f-3) lets another path of the same origin through: the server receives /", () => {
    expect(serverReceivedPaths(unmockedChatRun())).toContain("/");
  });

  it("(f-5) aborts a request to a path below /api/chat too: the guard matches by path prefix (ADR-11)", () => {
    const result = unmockedChatRun();
    // Each of the fixture's two tests posts once and is named once, so the failure shows up twice.
    const output = `${result.stdout}${result.stderr}`;
    expect(
      output.match(/the test requested \/api\/chat 1 time\(s\) on the app origin/g),
    ).toHaveLength(2);
    const received = serverReceivedPaths(result, "server-received-paths-below");
    expect(received).not.toContain("/api/chat/below");
    expect(received).toContain("/");
  });
});

// The other side of (f): a same-origin /api/chat that `page.route` answers is served before the
// guard's context-level route, so the guard neither flags it nor aborts it, and the real loopback
// server never sees it (8.3: the E2E mock path must stay usable).
describe("gate self-check: mocked /api/chat", { timeout: 120_000 }, () => {
  it("(f-4) passes when page.route answers /api/chat, and the server receives no /api/chat", () => {
    const result = runNested([
      ...editArgv(taskArgv("e2e"), {
        config: "tests/fixtures/gate/e2e/playwright.fixture.config.ts",
      }),
      "tests/fixtures/gate/e2e/mocked-chat.fixture.ts",
    ]);
    // exit 0: neither the test body nor the guard's teardown failed
    expectGateSuccess(result);
    const output = `${result.stdout}${result.stderr}`;
    expect(output).not.toContain("without a mock");
    const paths = serverReceivedPaths(result);
    // `/` proves the server was reachable and recorded requests; /api/chat must be absent
    expect(paths).toContain("/");
    expect(paths).not.toContain("/api/chat");
  });
});
