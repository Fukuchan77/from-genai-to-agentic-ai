import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseChatRequest } from "@/lib/ai/chat-request";
import { CHAT_MAX_ID_CHARS } from "@/lib/ai/limits";

/**
 * The `id` / `messageId` length cap (ADR 8-11) and the loopback bind of every server entry (ADR 8-8, 8-10).
 * Static and offline: nothing starts a server.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

function body(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: "c1",
    trigger: "submit-message",
    messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
    ...overrides,
  });
}

describe("id length cap in UTF-16 code units (ADR 8-11)", () => {
  // "x" is 1 code unit; "😀" is 2 code units but 1 code point, so it catches a check that counts code points.
  const cases = [
    ["ASCII", "x".repeat(CHAT_MAX_ID_CHARS), "x".repeat(CHAT_MAX_ID_CHARS + 1)],
    ["non-BMP", "😀".repeat(CHAT_MAX_ID_CHARS / 2), `${"😀".repeat(CHAT_MAX_ID_CHARS / 2)}x`],
  ] as const;

  const places: ReadonlyArray<readonly [string, (id: string) => Record<string, unknown>]> = [
    ["the chat id", (id) => ({ id })],
    ["messageId", (id) => ({ trigger: "regenerate-message", messageId: id })],
    [
      "a message id",
      (id) => ({ messages: [{ id, role: "user", parts: [{ type: "text", text: "hi" }] }] }),
    ],
  ];

  it.each(cases)(
    "%s: accepts exactly CHAT_MAX_ID_CHARS code units and refuses one more",
    (_, edge, over) => {
      expect(edge.length).toBe(CHAT_MAX_ID_CHARS);
      expect(over.length).toBe(CHAT_MAX_ID_CHARS + 1);
      for (const [place, overrides] of places) {
        expect(parseChatRequest(body(overrides(edge))).ok, `${place} at the limit`).toBe(true);
        expect(parseChatRequest(body(overrides(over))), `${place} over the limit`).toEqual({
          ok: false,
          error: "invalid-shape",
        });
      }
    },
  );
});

describe("every server entry binds the loopback address (ADR 8-10)", () => {
  const scripts: Record<string, unknown> = JSON.parse(
    readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
  ).scripts;

  it("`pnpm start` passes --hostname 127.0.0.1, because `next start` listens on 0.0.0.0 by default", () => {
    expect(scripts.start).toMatch(/\bnext start\b.*--hostname 127\.0\.0\.1\b/);
  });

  it("`pnpm dev` does too", () => {
    expect(scripts.dev).toMatch(/\bnext dev\b.*--hostname 127\.0\.0\.1\b/);
  });

  it("`mise run dev` does too", () => {
    const mise = readFileSync(join(REPO_ROOT, "mise.toml"), "utf8");
    expect(mise).toMatch(/run = "pnpm exec next dev --hostname 127\.0\.0\.1"/);
  });
});
