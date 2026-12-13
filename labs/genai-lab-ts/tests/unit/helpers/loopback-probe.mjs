// Child process of tests/unit/model-startup.test.ts (task 3.2, ADR 6-9). It lets the test see a Web
// server from the outside without opening a socket in the test process, so that the network guard stays on.
// It connects to 127.0.0.1 only, and only to the one port it is given. Two modes, one JSON line on standard
// output each:
//
//   node loopback-probe.mjs free-port
//     Asks the OS for a free TCP port on 127.0.0.1 (listen on port 0), closes the socket, and prints
//     {"port":<n>}. The port is never a fixed number, so that two workers never fight over one (tasks.md,
//     "7.6 のテストのポート").
//
//   node loopback-probe.mjs probe <port> <deadlineSeconds>
//     Sends `GET /` to 127.0.0.1:<port> every 0.25 s, the first one at once, until standard input ends or the
//     deadline passes. Then it prints
//       {"port":..,"attempts":..,"successes":..,"failures":..,"statuses":{"200":2},"stoppedBy":"stdin"|"deadline"}
//     `successes` counts the responses with a status from 200 to 399 and `failures` the attempts that got no
//     response (the port is closed, the connection broke, or it took more than 5 s). `statuses` counts every
//     response by status, so that a test can say what it saw. The caller starts it with a piped standard input
//     and ends that input when the server it watches has ended.
//     Once its first attempt has ended, it writes `probing` and a newline on standard error, so that the
//     caller can start the server it watches only then.

import { request } from "node:http";
import { createServer } from "node:net";

const HOST = "127.0.0.1";
const INTERVAL_MS = 250;
const ATTEMPT_TIMEOUT_MS = 5000;
const SETTLE_MS = 1000;

function fail(message) {
  process.stderr.write(`loopback-probe: ${message}\n`);
  process.exit(2);
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function parsePort(text) {
  const port = Number(text);
  if (text === undefined || !/^\d+$/.test(text) || port < 1 || port > 65535) {
    fail(`not a TCP port: ${String(text)}`);
  }
  return port;
}

function parseDeadlineSeconds(text) {
  const seconds = Number(text);
  if (text === undefined || !/^\d+$/.test(text) || seconds < 1) {
    fail(`not a number of seconds: ${String(text)}`);
  }
  return seconds;
}

function freePort() {
  const server = createServer();
  server.once("error", (error) => fail(`could not listen on ${HOST}: ${error.message}`));
  server.listen(0, HOST, () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : undefined;
    server.close(() => {
      if (port === undefined) fail("the OS gave no port");
      printJson({ port });
    });
  });
}

function probe(port, deadlineSeconds) {
  const statuses = {};
  // Every attempt that has not ended yet: the request, and a promise that settles when the attempt is over.
  const open = new Map();
  let attempts = 0;
  let successes = 0;
  let failures = 0;
  let stopped = false;

  function attempt() {
    attempts += 1;
    const req = request({
      host: HOST,
      port,
      path: "/",
      method: "GET",
      agent: false,
      timeout: ATTEMPT_TIMEOUT_MS,
    });
    let responded = false;
    const over = new Promise((resolve) => {
      req.on("response", (response) => {
        responded = true;
        const status = response.statusCode ?? 0;
        statuses[status] = (statuses[status] ?? 0) + 1;
        if (status >= 200 && status < 400) successes += 1;
        response.on("close", resolve);
        response.resume();
      });
      req.on("timeout", () => req.destroy());
      req.on("error", () => {
        if (!responded) failures += 1;
        resolve();
      });
    });
    open.set(req, over);
    over.then(() => open.delete(req));
    req.end();
    return req;
  }

  async function stop(stoppedBy) {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    clearTimeout(deadline);
    // Attempts that are still open end at once when the server has gone, so a short wait is enough.
    await Promise.race([
      Promise.allSettled([...open.values()]),
      new Promise((resolve) => setTimeout(resolve, SETTLE_MS)),
    ]);
    for (const req of open.keys()) req.destroy();
    printJson({ port, attempts, successes, failures, statuses, stoppedBy });
    process.stdin.pause();
  }

  const timer = setInterval(attempt, INTERVAL_MS);
  const deadline = setTimeout(() => stop("deadline"), deadlineSeconds * 1000);
  process.stdin.on("end", () => stop("stdin"));
  process.stdin.on("error", () => stop("stdin"));
  process.stdin.resume();
  // Once the first attempt has ended, the probe is running: say so, so that the caller starts the server
  // only now and no short answer of the server comes before the first look.
  open.get(attempt())?.then(() => process.stderr.write("probing\n"));
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === "free-port" && rest.length === 0) {
  freePort();
} else if (mode === "probe" && rest.length === 2) {
  probe(parsePort(rest[0]), parseDeadlineSeconds(rest[1]));
} else {
  fail("usage: loopback-probe.mjs free-port | probe <port> <deadlineSeconds>");
}
