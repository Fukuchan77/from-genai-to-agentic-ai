import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test as guarded, type Page } from "../../../e2e/fixtures";

// Input for gate-self-check.test.ts (f). Two tests: the page opens `/` and then POSTs to `/api/chat`
// (the first) or to a path below it (the second) WITHOUT a mock, on the SAME origin as `baseURL`. The nested config has no `baseURL`, and with none the guard
// blocks everything, which would hide the case under test. So this file starts its own `node:http`
// server on the loopback interface (random port: offline, deterministic) and serves it as `baseURL`.
// `test.use({ baseURL })` only takes a value known at load time, and the port is only known after
// `listen`, so the `baseURL` fixture is overridden instead; the browser context still gets it.
//
// The server would answer `/api/chat`: if the guard only recorded the request and let it through,
// the server would receive it. The test prints the pathnames the server received (never the query or
// the body) as one `server-received-paths: [...]` line, so the self-check can read them. The URL
// carries a query and the body a text on purpose: the guard's failure message may name the fixed
// path `/api/chat` but never the query or the body.

interface LoopbackOrigin {
  readonly url: string;
  /** Pathnames (without the query) of every request the server received, in order. */
  readonly receivedPaths: readonly string[];
}

const test = guarded.extend<{ loopback: LoopbackOrigin }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires the first argument to be a destructuring pattern.
  loopback: async ({}, provide) => {
    const receivedPaths: string[] = [];
    const server = createServer((request, response) => {
      receivedPaths.push(new URL(request.url ?? "/", "http://loopback.invalid").pathname);
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><title>loopback</title><p>loopback origin</p>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      await provide({ url: `http://127.0.0.1:${port}`, receivedPaths });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
  baseURL: async ({ loopback }, provide) => {
    await provide(loopback.url);
  },
});

/**
 * POSTs to a path of the app's own origin. A reply or a failure both settle: only the guard matters
 * here. The path is `/api/chat`, or a path below it (the guard matches by prefix, ADR 3-11).
 */
async function postChatWithoutMock(page: Page, path: string): Promise<void> {
  await page.evaluate(
    (target) =>
      fetch(`${target}?token=not-a-secret`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "not-a-secret-body" }] }),
      }).then(
        () => undefined,
        () => undefined,
      ),
    path,
  );
}

test("calls /api/chat without a mock @smoke", async ({ page, loopback }) => {
  await page.goto("/");
  await expect(page.getByText("loopback origin")).toBeVisible();
  await postChatWithoutMock(page, "/api/chat");
  process.stdout.write(`server-received-paths: ${JSON.stringify(loopback.receivedPaths)}\n`);
});

// A path below `/api/chat` is guarded too (ADR 3-11: the guard matches by path prefix). It prints
// under another label so that the line of the test above stays the only `server-received-paths` line.
test("calls a path below /api/chat without a mock @smoke", async ({ page, loopback }) => {
  await page.goto("/");
  await expect(page.getByText("loopback origin")).toBeVisible();
  await postChatWithoutMock(page, "/api/chat/below");
  process.stdout.write(`server-received-paths-below: ${JSON.stringify(loopback.receivedPaths)}\n`);
});
