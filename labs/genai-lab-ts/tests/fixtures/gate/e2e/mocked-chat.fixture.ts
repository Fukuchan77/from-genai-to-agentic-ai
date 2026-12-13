import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test as guarded } from "../../../e2e/fixtures";

// Input for gate-self-check.test.ts (f-4), the counterpart of unmocked-chat.fixture.ts: the page
// POSTs to the SAME origin's `/api/chat`, but `page.route` answers it first. A page-level route is
// served before the guard's context-level route, so the guard must neither flag nor abort the
// request, the test must pass, and the loopback server (which WOULD answer `/api/chat`) must never
// see it. The server setup repeats the one in unmocked-chat.fixture.ts on purpose: each fixture file
// stays self-contained, and a shared helper would sit outside this task's file boundary.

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

test("calls /api/chat that page.route answers @smoke", async ({ page, loopback }) => {
  let routed = 0;
  await page.route("**/api/chat", async (route) => {
    routed++;
    await route.fulfill({ status: 200, contentType: "text/plain", body: "mocked-reply" });
  });

  await page.goto("/");
  await expect(page.getByText("loopback origin")).toBeVisible();
  const reply = await page.evaluate(() =>
    fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }),
    }).then((response) => response.text()),
  );

  // the mock answered, not the server and not an aborted request
  expect(reply).toBe("mocked-reply");
  expect(routed).toBe(1);
  process.stdout.write(`server-received-paths: ${JSON.stringify(loopback.receivedPaths)}\n`);
});
