import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleChatRequest } from "@/lib/ai/chat.ts";
import { createRateLimiter } from "@/lib/ai/limits.ts";
import { checkSameOriginJson } from "@/lib/ai/same-origin.ts";

const API = "http://localhost:3000/api/chat";
const BODY = JSON.stringify({
  id: "c1",
  trigger: "submit-message",
  messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
});

function post(headers: Record<string, string>): Request {
  return new Request(API, { method: "POST", headers, body: BODY });
}

function unusedModel(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async () => {
      throw new Error("the model must not be called");
    },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("checkSameOriginJson", () => {
  it.each([
    ["no browser headers", { "content-type": "application/json" }],
    ["a charset parameter", { "content-type": "Application/JSON; charset=utf-8" }],
    [
      "the same origin",
      {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        "sec-fetch-site": "same-origin",
      },
    ],
    ["a typed URL", { "content-type": "application/json", "sec-fetch-site": "none" }],
  ])("accepts %s", (_label, headers) => {
    expect(checkSameOriginJson(post(headers))).toEqual({ ok: true });
  });

  it.each([
    ["another site", { "content-type": "application/json", "sec-fetch-site": "cross-site" }],
    [
      "another port on the same host",
      { "content-type": "application/json", "sec-fetch-site": "same-site" },
    ],
    ["a foreign Origin", { "content-type": "application/json", origin: "http://evil.example" }],
    [
      "another port in Origin",
      { "content-type": "application/json", origin: "http://localhost:3001" },
    ],
    ["the opaque Origin", { "content-type": "application/json", origin: "null" }],
  ])("refuses %s with 403", (_label, headers) => {
    expect(checkSameOriginJson(post(headers))).toEqual({
      ok: false,
      status: 403,
      error: "cross-origin",
    });
  });

  it.each([
    ["no Content-Type", {}],
    ["a form", { "content-type": "application/x-www-form-urlencoded" }],
    ["plain text", { "content-type": "text/plain" }],
    ["a look-alike type", { "content-type": "application/jsonp" }],
  ])("refuses %s with 415", (_label, headers) => {
    expect(checkSameOriginJson(post(headers))).toEqual({
      ok: false,
      status: 415,
      error: "unsupported-media-type",
    });
  });
});

describe("handleChatRequest refuses a cross-site request first", () => {
  it("answers 403 before the rate limit, the body, and the model", async () => {
    const limiter = createRateLimiter({ maxRequests: 1, windowMs: 60_000, now: () => 0 });
    const model = unusedModel();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    for (let i = 0; i < 3; i++) {
      const response = await handleChatRequest(
        post({ "content-type": "text/plain", origin: "http://evil.example" }),
        model,
        { rateLimiter: limiter },
      );
      expect(response.status).toBe(403);
      expect(await response.text()).toBe('{"error":"cross-origin"}');
    }
    expect(model.doStreamCalls).toHaveLength(0);
    expect(logged).not.toHaveBeenCalled();
    // The refused requests used no slot: the one allowed request still gets through the limiter.
    expect(limiter.check("chat").allowed).toBe(true);
  });

  it("answers 415 for a form post without reading the body", async () => {
    const response = await handleChatRequest(
      post({ "content-type": "application/x-www-form-urlencoded" }),
      unusedModel(),
      { rateLimiter: createRateLimiter({ maxRequests: 5, windowMs: 60_000 }) },
    );
    expect(response.status).toBe(415);
    expect(await response.text()).toBe('{"error":"unsupported-media-type"}');
  });
});
