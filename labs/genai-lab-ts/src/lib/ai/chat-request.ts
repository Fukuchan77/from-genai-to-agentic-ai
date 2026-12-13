// Stage 3: the check of a chat request body, done once at the route's boundary.
// Only erasable syntax: the Node-run checks load this module through Node's type stripping, and
// tsconfig.json (`erasableSyntaxOnly`, `verbatimModuleSyntax`) makes `mise run typecheck` enforce it.
import "server-only";
import { z } from "zod";
import {
  CHAT_MAX_ID_CHARS,
  CHAT_MAX_MESSAGE_CHARS,
  CHAT_MAX_MESSAGES,
  CHAT_MAX_TOTAL_CHARS,
} from "./limits.ts";

// ---------------------------------------------------------------------------------------------------
// The schema: what `useChat` sends and nothing else (ADR 3-3)
// ---------------------------------------------------------------------------------------------------

// Every object is strict, so a key that is not listed here is refused. Nothing is `.readonly()`:
// `convertToModelMessages` takes a mutable array, so a `readonly` one would not be accepted.

/** The user's text. The client never sets `state` on it, so it is not accepted. */
const userTextPartSchema = z.strictObject({
  type: z.literal("text"),
  text: z.string(),
});

/**
 * The assistant's text, as the client rebuilt it from the stream. `state` is `streaming` while it grows
 * and `done` once it is complete; Stop can leave `streaming` behind. `providerMetadata` and `citations`
 * are not accepted: `convertToModelMessages` turns `providerMetadata` into provider settings, so the
 * browser must not supply it (ADR 3-3).
 */
const assistantTextPartSchema = z.strictObject({
  type: z.literal("text"),
  text: z.string(),
  state: z.enum(["streaming", "done"]).optional(),
});

/**
 * An `id` or `messageId`: at most `CHAT_MAX_ID_CHARS` UTF-16 code units (ADR 8-11). Zod's `.max()` counts
 * Unicode code points, so a string of emoji would pass it at twice the length; `.length` counts code units,
 * the same unit as the other character limits in `limits.ts`.
 */
const idSchema = z.string().refine((value) => value.length <= CHAT_MAX_ID_CHARS);

/** `metadata` may be left out and nothing else: `useChat` sets none, and JSON drops `undefined`. */
const noMetadata = z.never().optional();

const userMessageSchema = z.strictObject({
  id: idSchema,
  role: z.literal("user"),
  parts: z.array(userTextPartSchema),
  metadata: noMetadata,
});

const assistantMessageSchema = z.strictObject({
  id: idSchema,
  role: z.literal("assistant"),
  parts: z.array(assistantTextPartSchema),
  metadata: noMetadata,
});

const chatMessageSchema = z.discriminatedUnion("role", [userMessageSchema, assistantMessageSchema]);

const chatRequestSchema = z.strictObject({
  /** The chat's identifier. It is accepted and not used. */
  id: idSchema,
  messages: z.array(chatMessageSchema),
  trigger: z.enum(["submit-message", "regenerate-message"]),
  /** Present only when the client names the message to regenerate. */
  messageId: idSchema.optional(),
});

/**
 * A message of a validated history. It is the schema's own output, so it can be assigned to the SDK's
 * `UIMessage` and passed to `convertToModelMessages` without a type assertion.
 */
export type ChatMessage = z.output<typeof chatMessageSchema>;

// ---------------------------------------------------------------------------------------------------
// The result
// ---------------------------------------------------------------------------------------------------

/** The kinds of invalid request. Fixed values; the response never echoes the request. */
export type ChatRequestErrorCode =
  | "invalid-json" // 2.2
  | "unknown-key" // 2.3
  | "invalid-shape" // a wrong type or a missing field
  | "invalid-role" // 2.4
  | "unsupported-part" // 2.6
  | "invalid-history" // 2.5: empty, or the last message is not from the user
  | "empty-text" // 2.7
  | "too-many-messages" // stage 8
  | "message-too-long" // stage 9
  | "total-text-too-long"; // stage 10

export type ChatRequestResult =
  | { readonly ok: true; readonly messages: ChatMessage[] }
  | { readonly ok: false; readonly error: ChatRequestErrorCode };

function refused(error: ChatRequestErrorCode): ChatRequestResult {
  return { ok: false, error };
}

// ---------------------------------------------------------------------------------------------------
// Stages 2 to 4: the structure of the JSON, before any value is judged
// ---------------------------------------------------------------------------------------------------

// The allowed keys are the schemas' own, so a key is listed in one place only.
const REQUEST_KEYS = Object.keys(chatRequestSchema.shape);
const MESSAGE_KEYS = Object.keys(userMessageSchema.shape);
const USER_PART_KEYS = Object.keys(userTextPartSchema.shape);
const ASSISTANT_PART_KEYS = Object.keys(assistantTextPartSchema.shape);

type JsonRecord = Record<string, unknown>;

/** A JSON object: not `null`, not an array. */
function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/** `Object.keys` lists a JSON key named `__proto__` too, because `JSON.parse` makes it an own property. */
function hasOnlyKeys(value: JsonRecord, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

/**
 * Stages 2, 3, and 4 of the plan, in order. Each check runs over the whole body (every message, every part,
 * in array order) before the next check starts, so the first failure is the same whatever the order of the
 * messages in the body. Nothing here throws, whatever `body` holds.
 */
function structureError(body: unknown): ChatRequestErrorCode | undefined {
  // Stage 2: the body.
  if (!isRecord(body)) return "invalid-shape";
  if (!hasOnlyKeys(body, REQUEST_KEYS)) return "unknown-key";

  // Stage 3: the messages.
  const messages: unknown = body.messages;
  if (!isArray(messages)) return "invalid-shape";
  if (!messages.every(isRecord)) return "invalid-shape";
  if (!messages.every((message) => hasOnlyKeys(message, MESSAGE_KEYS))) return "unknown-key";
  if (!messages.every((message) => typeof message.role === "string")) return "invalid-shape";
  if (!messages.every((message) => message.role === "user" || message.role === "assistant")) {
    return "invalid-role";
  }

  // Stage 4: the parts. Each part is paired with the role of its message, which decides its keys.
  const parts: Array<{ role: unknown; part: unknown }> = [];
  for (const message of messages) {
    if (!isArray(message.parts)) return "invalid-shape";
    for (const part of message.parts) parts.push({ role: message.role, part });
  }
  const typedParts: Array<{ role: unknown; part: JsonRecord }> = [];
  for (const { role, part } of parts) {
    if (!isRecord(part) || typeof part.type !== "string") return "invalid-shape";
    typedParts.push({ role, part });
  }
  if (typedParts.some(({ part }) => part.type !== "text")) return "unsupported-part";
  const keysOf = (role: unknown): readonly string[] =>
    role === "user" ? USER_PART_KEYS : ASSISTANT_PART_KEYS;
  if (typedParts.some(({ role, part }) => !hasOnlyKeys(part, keysOf(role)))) return "unknown-key";

  return undefined;
}

// ---------------------------------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------------------------------

/**
 * Reads a request body and returns the validated history, or the kind of the first thing wrong.
 *
 * Seven stages run in this order, and the first stage that fails decides the code:
 * 1. `JSON.parse` (`invalid-json`); 2 to 4. the structure (`structureError`); 5. the values, by the strict
 * schema (`invalid-shape`); 6. the history is not empty and ends with the user (`invalid-history`);
 * 7. every user message has a part, and every user text has a character that is not white space
 * (`empty-text`). It never throws, and `error` is always one of the fixed codes, never a piece of the request.
 */
export function parseChatRequest(bodyText: string): ChatRequestResult {
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return refused("invalid-json");
  }

  const structure = structureError(body);
  if (structure !== undefined) return refused(structure);

  const request = chatRequestSchema.safeParse(body);
  if (!request.success) return refused("invalid-shape");
  const { messages } = request.data;

  if (messages.at(-1)?.role !== "user") return refused("invalid-history");

  const emptyUserText = messages.some(
    (message) =>
      message.role === "user" &&
      (message.parts.length === 0 || message.parts.some((part) => part.text.trim() === "")),
  );
  if (emptyUserText) return refused("empty-text");

  // Stage 8: message count ceiling.
  if (messages.length > CHAT_MAX_MESSAGES) return refused("too-many-messages");

  // Stage 9: per-message character ceiling, checked across every message before stage 10.
  let totalChars = 0;
  for (const message of messages) {
    let messageChars = 0;
    for (const part of message.parts) {
      messageChars += part.text.length;
    }
    if (messageChars > CHAT_MAX_MESSAGE_CHARS) return refused("message-too-long");
    totalChars += messageChars;
  }

  // Stage 10: combined text character ceiling across all messages.
  if (totalChars > CHAT_MAX_TOTAL_CHARS) return refused("total-text-too-long");

  return { ok: true, messages };
}
