// Preload of the child processes that unit tests start (ADR 7-5). It has side effects only:
// the guard of the unit tests (setup/network-guard.ts) does not reach a child, so `runGuardedNode` in
// sandbox.ts loads this file there with `NODE_OPTIONS=--import=...`.
//
// Every connection fails, to loopback too: `net.Socket.prototype.connect` (every TCP client, `http` and `https`
// included) and `globalThis.fetch` throw. Each attempt is written at once as one line
// `CHILD_NETWORK_VIOLATION <kind>:<target>` on standard error, so that a script that catches the error, leaves
// with `process.exit()`, or is killed by a signal later is still found. A process that ends by itself after an
// attempt also gets the exit code 97.
//
// A target is `host:port` or an origin: no path (of a request or of a Unix socket), query, header, or body.

import { writeSync } from "node:fs";
import net from "node:net";

const MARK = "CHILD_NETWORK_VIOLATION";
const EXIT_CODE = 97; // CHILD_NETWORK_VIOLATION_EXIT_CODE in sandbox.ts

let attempted = false;

function block(kind, target) {
  attempted = true;
  // `writeSync`, because the process may end before `process.stderr` writes a pipe.
  // The first newline keeps a mark on its own line after output that did not end one.
  writeSync(2, `\n${MARK} ${kind}:${target}\n`);
  return new Error(`blocked by the child network guard (${kind}: ${target})`);
}

function socketTarget(args) {
  // `net.connect` and `http` hand over their arguments as one array, `[options, callback]`.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  if (typeof first === "object" && first !== null) {
    if (typeof first.path === "string") return "unix-socket";
    return `${first.host ?? "localhost"}:${first.port}`;
  }
  // `connect(port, host)`, where the port may be a string. Any other string is the path of a Unix socket.
  if (typeof first === "string" && !/^\d+$/.test(first)) return "unix-socket";
  return `${typeof second === "string" ? second : "localhost"}:${first}`;
}

function fetchTarget(input) {
  try {
    // A string, a URL, or a Request, which has its URL in `url`.
    return new URL(input?.url ?? input).origin;
  } catch {
    return "unparseable-url";
  }
}

net.Socket.prototype.connect = (...args) => {
  throw block("socket", socketTarget(args));
};

globalThis.fetch = async (input) => {
  throw block("fetch", fetchTarget(input));
};

process.on("exit", () => {
  if (attempted) process.exitCode = EXIT_CODE;
});
