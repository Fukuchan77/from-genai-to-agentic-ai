import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleChatRequest } from "@/lib/ai/chat.ts";
import { parseChatRequest } from "@/lib/ai/chat-request.ts";
import {
  CHAT_MAX_BODY_BYTES,
  CHAT_MAX_MESSAGE_CHARS,
  CHAT_MAX_MESSAGES,
  CHAT_MAX_TOTAL_CHARS,
  CHAT_RATE_LIMIT,
  createRateLimiter,
} from "@/lib/ai/limits.ts";

const PER_TEST_TIMEOUT = { timeout: 1000 } as const;
const API = "http://localhost/api/chat";
const MARKER = "SECRET_CHAT_MARKER_7391";

type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type ModelPart = StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never;

function mockModel(reply = "ok"): MockLanguageModelV4 {
  const parts: ModelPart[] = [
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: reply },
    { type: "text-end", id: "t1" },
    {
      type: "finish",
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
    },
  ];
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream<ModelPart>({
        start(controller) {
          for (const part of parts) controller.enqueue(part);
          controller.close();
        },
      }),
    }),
  });
}

function captureConsole() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  for (const method of ["error", "warn", "info", "log", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      calls.push({ method, args });
    });
  }
  return { calls: () => calls };
}

function userMsg(id: string, text: string) {
  return { id, role: "user" as const, parts: [{ type: "text" as const, text }] };
}

function assistantMsg(id: string, text: string) {
  return { id, role: "assistant" as const, parts: [{ type: "text" as const, text }] };
}

function bodyOf(messages: unknown[]): string {
  return JSON.stringify({ id: "c1", messages, trigger: "submit-message" });
}

function post(body: string, headers?: Record<string, string>): Request {
  return new Request(API, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

function postStream(stream: ReadableStream<Uint8Array>, headers?: Record<string, string>): Request {
  return new Request(API, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: stream,
    duplex: "half",
  } as RequestInit);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe(
  "chat rate limiting (429) and spoofing resistance (2.7, 2.8, 2.9, 8.1)",
  PER_TEST_TIMEOUT,
  () => {
    it("returns 429 with Retry-After and fixed JSON body without calling model or logging", async () => {
      let now = 10_000;
      const limiter = createRateLimiter({ maxRequests: 2, windowMs: 10_000, now: () => now });
      const model = mockModel();
      const logged = captureConsole();
      const body = bodyOf([userMsg("u1", MARKER)]);

      const first = await handleChatRequest(post(body), model, { rateLimiter: limiter });
      expect(first.status).toBe(200);
      await first.text();

      // Even a 400 request within quota consumes a slot.
      const second = await handleChatRequest(post("{invalid"), model, { rateLimiter: limiter });
      expect(second.status).toBe(400);

      // 3rd request hits 429 at remaining 7,200ms -> Retry-After: "8"
      now = 12_800;
      const third = await handleChatRequest(post(body), model, { rateLimiter: limiter });
      const text = await third.text();

      expect(third.status).toBe(429);
      expect(third.headers.get("retry-after")).toBe("8");
      expect(third.headers.get("content-type")).toMatch(/^application\/json(;|$)/);
      expect(text).toBe('{"error":"rate-limit-exceeded"}');
      expect(text).not.toContain(MARKER);
      expect(model.doStreamCalls).toHaveLength(1);
      expect(logged.calls()).toEqual([]);

      // Window expires -> allowed again without real-time sleep
      now = 20_000;
      const fourth = await handleChatRequest(post(body), model, { rateLimiter: limiter });
      expect(fourth.status).toBe(200);
      await fourth.text();
      expect(model.doStreamCalls).toHaveLength(2);
    });

    it("ignores X-Forwarded-For and X-Real-IP headers and uses a single default bucket (2.8)", async () => {
      const limiter = createRateLimiter({ maxRequests: 2, windowMs: 60_000, now: () => 0 });
      const model = mockModel();
      const logged = captureConsole();
      const body = bodyOf([userMsg("u1", "hi")]);

      const r1 = await handleChatRequest(
        post(body, { "x-forwarded-for": "203.0.113.1", "x-real-ip": "203.0.113.1" }),
        model,
        { rateLimiter: limiter },
      );
      expect(r1.status).toBe(200);
      await r1.text();

      const r2 = await handleChatRequest(
        post(body, { "x-forwarded-for": "198.51.100.2", "x-real-ip": "198.51.100.2" }),
        model,
        { rateLimiter: limiter },
      );
      expect(r2.status).toBe(200);
      await r2.text();

      const spoofedIp = "192.0.2.99";
      const r3 = await handleChatRequest(
        post(body, { "x-forwarded-for": spoofedIp, "x-real-ip": spoofedIp }),
        model,
        { rateLimiter: limiter },
      );
      const text = await r3.text();
      expect(r3.status).toBe(429);
      expect(r3.headers.get("retry-after")).toBe("60");
      expect(text).toBe('{"error":"rate-limit-exceeded"}');
      expect(text).not.toContain(spoofedIp);
      expect(model.doStreamCalls).toHaveLength(2);
      expect(logged.calls()).toEqual([]);
    });

    it("uses the module default rate limiter when options are omitted", async () => {
      const model = mockModel();
      const response = await handleChatRequest(post(bodyOf([userMsg("u1", "default")])), model);
      expect(response.status).toBe(200);
      await response.text();
      expect(model.doStreamCalls).toHaveLength(1);
    });
  },
);

describe(
  "chat body size limit (413) and stream read errors (3.1 to 3.5, 4.6, 8.2)",
  PER_TEST_TIMEOUT,
  () => {
    function freshOptions() {
      return { rateLimiter: createRateLimiter(CHAT_RATE_LIMIT) };
    }

    it("accepts a valid request whose UTF-8 byte length is exactly CHAT_MAX_BODY_BYTES (including multi-byte chars)", async () => {
      // 19 messages * 990 "あ" (3 UTF-8 bytes, 1 UTF-16 unit each) = 18,810 chars. Message IDs padded to
      // just under CHAT_MAX_ID_CHARS add deterministic ASCII JSON bytes without increasing text char counts.
      // The remainder goes into the last message as "あ" (3 bytes), U+0001 (6 bytes as the JSON escape
      // \u0001) and at most two "x", so the total stays <= CHAT_MAX_TOTAL_CHARS.
      const idPad = "0".repeat(100);
      const baseMessages: Array<{
        id: string;
        role: "user" | "assistant";
        parts: Array<{ type: "text"; text: string }>;
      }> = [];
      for (let i = 0; i < 19; i += 1) {
        baseMessages.push({
          id: `m${i}-${idPad}`,
          role: i % 2 === 0 ? "user" : "assistant",
          parts: [{ type: "text", text: "あ".repeat(990) }],
        });
      }
      baseMessages.push({
        id: "m19",
        role: "user",
        parts: [{ type: "text", text: "" }],
      });
      const skeleton = bodyOf(baseMessages);
      const skeletonBytes = new TextEncoder().encode(skeleton).byteLength;
      const remaining = CHAT_MAX_BODY_BYTES - skeletonBytes;
      const asciiCount = remaining % 3;
      const escapedCount = (remaining - asciiCount - 3_000) / 3;
      expect(escapedCount).toBeGreaterThanOrEqual(0);
      expect(escapedCount).toBeLessThanOrEqual(1_000);
      const filler =
        "あ".repeat(1_000 - escapedCount) + "\u0001".repeat(escapedCount) + "x".repeat(asciiCount);
      const lastMessage = baseMessages[baseMessages.length - 1];
      if (lastMessage?.parts[0] !== undefined) {
        lastMessage.parts[0].text = filler;
      }

      const exactBody = bodyOf(baseMessages);
      expect(new TextEncoder().encode(exactBody).byteLength).toBe(CHAT_MAX_BODY_BYTES);

      const model = mockModel();
      const okResponse = await handleChatRequest(post(exactBody), model, freshOptions());
      expect(okResponse.status).toBe(200);
      await okResponse.text();
      expect(model.doStreamCalls).toHaveLength(1);

      // +1 byte -> 413 payload-too-large
      if (lastMessage?.parts[0] !== undefined) {
        lastMessage.parts[0].text = `${filler}y`;
      }
      const overBody = bodyOf(baseMessages);
      expect(new TextEncoder().encode(overBody).byteLength).toBe(CHAT_MAX_BODY_BYTES + 1);

      const logged = captureConsole();
      const overModel = mockModel();
      const overResponse = await handleChatRequest(post(overBody), overModel, freshOptions());
      const overText = await overResponse.text();

      expect(overResponse.status).toBe(413);
      expect(overText).toBe('{"error":"payload-too-large"}');
      expect(overModel.doStreamCalls).toHaveLength(0);
      expect(logged.calls()).toEqual([]);
    });

    it("rejects oversized Content-Length before reading body stream, and rejects spoofed Content-Length on actual bytes", async () => {
      const model = mockModel();
      const logged = captureConsole();

      let pullsEarly = 0;
      const earlyStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pullsEarly += 1;
          controller.enqueue(new TextEncoder().encode(MARKER));
          controller.close();
        },
      });
      const earlyReq = postStream(earlyStream, {
        "content-length": String(CHAT_MAX_BODY_BYTES + 1),
      });
      const earlyRes = await handleChatRequest(earlyReq, model, freshOptions());
      expect(earlyRes.status).toBe(413);
      expect(await earlyRes.text()).toBe('{"error":"payload-too-large"}');
      expect(pullsEarly).toBe(0);

      // Spoofed small Content-Length with actual stream exceeding CHAT_MAX_BODY_BYTES
      const chunk = new Uint8Array(16_384).fill(65); // 16 KiB
      let pullsSpoof = 0;
      let sent = 0;
      const spoofStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pullsSpoof += 1;
          if (sent >= 8) {
            controller.close();
            return;
          }
          sent += 1;
          controller.enqueue(chunk);
        },
      });
      const spoofReq = postStream(spoofStream, { "content-length": "10" });
      const spoofRes = await handleChatRequest(spoofReq, model, freshOptions());
      expect(spoofRes.status).toBe(413);
      expect(await spoofRes.text()).toBe('{"error":"payload-too-large"}');
      // 5 chunks * 16,384 = 81,920 > 65,536 -> stops at 5, never pulls chunks 6..8
      expect(pullsSpoof).toBe(5);
      expect(model.doStreamCalls).toHaveLength(0);
      expect(logged.calls()).toEqual([]);
    });

    it("returns 400 invalid-body without leaking secret error messages when body stream fails before limit", async () => {
      const model = mockModel();
      const logged = captureConsole();
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error(`boom:${MARKER}`));
        },
      });
      const response = await handleChatRequest(postStream(stream), model, freshOptions());
      const text = await response.text();

      expect(response.status).toBe(400);
      expect(text).toBe('{"error":"invalid-body"}');
      expect(text).not.toContain(MARKER);
      expect(model.doStreamCalls).toHaveLength(0);
      expect(logged.calls()).toEqual([]);
    });
  },
);

describe(
  "chat count and character limits (400) and precedence (4.1 to 4.7, 8.3, 8.4)",
  PER_TEST_TIMEOUT,
  () => {
    function freshOptions() {
      return { rateLimiter: createRateLimiter(CHAT_RATE_LIMIT) };
    }

    function alternatingMessages(count: number, text = "ok") {
      return Array.from({ length: count }, (_, index) => {
        const isLast = index === count - 1;
        const role = isLast || index % 2 === 0 ? "user" : "assistant";
        return role === "user" ? userMsg(`m${index}`, text) : assistantMsg(`m${index}`, text);
      });
    }

    it("accepts exact CHAT_MAX_MESSAGES and rejects CHAT_MAX_MESSAGES + 1 with too-many-messages", async () => {
      const model = mockModel();
      const okRes = await handleChatRequest(
        post(bodyOf(alternatingMessages(CHAT_MAX_MESSAGES))),
        model,
        freshOptions(),
      );
      expect(okRes.status).toBe(200);
      await okRes.text();
      expect(model.doStreamCalls).toHaveLength(1);

      const logged = captureConsole();
      const badBody = bodyOf(alternatingMessages(CHAT_MAX_MESSAGES + 1, MARKER));
      const badRes = await handleChatRequest(post(badBody), model, freshOptions());
      const text = await badRes.text();

      expect(badRes.status).toBe(400);
      expect(text).toBe('{"error":"too-many-messages"}');
      expect(text).not.toContain(MARKER);
      expect(model.doStreamCalls).toHaveLength(1);
      expect(logged.calls()).toEqual([]);
    });

    it("accepts exact CHAT_MAX_MESSAGE_CHARS and rejects +1 in user or assistant messages with message-too-long", async () => {
      const model = mockModel();
      const exactText = "a".repeat(CHAT_MAX_MESSAGE_CHARS);
      const okRes = await handleChatRequest(
        post(
          bodyOf([
            userMsg("u1", exactText),
            assistantMsg("a1", exactText),
            userMsg("u2", exactText),
          ]),
        ),
        model,
        freshOptions(),
      );
      expect(okRes.status).toBe(200);
      await okRes.text();
      expect(model.doStreamCalls).toHaveLength(1);

      const logged = captureConsole();
      const overText = `${MARKER}${"a".repeat(CHAT_MAX_MESSAGE_CHARS + 1 - MARKER.length)}`;

      // User message split across two parts totaling CHAT_MAX_MESSAGE_CHARS + 1
      const splitUserBody = bodyOf([
        {
          id: "u1",
          role: "user",
          parts: [
            { type: "text", text: overText.slice(0, 2_000) },
            { type: "text", text: overText.slice(2_000) },
          ],
        },
      ]);
      const userRes = await handleChatRequest(post(splitUserBody), model, freshOptions());
      const userResText = await userRes.text();
      expect(userRes.status).toBe(400);
      expect(userResText).toBe('{"error":"message-too-long"}');
      expect(userResText).not.toContain(MARKER);

      // Assistant message exceeding CHAT_MAX_MESSAGE_CHARS
      const assistantRes = await handleChatRequest(
        post(bodyOf([userMsg("u1", "ok"), assistantMsg("a1", overText), userMsg("u2", "ok")])),
        model,
        freshOptions(),
      );
      const assistantResText = await assistantRes.text();
      expect(assistantRes.status).toBe(400);
      expect(assistantResText).toBe('{"error":"message-too-long"}');
      expect(assistantResText).not.toContain(MARKER);
      expect(model.doStreamCalls).toHaveLength(1);
      expect(logged.calls()).toEqual([]);
    });

    it("accepts exact CHAT_MAX_TOTAL_CHARS and rejects +1 with total-text-too-long", async () => {
      const model = mockModel();
      // 5 messages * 4,000 chars = 20,000 chars === CHAT_MAX_TOTAL_CHARS
      const fiveFull = [
        userMsg("u1", "a".repeat(CHAT_MAX_MESSAGE_CHARS)),
        assistantMsg("a1", "b".repeat(CHAT_MAX_MESSAGE_CHARS)),
        userMsg("u2", "c".repeat(CHAT_MAX_MESSAGE_CHARS)),
        assistantMsg("a2", "d".repeat(CHAT_MAX_MESSAGE_CHARS)),
        userMsg("u3", "e".repeat(CHAT_MAX_MESSAGE_CHARS)),
      ];
      expect(fiveFull.reduce((sum, msg) => sum + (msg.parts[0]?.text.length ?? 0), 0)).toBe(
        CHAT_MAX_TOTAL_CHARS,
      );
      const okRes = await handleChatRequest(post(bodyOf(fiveFull)), model, freshOptions());
      expect(okRes.status).toBe(200);
      await okRes.text();
      expect(model.doStreamCalls).toHaveLength(1);

      // 6th message adds 1 char -> 20,001 > 20,000 (each message <= 4,000, total messages 6 <= 40)
      const logged = captureConsole();
      const sixOver = [
        userMsg("u1", "a".repeat(CHAT_MAX_MESSAGE_CHARS)),
        assistantMsg("a1", "b".repeat(CHAT_MAX_MESSAGE_CHARS)),
        userMsg("u2", "c".repeat(CHAT_MAX_MESSAGE_CHARS)),
        assistantMsg("a2", "d".repeat(CHAT_MAX_MESSAGE_CHARS)),
        userMsg("u3", "e".repeat(CHAT_MAX_MESSAGE_CHARS - MARKER.length)),
        userMsg("u4", `${MARKER}z`),
      ];
      const badRes = await handleChatRequest(post(bodyOf(sixOver)), model, freshOptions());
      const text = await badRes.text();

      expect(badRes.status).toBe(400);
      expect(text).toBe('{"error":"total-text-too-long"}');
      expect(text).not.toContain(MARKER);
      expect(model.doStreamCalls).toHaveLength(1);
      expect(logged.calls()).toEqual([]);
    });

    it("enforces stage 8 -> 9 -> 10 order inside parseChatRequest", () => {
      // Both too-many-messages AND message-too-long -> too-many-messages wins
      const manyAndLong = alternatingMessages(
        CHAT_MAX_MESSAGES + 1,
        "x".repeat(CHAT_MAX_MESSAGE_CHARS + 1),
      );
      expect(parseChatRequest(bodyOf(manyAndLong))).toEqual({
        ok: false,
        error: "too-many-messages",
      });

      // Both total-text-too-long AND a later message-too-long -> message-too-long wins (stage 9 runs before stage 10)
      const totalAndLong = [
        userMsg("u1", "a".repeat(CHAT_MAX_MESSAGE_CHARS)),
        assistantMsg("a1", "b".repeat(CHAT_MAX_MESSAGE_CHARS)),
        userMsg("u2", "c".repeat(CHAT_MAX_MESSAGE_CHARS)),
        assistantMsg("a2", "d".repeat(CHAT_MAX_MESSAGE_CHARS)),
        userMsg("u3", "e".repeat(CHAT_MAX_MESSAGE_CHARS)),
        userMsg("u4", "f".repeat(CHAT_MAX_MESSAGE_CHARS + 1)),
      ];
      expect(parseChatRequest(bodyOf(totalAndLong))).toEqual({
        ok: false,
        error: "message-too-long",
      });
    });

    it("enforces rejection order: 429 takes priority over 413 and 400; 413 takes priority over 400 (3.5, 4.6)", async () => {
      const model = mockModel();
      const logged = captureConsole();

      // Exhaust rate limiter first
      const limiter = createRateLimiter({ maxRequests: 1, windowMs: 60_000, now: () => 0 });
      const first = await handleChatRequest(post(bodyOf([userMsg("u1", "ok")])), model, {
        rateLimiter: limiter,
      });
      expect(first.status).toBe(200);
      await first.text();

      // Simultaneous 429 + 413 + invalid JSON -> must return 429 and never read body stream
      let pulls = 0;
      const hugeInvalidStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulls += 1;
            controller.enqueue(new Uint8Array(CHAT_MAX_BODY_BYTES + 10).fill(123));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const req429 = postStream(hugeInvalidStream, {
        "content-length": String(CHAT_MAX_BODY_BYTES + 10),
      });
      const res429 = await handleChatRequest(req429, model, { rateLimiter: limiter });
      expect(res429.status).toBe(429);
      expect(await res429.text()).toBe('{"error":"rate-limit-exceeded"}');
      expect(req429.bodyUsed).toBe(false);
      expect(pulls).toBe(0);

      // Simultaneous 413 + invalid JSON (within rate limit) -> must return 413 (not 400)
      const hugeInvalidJson = `{${"x".repeat(CHAT_MAX_BODY_BYTES + 10)}`;
      const res413 = await handleChatRequest(post(hugeInvalidJson), model, freshOptions());
      expect(res413.status).toBe(413);
      expect(await res413.text()).toBe('{"error":"payload-too-large"}');

      expect(model.doStreamCalls).toHaveLength(1);
      expect(logged.calls()).toEqual([]);
    });
  },
);
