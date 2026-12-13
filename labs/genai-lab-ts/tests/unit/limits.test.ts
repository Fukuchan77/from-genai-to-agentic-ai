import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import {
  AGENT_LIMIT_CEILINGS as AGENT_EXPORTED_CEILINGS,
  DEFAULT_AGENT_LIMITS as AGENT_EXPORTED_DEFAULTS,
  AgentConfigError,
  createGuardedAgent,
} from "@/lib/ai/agent.ts";
import { EVAL_CASES, parseEvalSet } from "@/lib/ai/eval-cases.ts";
import { ExtractConfigError, extractTask } from "@/lib/ai/extract-task.ts";
import {
  AGENT_LIMIT_CEILINGS,
  AGENT_MAX_REQUEST_CHARS,
  CHAT_MAX_BODY_BYTES,
  CHAT_MAX_ID_CHARS,
  CHAT_MAX_MESSAGE_CHARS,
  CHAT_MAX_MESSAGES,
  CHAT_MAX_OUTPUT_TOKENS,
  CHAT_MAX_TOTAL_CHARS,
  CHAT_RATE_LIMIT,
  CHAT_RATE_LIMIT_KEY,
  createRateLimiter,
  DEFAULT_AGENT_LIMITS,
  EXTRACT_MAX_TEXT_CHARS,
  LimitConfigError,
  MAX_APPROVAL_ROUNDS,
  readBodyWithinLimit,
} from "@/lib/ai/limits.ts";
import { createTaskStore } from "@/lib/ai/task-store.ts";
import { MAX_APPROVAL_ROUNDS as SESSION_MAX_APPROVAL_ROUNDS } from "../../scripts/agent-session.ts";

function streamFromChunks(
  chunks: readonly Uint8Array[],
  hooks?: {
    readonly onPull?: (index: number) => void;
    readonly onCancel?: () => void | Promise<void>;
    readonly throwAt?: { readonly index: number; readonly error: Error };
  },
): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (hooks?.throwAt !== undefined && index === hooks.throwAt.index) {
        controller.error(hooks.throwAt.error);
        return;
      }
      const chunk = chunks[index];
      if (chunk === undefined) {
        controller.close();
        return;
      }
      hooks?.onPull?.(index);
      index += 1;
      controller.enqueue(chunk);
    },
    cancel() {
      return hooks?.onCancel?.();
    },
  });
}

function streamRequest(
  stream: ReadableStream<Uint8Array>,
  headers?: Record<string, string>,
): Request {
  return new Request("http://localhost/api/chat", {
    method: "POST",
    headers,
    body: stream,
    // Node's Fetch requires `duplex: "half"` for ReadableStream bodies.
    duplex: "half",
  } as RequestInit);
}

describe("limits constants", { timeout: 1000 }, () => {
  it("exports all 12 limit constants and the bucket key with expected values", () => {
    expect(CHAT_MAX_BODY_BYTES).toBe(65_536);
    expect(CHAT_MAX_MESSAGES).toBe(40);
    expect(CHAT_MAX_MESSAGE_CHARS).toBe(4_000);
    expect(CHAT_MAX_TOTAL_CHARS).toBe(20_000);
    expect(CHAT_MAX_ID_CHARS).toBe(128);
    expect(CHAT_MAX_OUTPUT_TOKENS).toBe(2_048);
    expect(CHAT_RATE_LIMIT).toEqual({ maxRequests: 20, windowMs: 60_000 });
    expect(CHAT_RATE_LIMIT_KEY).toBe("chat");
    expect(EXTRACT_MAX_TEXT_CHARS).toBe(2_000);
    expect(AGENT_MAX_REQUEST_CHARS).toBe(2_000);
    expect(DEFAULT_AGENT_LIMITS).toEqual({
      maxSteps: 8,
      maxTotalTokens: 20_000,
      timeoutMs: 120_000,
    });
    expect(AGENT_LIMIT_CEILINGS).toEqual({
      maxSteps: 20,
      maxTotalTokens: 100_000,
      timeoutMs: 300_000,
    });
    expect(MAX_APPROVAL_ROUNDS).toBe(5);

    expect(Object.isFrozen(CHAT_RATE_LIMIT)).toBe(true);
    expect(Object.isFrozen(DEFAULT_AGENT_LIMITS)).toBe(true);
    expect(Object.isFrozen(AGENT_LIMIT_CEILINGS)).toBe(true);
  });
});

describe("createRateLimiter", { timeout: 1000 }, () => {
  it.each([0, -1, -100, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects invalid maxRequests (%s) with LimitConfigError without leaking the value",
    (bad) => {
      let caught: unknown;
      try {
        createRateLimiter({ maxRequests: bad, windowMs: 1_000 });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(LimitConfigError);
      const err = caught as LimitConfigError;
      expect(err.name).toBe("LimitConfigError");
      expect(err.field).toBe("maxRequests");
      expect(err.cause).toBeUndefined();
      expect(err.message).not.toContain(String(bad));
    },
  );

  it.each([0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects invalid windowMs (%s) with LimitConfigError without leaking the value",
    (bad) => {
      let caught: unknown;
      try {
        createRateLimiter({ maxRequests: 5, windowMs: bad });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(LimitConfigError);
      const err = caught as LimitConfigError;
      expect(err.field).toBe("windowMs");
      expect(err.cause).toBeUndefined();
      expect(err.message).not.toContain(String(bad));
    },
  );

  it("allows requests up to maxRequests, then denies with integer retryAfterSeconds >= 1", () => {
    let now = 10_000;
    const limiter = createRateLimiter({ maxRequests: 2, windowMs: 5_000, now: () => now });

    expect("reset" in limiter).toBe(false);
    expect(limiter.check("chat")).toEqual({ allowed: true });
    now = 11_000;
    expect(limiter.check("chat")).toEqual({ allowed: true });

    // Remaining 3,500ms -> ceil = 4 seconds
    now = 11_500;
    expect(limiter.check("chat")).toEqual({ allowed: false, retryAfterSeconds: 4 });

    // Remaining 1,000ms -> 1 second
    now = 14_000;
    expect(limiter.check("chat")).toEqual({ allowed: false, retryAfterSeconds: 1 });

    // Remaining 1ms -> still 1 second (never 0)
    now = 14_999;
    expect(limiter.check("chat")).toEqual({ allowed: false, retryAfterSeconds: 1 });

    // Exact window expiry (now === resetAt) recovers immediately; denied requests did not consume quota
    now = 15_000;
    expect(limiter.check("chat")).toEqual({ allowed: true });
    expect(limiter.check("chat")).toEqual({ allowed: true });
    expect(limiter.check("chat")).toEqual({ allowed: false, retryAfterSeconds: 5 });
  });

  it("tracks independent keys separately", () => {
    const limiter = createRateLimiter({ maxRequests: 1, windowMs: 10_000, now: () => 1_000 });

    expect(limiter.check("alpha")).toEqual({ allowed: true });
    expect(limiter.check("alpha")).toEqual({ allowed: false, retryAfterSeconds: 10 });
    expect(limiter.check("beta")).toEqual({ allowed: true });
    expect(limiter.check("beta")).toEqual({ allowed: false, retryAfterSeconds: 10 });
  });

  it("prunes expired entries from the head of the map on subsequent checks", () => {
    let now = 0;
    const limiter = createRateLimiter({ maxRequests: 1, windowMs: 1_000, now: () => now });

    expect(limiter.check("old-1")).toEqual({ allowed: true });
    now = 100;
    expect(limiter.check("old-2")).toEqual({ allowed: true });
    now = 900;
    expect(limiter.check("still-active")).toEqual({ allowed: true });

    const deletedKeys: unknown[] = [];
    const realDelete = Map.prototype.delete;
    const spy = vi.spyOn(Map.prototype, "delete").mockImplementation(function (
      this: Map<unknown, unknown>,
      key: unknown,
    ) {
      deletedKeys.push(key);
      return realDelete.call(this, key);
    });
    try {
      // Advance past old-1 (1000) and old-2 (1100), but before still-active (1900).
      now = 1_500;
      expect(limiter.check("fresh")).toEqual({ allowed: true });
      expect(deletedKeys).toContain("old-1");
      expect(deletedKeys).toContain("old-2");
      expect(deletedKeys).not.toContain("still-active");
    } finally {
      spy.mockRestore();
    }
  });

  it("clamps clock rollback monotonically so expiry order and unvisited cleanup stay intact", () => {
    let now = 5_000;
    const limiter = createRateLimiter({ maxRequests: 1, windowMs: 1_000, now: () => now });

    // Key A inserted at 5,000 -> resetAt = 6,000
    expect(limiter.check("a")).toEqual({ allowed: true });
    // Clock jumps backwards to 4,500; logical clock stays at 5,000 -> Key B gets resetAt = 6,000
    now = 4_500;
    expect(limiter.check("b")).toEqual({ allowed: true });
    // Denied on A during rollback still returns integer >= 1
    expect(limiter.check("a")).toEqual({ allowed: false, retryAfterSeconds: 1 });

    // Advance to 6,000 and check an unrelated key: both unvisited A and B must be pruned.
    const deletedKeys: unknown[] = [];
    const realDelete = Map.prototype.delete;
    const spy = vi.spyOn(Map.prototype, "delete").mockImplementation(function (
      this: Map<unknown, unknown>,
      key: unknown,
    ) {
      deletedKeys.push(key);
      return realDelete.call(this, key);
    });
    try {
      now = 6_000;
      expect(limiter.check("c")).toEqual({ allowed: true });
      expect(deletedKeys).toContain("a");
      expect(deletedKeys).toContain("b");
    } finally {
      spy.mockRestore();
    }
  });

  it("works with the default clock when now is omitted", () => {
    const limiter = createRateLimiter({ maxRequests: 1, windowMs: 60_000 });
    expect(limiter.check("default-clock")).toEqual({ allowed: true });
    const denied = limiter.check("default-clock");
    expect(denied.allowed).toBe(false);
    if (!denied.allowed) {
      expect(Number.isInteger(denied.retryAfterSeconds)).toBe(true);
      expect(denied.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    }
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "throws RangeError when the injected clock returns %s",
    (badTime) => {
      const limiter = createRateLimiter({ maxRequests: 1, windowMs: 1_000, now: () => badTime });
      expect(() => limiter.check("chat")).toThrow(RangeError);
    },
  );
});

describe("readBodyWithinLimit", { timeout: 1000 }, () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid maxBytes (%s) with LimitConfigError",
    async (bad) => {
      const req = new Request("http://localhost/api/chat", { method: "POST", body: "a" });
      await expect(readBodyWithinLimit(req, bad)).rejects.toMatchObject({
        name: "LimitConfigError",
        field: "maxBytes",
      });
    },
  );

  it("returns empty string when request.body is null", async () => {
    const req = new Request("http://localhost/api/chat", { method: "GET" });
    expect(await readBodyWithinLimit(req, 10)).toEqual({ ok: true, text: "" });
  });

  it("passes exact byte limit for ASCII and multi-byte UTF-8 across chunk boundaries", async () => {
    // "あ" (3 bytes) + "😀" (4 bytes) + "a" (1 byte) = 8 bytes
    const sample = "あ😀a";
    const encoded = new TextEncoder().encode(sample);
    expect(encoded.byteLength).toBe(8);

    // Split inside multi-byte sequences: [2 bytes, 3 bytes, 3 bytes]
    const chunks = [encoded.slice(0, 2), encoded.slice(2, 5), encoded.slice(5)];
    const exactReq = streamRequest(streamFromChunks(chunks));
    expect(await readBodyWithinLimit(exactReq, 8)).toEqual({ ok: true, text: sample });

    // Exceeds by 1 byte -> payload-too-large
    const overReq = streamRequest(streamFromChunks(chunks));
    expect(await readBodyWithinLimit(overReq, 7)).toEqual({
      ok: false,
      error: "payload-too-large",
    });
  });

  it("rejects valid oversized Content-Length immediately without pulling the body stream", async () => {
    let pulls = 0;
    let cancelled = false;
    const stream = streamFromChunks([new TextEncoder().encode("hello")], {
      onPull: () => {
        pulls += 1;
      },
      onCancel: () => {
        cancelled = true;
      },
    });
    const req = streamRequest(stream, { "content-length": " 999999999999 " });

    expect(await readBodyWithinLimit(req, 10)).toEqual({
      ok: false,
      error: "payload-too-large",
    });
    expect(pulls).toBe(0);
    expect(cancelled).toBe(true);
  });

  it("handles rejecting body.cancel() cleanly on oversized Content-Length", async () => {
    const stream = streamFromChunks([new TextEncoder().encode("hello")], {
      onCancel: () => Promise.reject(new Error("cancel-boom")),
    });
    const req = streamRequest(stream, { "content-length": "100" });

    expect(await readBodyWithinLimit(req, 10)).toEqual({
      ok: false,
      error: "payload-too-large",
    });
  });

  it("handles oversized Content-Length when request.body is null", async () => {
    const req = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-length": "50" },
    });
    expect(await readBodyWithinLimit(req, 10)).toEqual({
      ok: false,
      error: "payload-too-large",
    });
  });

  it.each([
    ["omitted", {}],
    ["under-reported spoofed", { "content-length": "4" }],
    ["non-numeric", { "content-length": "abc" }],
    ["negative", { "content-length": "-5" }],
    ["decimal", { "content-length": "4.5" }],
  ])(
    "cancels stream reading once actual bytes exceed limit (%s Content-Length)",
    async (_label, headers) => {
      let pulls = 0;
      let cancelled = false;
      const chunk = new Uint8Array([97, 98, 99, 100]); // 4 bytes
      const stream = streamFromChunks([chunk, chunk, chunk, chunk, chunk], {
        onPull: () => {
          pulls += 1;
        },
        onCancel: () => {
          cancelled = true;
        },
      });
      const req = streamRequest(stream, headers);

      expect(await readBodyWithinLimit(req, 8)).toEqual({
        ok: false,
        error: "payload-too-large",
      });
      expect(pulls).toBe(3); // 4 + 4 + 4 = 12 > 8 -> stops immediately, chunks 4 & 5 never pulled
      expect(cancelled).toBe(true);
    },
  );

  it("handles rejecting reader.cancel() cleanly when stream exceeds limit", async () => {
    const chunk = new Uint8Array(6);
    const stream = streamFromChunks([chunk, chunk], {
      onCancel: () => Promise.reject(new Error("reader-cancel-secret")),
    });
    const req = streamRequest(stream);

    expect(await readBodyWithinLimit(req, 8)).toEqual({
      ok: false,
      error: "payload-too-large",
    });
  });

  it("converts pre-limit stream read failure into invalid-body without leaking error details", async () => {
    const secret = "SECRET_STREAM_ERROR_MARKER_987";
    const stream = streamFromChunks([new Uint8Array([97])], {
      throwAt: { index: 1, error: new Error(secret) },
    });
    const req = streamRequest(stream);

    const result = await readBodyWithinLimit(req, 100);
    expect(result).toEqual({ ok: false, error: "invalid-body" });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});

function extractMockModel(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [
        {
          type: "text",
          text: JSON.stringify({ title: "Boundary task", priority: "low", dueDate: null }),
        },
      ],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 5, noCache: 5, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 5, text: 5, reasoning: undefined },
      },
      warnings: [],
    },
  });
}

function agentMockModel(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text: "Done." }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 5, noCache: 5, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 5, text: 5, reasoning: undefined },
      },
      warnings: [],
    },
  });
}

describe("stage 4 extractTask input limit (5.1, 5.2, 8.5)", { timeout: 1000 }, () => {
  it("keeps all committed EVAL_CASES within EXTRACT_MAX_TEXT_CHARS", () => {
    const cases = parseEvalSet(EVAL_CASES);
    expect(cases.length).toBeGreaterThan(0);
    for (const evalCase of cases) {
      expect(evalCase.text.length, evalCase.id).toBeLessThanOrEqual(EXTRACT_MAX_TEXT_CHARS);
    }
  });

  it("allows text of exact EXTRACT_MAX_TEXT_CHARS length", async () => {
    const model = extractMockModel();
    const result = await extractTask(model, {
      text: "a".repeat(EXTRACT_MAX_TEXT_CHARS),
      referenceDate: "2026-12-06",
    });
    expect(result.task.title).toBe("Boundary task");
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("rejects text exceeding EXTRACT_MAX_TEXT_CHARS before calling the model without leaking text", async () => {
    const model = extractMockModel();
    const secret = "SECRET_EXTRACT_INPUT_5412";
    const overText = `${secret}${"x".repeat(EXTRACT_MAX_TEXT_CHARS + 1 - secret.length)}`;
    expect(overText.length).toBe(EXTRACT_MAX_TEXT_CHARS + 1);

    let caught: unknown;
    try {
      await extractTask(model, { text: overText, referenceDate: "2026-12-06" });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ExtractConfigError);
    const err = caught as ExtractConfigError;
    expect(err.field).toBe("text");
    expect(err.cause).toBeUndefined();
    expect(err.message).not.toContain(secret);
    expect(JSON.stringify(Object.fromEntries(Object.entries(err)))).not.toContain(secret);
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});

describe("stage 5 createGuardedAgent input limit and re-exports (5.3, 5.4, 5.5, 8.5)", {
  timeout: 1000,
}, () => {
  it("re-exports the exact agent limit references from limits.ts", () => {
    expect(AGENT_EXPORTED_DEFAULTS).toBe(DEFAULT_AGENT_LIMITS);
    expect(AGENT_EXPORTED_CEILINGS).toBe(AGENT_LIMIT_CEILINGS);
    expect(SESSION_MAX_APPROVAL_ROUNDS).toBe(MAX_APPROVAL_ROUNDS);
  });

  it("allows a request of exact AGENT_MAX_REQUEST_CHARS length", async () => {
    const model = agentMockModel();
    const agent = createGuardedAgent({ model, store: createTaskStore() });
    const result = await agent.start("a".repeat(AGENT_MAX_REQUEST_CHARS));

    expect(result.status).toBe("stopped");
    if (result.status === "stopped") {
      expect(result.stopReason).toBe("completed");
    }
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it.each([
    ["empty string", ""],
    ["whitespace only", "   \t\n  "],
  ])(
    "rejects %s request with AgentConfigError(request) even when abortSignal is already aborted",
    async (_label, blank) => {
      const model = agentMockModel();
      const agent = createGuardedAgent({ model, store: createTaskStore() });
      const aborter = new AbortController();
      aborter.abort();

      let caught: unknown;
      try {
        await agent.start(blank, { abortSignal: aborter.signal });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AgentConfigError);
      const err = caught as AgentConfigError;
      expect(err.field).toBe("request");
      expect(err.approvalIds).toEqual([]);
      expect(err.cause).toBeUndefined();
      expect(model.doGenerateCalls).toHaveLength(0);
    },
  );

  it("rejects request exceeding AGENT_MAX_REQUEST_CHARS without calling the model or leaking the request", async () => {
    const model = agentMockModel();
    const agent = createGuardedAgent({ model, store: createTaskStore() });
    const secret = "SECRET_AGENT_REQUEST_8821";
    const overRequest = `${secret}${"z".repeat(AGENT_MAX_REQUEST_CHARS + 1 - secret.length)}`;
    expect(overRequest.length).toBe(AGENT_MAX_REQUEST_CHARS + 1);

    const aborter = new AbortController();
    aborter.abort();

    let caught: unknown;
    try {
      await agent.start(overRequest, { abortSignal: aborter.signal });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AgentConfigError);
    const err = caught as AgentConfigError;
    expect(err.field).toBe("request");
    expect(err.approvalIds).toEqual([]);
    expect(err.cause).toBeUndefined();
    expect(err.message).not.toContain(secret);
    expect(JSON.stringify(Object.fromEntries(Object.entries(err)))).not.toContain(secret);
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});
