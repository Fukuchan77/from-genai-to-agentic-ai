// Stage 8: the single point of definition for all input limits, rate limits, and agent iteration
// limits across the lab (constitution principle 7).
// Only erasable syntax: Node-run scripts load this module through Node's type stripping, and
// tsconfig.json (`erasableSyntaxOnly`, `verbatimModuleSyntax`) makes `mise run typecheck` enforce it.
// No model IDs, environment variables, network calls, or filesystem access belong here.
import "server-only";

// ---------------------------------------------------------------------------------------------------
// Input, rate, and iteration limit constants (every numeric value is a positive finite integer)
// ---------------------------------------------------------------------------------------------------

/** Maximum UTF-8 byte length of a `/api/chat` request body (64 KiB). */
export const CHAT_MAX_BODY_BYTES = 65_536;

/** Maximum number of messages accepted in one `/api/chat` request. */
export const CHAT_MAX_MESSAGES = 40;

/** Maximum UTF-16 code-unit length of text parts within one `/api/chat` message. */
export const CHAT_MAX_MESSAGE_CHARS = 4_000;

/** Maximum combined UTF-16 code-unit length across all messages in one `/api/chat` request. */
export const CHAT_MAX_TOTAL_CHARS = 20_000;

/** Maximum UTF-16 code-unit length of a chat `id` or `messageId` (`useChat` generates 16 characters). */
export const CHAT_MAX_ID_CHARS = 128;

/**
 * Maximum number of tokens the model may generate for one `/api/chat` answer. Without it the provider
 * SDK sends the per-model ceiling (up to 128,000 for some Anthropic models), so one allowed request could
 * cost far more than its 20,000-character input suggests (ADR 8-11).
 */
export const CHAT_MAX_OUTPUT_TOKENS = 2_048;

/** Fixed-window rate limit applied to `/api/chat`. */
export const CHAT_RATE_LIMIT: Readonly<{
  readonly maxRequests: number;
  readonly windowMs: number;
}> = Object.freeze({
  maxRequests: 20,
  windowMs: 60_000,
});

/** Single default bucket key for `/api/chat` (untrusted proxy headers are never used as keys). */
export const CHAT_RATE_LIMIT_KEY = "chat";

/** Maximum UTF-16 code-unit length of `text` passed to `extractTask` (stage 4). */
export const EXTRACT_MAX_TEXT_CHARS = 2_000;

/** Maximum UTF-16 code-unit length of `request` passed to `createGuardedAgent().start` (stage 5). */
export const AGENT_MAX_REQUEST_CHARS = 2_000;

/**
 * The three limits of an agent run. Each one is an integer of 1 or more and at most its ceiling.
 * A limit can be left out (the default is used) but never switched off.
 */
export interface AgentLimits {
  /** The most steps (generation requests) of one run. */
  readonly maxSteps?: number;
  /** The most input plus output tokens of one run, summed over its steps. */
  readonly maxTotalTokens?: number;
  /** The most time of one run, in milliseconds. */
  readonly timeoutMs?: number;
}

/** Default agent limits applied when the caller omits them (stage 5, re-exported from agent.ts). */
export const DEFAULT_AGENT_LIMITS: Readonly<Required<AgentLimits>> = Object.freeze({
  maxSteps: 8,
  maxTotalTokens: 20_000,
  timeoutMs: 120_000,
});

/** Largest permitted agent limits (stage 5, re-exported from agent.ts). */
export const AGENT_LIMIT_CEILINGS: Readonly<Required<AgentLimits>> = Object.freeze({
  maxSteps: 20,
  maxTotalTokens: 100_000,
  timeoutMs: 300_000,
});

/** Maximum approval resume rounds in the CLI agent session (stage 5, re-exported from agent-session.ts). */
export const MAX_APPROVAL_ROUNDS = 5;

// ---------------------------------------------------------------------------------------------------
// Configuration errors
// ---------------------------------------------------------------------------------------------------

export type LimitConfigField = "maxRequests" | "windowMs" | "maxBytes";

/**
 * A limit configuration value was not a positive finite integer.
 * The message names only the field and requirement, never the rejected value, and carries no `cause`.
 */
export class LimitConfigError extends Error {
  override readonly name = "LimitConfigError";
  readonly field: LimitConfigField;

  constructor(field: LimitConfigField, requirement: string) {
    super(`${field} must be ${requirement}`);
    this.field = field;
  }
}

function assertPositiveInteger(field: LimitConfigField, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new LimitConfigError(field, "an integer of 1 or more");
  }
}

// ---------------------------------------------------------------------------------------------------
// In-memory fixed-window rate limiter (injectable clock, amortized O(1) expiry pruning)
// ---------------------------------------------------------------------------------------------------

export interface RateLimiterConfig {
  readonly maxRequests: number;
  readonly windowMs: number;
  readonly now?: () => number;
}

export type RateLimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number };

export interface RateLimiter {
  check(key: string): RateLimitDecision;
}

interface WindowEntry {
  count: number;
  resetAt: number;
}

/**
 * Creates an in-memory fixed-window rate limiter.
 *
 * Because every entry shares the same `windowMs` and the limiter clamps observed timestamps to a
 * monotonic logical clock (`Math.max(lastNow, now())`), `resetAt` is non-decreasing in insertion
 * order even if the underlying clock moves backwards. `check()` prunes expired entries from the
 * head of the `Map` in amortized O(1) time so unvisited expired keys do not accumulate.
 */
export function createRateLimiter(config: RateLimiterConfig): RateLimiter {
  assertPositiveInteger("maxRequests", config.maxRequests);
  assertPositiveInteger("windowMs", config.windowMs);

  const { maxRequests, windowMs } = config;
  const nowFn = config.now ?? (() => Date.now());
  const windows = new Map<string, WindowEntry>();
  let lastNow = Number.NEGATIVE_INFINITY;

  return {
    check(key: string): RateLimitDecision {
      const rawTime = nowFn();
      if (!Number.isFinite(rawTime)) {
        throw new RangeError("rate limiter clock must return a finite number");
      }
      const currentTime = Math.max(lastNow, rawTime);
      lastNow = currentTime;

      for (const [entryKey, entry] of windows) {
        if (currentTime < entry.resetAt) break;
        windows.delete(entryKey);
      }

      const existing = windows.get(key);
      if (existing === undefined) {
        windows.set(key, { count: 1, resetAt: currentTime + windowMs });
        return { allowed: true };
      }

      if (existing.count >= maxRequests) {
        const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - currentTime) / 1_000));
        return { allowed: false, retryAfterSeconds };
      }

      existing.count += 1;
      return { allowed: true };
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// Bounded UTF-8 request body reader
// ---------------------------------------------------------------------------------------------------

export type ReadBodyResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: "payload-too-large" | "invalid-body" };

/**
 * Reads a Fetch `Request` body as UTF-8 text while enforcing a hard byte limit.
 *
 * - Rejects a valid integer `Content-Length` above `maxBytes` before pulling from the stream.
 * - Ignores missing, non-integer, or under-reported `Content-Length` headers and counts actual
 *   streamed bytes, cancelling the reader as soon as the limit is exceeded.
 * - Decodes incrementally with `TextDecoder({ stream: true })` so multi-byte UTF-8 sequences split
 *   across chunks are preserved.
 * - Converts stream read failures prior to exceeding the limit into `{ ok: false, error: "invalid-body" }`
 *   without leaking exception details.
 */
export async function readBodyWithinLimit(
  request: Request,
  maxBytes: number,
): Promise<ReadBodyResult> {
  assertPositiveInteger("maxBytes", maxBytes);

  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const trimmed = contentLength.trim();
    if (/^\d+$/.test(trimmed) && Number(trimmed) > maxBytes) {
      await request.body?.cancel().catch(() => undefined);
      return { ok: false, error: "payload-too-large" };
    }
  }

  if (request.body === null) {
    return { ok: true, text: "" };
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, error: "payload-too-large" };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { ok: true, text };
  } catch {
    return { ok: false, error: "invalid-body" };
  } finally {
    reader.releaseLock();
  }
}
