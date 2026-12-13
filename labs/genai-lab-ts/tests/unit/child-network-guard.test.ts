import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { OLLAMA_BASE_URL } from "@/lib/ai/ollama";
import { describeFindings, findPattern, listFiles, scannedFiles } from "./helpers/repo-scan.ts";
import {
  CHILD_NETWORK_VIOLATION_EXIT_CODE,
  isolatedEnv,
  resolveTool,
  runCommand,
  runGuardedNode,
  runScriptTask,
  SCRIPT_TASKS,
} from "./helpers/sandbox";

/**
 * The network guard of child processes. The guard of the unit tests
 * (`setup/network-guard.ts`) does not reach a child, so the preload `helpers/child-network-guard.mjs` does it
 * there. Every child here starts its own server on 127.0.0.1 or names an address of this machine, so that
 * nothing can leave it, with or without the guard. The test process itself opens no socket.
 */

const GUARD_URL = pathToFileURL(
  join(import.meta.dirname, "helpers", "child-network-guard.mjs"),
).href;

/** What the guard writes on standard error for one attempt. */
function violation(kind: "fetch" | "socket", target: string): string {
  return `CHILD_NETWORK_VIOLATION ${kind}:${target}`;
}

/** A new Node process that runs `body` as an ES module. `say` writes one line on its standard output. */
function nodeArgv(body: string): string[] {
  const say = 'const say = (line) => process.stdout.write(line + "\\n");';
  return [resolveTool("node"), "--input-type=module", "--eval", `${say}\n${body}`];
}

/** Calls `url` once with `fetch`, says how it ended, and lets the server close. */
const FETCH_CALL = `
  try {
    const response = await fetch(url);
    await response.text();
    say("reached " + response.status);
  } catch {
    say("failed");
  }
  server.close();`;

/** The same with `http.get`, which reaches `connect` with the arguments as one array. */
const HTTP_GET_CALL = `
  const ended = (line) => {
    say(line);
    server.close();
  };
  try {
    get(url, (response) => {
      response.resume();
      ended("reached " + response.statusCode);
    }).on("error", () => ended("failed"));
  } catch {
    ended("failed");
  }`;

/**
 * A child that starts its own HTTP server on 127.0.0.1 (port 0) and then calls it with `call`. It says the
 * port, whether the server got the request, and how the call ended.
 */
function ownServerChild(call: string): string[] {
  return nodeArgv(`
import { createServer, get } from "node:http";
const server = createServer((request, response) => {
  say("server got a request");
  response.setHeader("connection", "close");
  response.end("ok");
});
server.listen(0, "127.0.0.1", async () => {
  const { port } = server.address();
  say("port " + port);
  const url = "http://127.0.0.1:" + port + "/path-marker?token=query-marker";
  ${call}
});`);
}

/** The port that a child of `ownServerChild` said first. */
function reportedPort(stdout: string): string {
  const port = /^port (\d+)\n/.exec(stdout)?.[1];
  if (port === undefined) throw new Error(`the child said no port: ${JSON.stringify(stdout)}`);
  return port;
}

// Every test starts real Node processes (NFR).
describe("child network guard", { timeout: 120_000 }, () => {
  it.each([
    { name: "fetch (a)", call: FETCH_CALL, kind: "fetch", scheme: "http://" },
    { name: "http.get (b)", call: HTTP_GET_CALL, kind: "socket", scheme: "" },
  ] as const)(
    "makes $name to the child's own loopback server fail, and reports the host and port",
    ({ call, kind, scheme }) => {
      const result = runGuardedNode(ownServerChild(call));
      const port = reportedPort(result.stdout);

      expect(result.stdout, "the call failed and the server got nothing").toBe(
        `port ${port}\nfailed\n`,
      );
      expect(result.networkViolations).toEqual([violation(kind, `${scheme}127.0.0.1:${port}`)]);
      expect(result.status, "exit code").toBe(CHILD_NETWORK_VIOLATION_EXIT_CODE);
    },
  );

  it.each([
    { name: "fetch", call: FETCH_CALL },
    { name: "http.get", call: HTTP_GET_CALL },
  ])("control: without the guard the same child reaches its server with $name (c)", ({ call }) => {
    const result = runGuardedNode(ownServerChild(call), { guard: false });
    const port = reportedPort(result.stdout);

    expect(result.stdout).toBe(`port ${port}\nserver got a request\nreached 200\n`);
    expect({ status: result.status, networkViolations: result.networkViolations }).toEqual({
      status: 0,
      networkViolations: [],
    });
  });

  it("blocks the port of Ollama on this machine too, for fetch and for a socket (d)", () => {
    const ollama = new URL(OLLAMA_BASE_URL);
    // Safety: the child must not be able to leave this machine, whatever the guard does.
    expect(ollama.hostname).toBe("localhost");

    const result = runGuardedNode(
      nodeArgv(`
import { connect } from "node:net";
try {
  await fetch(${JSON.stringify(`${OLLAMA_BASE_URL}/models`)});
  say("fetch reached");
} catch {
  say("fetch failed");
}
try {
  const socket = connect(${ollama.port}, ${JSON.stringify(ollama.hostname)});
  socket.on("connect", () => {
    say("socket reached");
    socket.destroy();
  });
  socket.on("error", () => say("socket failed"));
} catch {
  say("socket failed");
}`),
    );

    expect(result.stdout).toBe("fetch failed\nsocket failed\n");
    expect(result.networkViolations).toEqual([
      violation("fetch", ollama.origin),
      violation("socket", ollama.host),
    ]);
    expect(result.status, "exit code").toBe(CHILD_NETWORK_VIOLATION_EXIT_CODE);
  });

  it.each([
    {
      name: "swallows the error and ends normally",
      body: 'try { await fetch("http://127.0.0.1:9/"); } catch {}',
    },
    {
      name: "ends at once with process.exit(0)",
      body: 'fetch("http://127.0.0.1:9/").catch(() => {});\nprocess.exit(0);',
    },
    {
      name: "leaves an unfinished line on standard error",
      body: 'process.stderr.write("unfinished");\ntry { await fetch("http://127.0.0.1:9/"); } catch {}',
    },
  ])("still reports a child that $name, with exit code 97 (e)", ({ body }) => {
    const result = runGuardedNode(nodeArgv(body));

    expect(result.networkViolations).toEqual([violation("fetch", "http://127.0.0.1:9")]);
    expect(result.status, "exit code").toBe(97);
    expect(CHILD_NETWORK_VIOLATION_EXIT_CODE).toBe(97);
  });

  it("still reports a child that is killed by a signal after the attempt", () => {
    // The child catches the error and then never ends, so only the time limit ends it.
    const result = runGuardedNode(
      nodeArgv(`
try {
  await fetch("http://127.0.0.1:9/");
} catch {
  say("tried");
}
setInterval(() => {}, 1000);`),
      { timeoutMs: 5000 },
    );

    expect({ status: result.status, stdout: result.stdout }, "the child was killed").toEqual({
      status: null,
      stdout: "tried\n",
    });
    expect(result.networkViolations).toEqual([violation("fetch", "http://127.0.0.1:9")]);
  });

  it("names the host and port whatever form the connect call takes, and no socket path", () => {
    const result = runGuardedNode(
      nodeArgv(`
import net from "node:net";
const attempt = (open) => {
  try {
    open().on("error", () => {});
  } catch {}
};
attempt(() => net.connect(9));
attempt(() => net.connect({ port: 9, host: "127.0.0.1" }));
attempt(() => new net.Socket().connect(9, "127.0.0.1"));
attempt(() => new net.Socket().connect("9"));
attempt(() => net.connect("/nonexistent/path-marker.sock"));
attempt(() => new net.Socket().connect({ path: "/nonexistent/path-marker.sock" }));`),
    );

    expect(result.networkViolations).toEqual([
      violation("socket", "localhost:9"),
      violation("socket", "127.0.0.1:9"),
      violation("socket", "127.0.0.1:9"),
      violation("socket", "localhost:9"),
      violation("socket", "unix-socket"),
      violation("socket", "unix-socket"),
    ]);
  });

  it("writes only the host and port or the origin: no credentials, path, query, header or body (f)", () => {
    const result = runGuardedNode(
      nodeArgv(`
const url = "http://user-marker:password-marker@127.0.0.1:9/path-marker?token=query-marker";
const init = { method: "POST", headers: { "x-key": "header-marker" }, body: "body-marker" };
for (const input of [url, new URL(url), new Request("http://127.0.0.1:9/path-marker?token=query-marker")]) {
  try {
    await fetch(input, init);
  } catch (error) {
    say(error.message);
  }
}`),
    );

    const reported = violation("fetch", "http://127.0.0.1:9");
    expect(result.networkViolations).toEqual([reported, reported, reported]);
    expect(`${result.stdout}${result.stderr}`, "all that the child wrote").not.toContain("marker");
  });

  it.each([true, false])(
    "never passes the NODE_OPTIONS of the given environment to the child (guard: %s) (g)",
    (guard) => {
      const env = { ...isolatedEnv(), NODE_OPTIONS: "--require=/nonexistent/preload.cjs" };
      const argv = nodeArgv('say("started");');
      // Control: Node cannot start with these options, so a child that starts did not get them.
      expect(runCommand(argv, { env }).status).not.toBe(0);

      const result = runGuardedNode(argv, { env, guard });

      expect({ status: result.status, stdout: result.stdout }).toEqual({
        status: 0,
        stdout: "started\n",
      });
    },
  );

  it("gives the child one NODE_OPTIONS, the --import of the guard, and none without the guard", () => {
    const argv = nodeArgv('say(process.env.NODE_OPTIONS ?? "(none)");');

    expect(runGuardedNode(argv).stdout).toBe(`--import=${GUARD_URL}\n`);
    expect(runGuardedNode(argv, { guard: false }).stdout).toBe("(none)\n");
  });

  it("takes a given environment as the whole environment, and isolatedEnv() when none is given", () => {
    // isolatedEnv() sets GIT_CONFIG_GLOBAL.
    const argv = nodeArgv(
      'say(String(process.env.GIT_CONFIG_GLOBAL) + " " + String(process.env.ONLY_THIS));',
    );

    expect(runGuardedNode(argv).stdout).toBe("/dev/null undefined\n");
    expect(runGuardedNode(argv, { env: { ONLY_THIS: "yes" } }).stdout).toBe("undefined yes\n");
  });
});

/** All five names are given, so that a `.env.local` or the shell cannot fill in a name that is left out. */
const DEFAULT_SETTINGS = {
  AI_PROVIDER: "",
  AI_MODEL: "",
  OPENAI_API_KEY: "",
  ANTHROPIC_API_KEY: "",
  GOOGLE_GENERATIVE_AI_API_KEY: "",
};

describe("runScriptTask", { timeout: 120_000 }, () => {
  it("fails the test when a manual script tries to connect: hello and the default Ollama (h)", () => {
    const run = () =>
      runScriptTask("hello", {
        env: { ...isolatedEnv(), ...DEFAULT_SETTINGS },
        timeoutMs: 60_000,
      });

    expect(run).toThrow(violation("fetch", new URL(OLLAMA_BASE_URL).origin));
  });

  it("returns the result of a script that tried no connection", () => {
    // An unknown provider ends `hello` before any call.
    const result = runScriptTask("hello", {
      env: { ...isolatedEnv(), ...DEFAULT_SETTINGS, AI_PROVIDER: "not-a-provider" },
      timeoutMs: 30_000,
    });

    expect({ status: result.status, networkViolations: result.networkViolations }).toEqual({
      status: 1,
      networkViolations: [],
    });
    expect(result.stderr, "the script itself ran").toContain("AI_PROVIDER");
  });
});

/**
 * Who may start a manual script. Only `runScriptTask` adds the
 * guard and fails the test on a violation. So under `tests/unit/`, outside `helpers/sandbox.ts`, the argv of a
 * script task is only read: a `taskArgv` call that names one goes on with `.slice(`.
 *
 * Threat scope (tasks.md): the scan stops an ordinary change that starts a script without the guard. It does not
 * try to stop a rewrite written to evade it, such as a task name passed in a variable.
 */
const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const SELF_PATH = "tests/unit/child-network-guard.test.ts";
const SANDBOX_PATH = "tests/unit/helpers/sandbox.ts";
const UNGUARDED_SCRIPT_ARGV = new RegExp(
  `\\btaskArgv\\(["'\`](?:${SCRIPT_TASKS.join("|")})["'\`]\\)(?!\\.slice\\()`,
  "g",
);

/** This file holds the rejected form as the text of its controls, and sandbox.ts is where the guard is added. */
function scannedUnitTestFiles(): string[] {
  return scannedFiles(REPO_ROOT, ["tests/unit"], [SELF_PATH, SANDBOX_PATH], []);
}

describe("the scan of how unit tests start the manual scripts (5.1)", { timeout: 1000 }, () => {
  it.each([
    { code: 'const argv = taskArgv("hello");', found: 'taskArgv("hello")' },
    { code: 'runCommand(taskArgv("extract"), { env });', found: 'taskArgv("extract")' },
    { code: 'startCommand([...taskArgv("agent"), "--more"]);', found: 'taskArgv("agent")' },
    { code: "const argv = taskArgv('eval').concat(more);", found: "taskArgv('eval')" },
    { code: "const argv = taskArgv(`hello`);", found: "taskArgv(`hello`)" },
  ])("rejects a start of a script task: $code", ({ code, found }) => {
    expect(code.match(UNGUARDED_SCRIPT_ARGV)).toEqual([found]);
  });

  it.each([
    'expect(taskArgv("hello").slice(1)).toEqual([]);',
    'const script = taskArgv("agent").slice(-1);',
    'const argv = taskArgv("test");',
    "const script = taskArgv(name).at(-1);",
    'runScriptTask("hello", { env });',
  ])("allows a static read and any other task: %s", (code) => {
    expect(code.match(UNGUARDED_SCRIPT_ARGV)).toBeNull();
  });

  it("finds no start of a script task in tests/unit, comments included", () => {
    const findings = findPattern(REPO_ROOT, scannedUnitTestFiles(), UNGUARDED_SCRIPT_ARGV);

    expect(
      findings,
      describeFindings("A manual script is started without runScriptTask:", findings),
    ).toEqual([]);
  });

  it("reads the unit tests and their helpers, and skips only this file and sandbox.ts", () => {
    const scanned = scannedUnitTestFiles();

    expect(scanned).toContain("tests/unit/model-choice.test.ts");
    expect(scanned).toContain("tests/unit/helpers/repo-scan.ts");
    expect(listFiles(REPO_ROOT, ["tests/unit"]).filter((file) => !scanned.includes(file))).toEqual([
      SELF_PATH,
      SANDBOX_PATH,
    ]);
  });
});
