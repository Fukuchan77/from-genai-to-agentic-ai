import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleChatRequest } from "@/lib/ai/chat";
import { parseChatRequest } from "@/lib/ai/chat-request";
import { CHAT_RATE_LIMIT, createRateLimiter } from "@/lib/ai/limits";

/**
 * Acceptance tests of the request check and of `handleChatRequest`. Only
 * `MockLanguageModelV4` is used: no real model, no Ollama, no network. Each test has a 1000 ms limit
 * (non-functional requirement).
 *
 * The expected codes come from the plan's "judgement table" (Interfaces / Contracts) and from its seven
 * stages, never from what the code under test returned. Every body that must be refused carries `MARKER`
 * (except the two that have no text at all), so that "the response does not hold the request's text"
 * is a statement about a response that could have held it.
 */

const PER_TEST_TIMEOUT = { timeout: 1000 } as const;

/** Text that only the request holds. Whatever the response says, it must not contain this. */
const MARKER = "REQUEST-TEXT-MARKER-3c9e";
const CHAT_URL = "http://localhost/api/chat";
/** The chat id also carries the marker: it is request text too, so even a refusal without a message holds some. */
const CHAT_ID = `chat-${MARKER}`;

type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type ModelPart = StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never;

// ---------------------------------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------------------------------

const FINISH: ModelPart = {
  type: "finish",
  finishReason: { unified: "stop", raw: "stop" },
  usage: {
    inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 5, text: 5, reasoning: undefined },
  },
};

function answer(...fragments: readonly string[]): ModelPart[] {
  return [
    { type: "text-start", id: "t1" },
    ...fragments.map((delta): ModelPart => ({ type: "text-delta", id: "t1", delta })),
    { type: "text-end", id: "t1" },
    FINISH,
  ];
}

/** A model that answers every call with the given parts, all at once. */
function modelAnswering(parts: readonly ModelPart[]): MockLanguageModelV4 {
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

// ---------------------------------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------------------------------

const json = (value: unknown): string => JSON.stringify(value);

function textPart(text: string, extra: Record<string, unknown> = {}) {
  return { type: "text", text, ...extra };
}

function user(id: string, text: string = MARKER) {
  return { id, role: "user", parts: [textPart(text)] };
}

function assistant(id: string, text: string) {
  return { id, role: "assistant", parts: [textPart(text, { state: "done" })] };
}

/** A valid body, with some keys replaced. A key set to `undefined` is left out of the JSON. */
function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: CHAT_ID, trigger: "submit-message", messages: [user("u1")], ...overrides };
}

function post(bodyText: string, signal?: AbortSignal): Request {
  return new Request(CHAT_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: bodyText,
    signal,
  });
}

// ---------------------------------------------------------------------------------------------------
// Reading what comes back
// ---------------------------------------------------------------------------------------------------

/** The `type` of every `data:` line of an event stream, and `[DONE]` for the end marker. */
function sseTypes(text: string): string[] {
  const types: string[] = [];
  for (const block of text.split("\n\n")) {
    if (!block.startsWith("data: ")) continue;
    const payload = block.slice("data: ".length);
    const parsed: unknown = payload === "[DONE]" ? payload : JSON.parse(payload);
    if (parsed === "[DONE]") types.push("[DONE]");
    else if (typeof parsed === "object" && parsed !== null && "type" in parsed) {
      types.push(String(parsed.type));
    }
  }
  return types;
}

const CONSOLE_METHODS = ["error", "warn", "info", "log", "debug"] as const;

/** Records every call to the console. Nothing is printed. `vi.restoreAllMocks` puts the console back. */
function captureConsole(): { calls: () => Array<[method: string, args: unknown[]]> } {
  const recorded: Array<[string, unknown[]]> = [];
  for (const method of CONSOLE_METHODS) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      recorded.push([method, args]);
    });
  }
  return { calls: () => recorded };
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------------
// 2.1: what is accepted
// ---------------------------------------------------------------------------------------------------

describe("a request in the shape the chat screen sends is accepted (2.1)", PER_TEST_TIMEOUT, () => {
  it.each([
    ["a submit", validBody({ trigger: "submit-message" })],
    ["a regenerate", validBody({ trigger: "regenerate-message" })],
    [
      "a regenerate that names the message (messageId)",
      validBody({ trigger: "regenerate-message", messageId: "a1" }),
    ],
    [
      "a second turn",
      validBody({ messages: [user("u1", "Q one"), assistant("a1", "A one"), user("u2", "Q two")] }),
    ],
    [
      "an assistant text that Stop left empty and still streaming",
      validBody({
        messages: [
          user("u1", "Q one"),
          { id: "a1", role: "assistant", parts: [textPart("", { state: "streaming" })] },
          user("u2", "Q two"),
        ],
      }),
    ],
    [
      "an assistant message without parts",
      validBody({
        messages: [user("u1", "Q one"), { id: "a1", role: "assistant", parts: [] }, user("u2")],
      }),
    ],
    [
      "an assistant text of only white space",
      validBody({ messages: [user("u1", "Q one"), assistant("a1", "  \n "), user("u2")] }),
    ],
    [
      "two user messages in a row (Stop before the first fragment leaves one)",
      validBody({ messages: [user("u1", "Q one"), user("u2", "Q two")] }),
    ],
  ])("answers 200 with an event stream for %s, and calls the model once", async (_name, body) => {
    const model = modelAnswering(answer("Hi"));

    const response = await handleChatRequest(post(json(body)), model);
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(sseTypes(text)).toContain("text-delta");
    expect(sseTypes(text).at(-1)).toBe("[DONE]");
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it("hands the validated history, unchanged, to the model", async () => {
    const model = modelAnswering(answer("Hi"));
    const body = validBody({
      messages: [user("u1", "Q one"), assistant("a1", "A one"), user("u2", "Q two")],
    });

    await (await handleChatRequest(post(json(body)), model)).text();

    const prompt = model.doStreamCalls[0]?.prompt ?? [];
    const roleAndText = prompt.map((message) => [
      message.role,
      typeof message.content === "string"
        ? message.content
        : message.content.map((part) => (part.type === "text" ? part.text : "?")).join(""),
    ]);
    expect(roleAndText.slice(1)).toEqual([
      ["user", "Q one"],
      ["assistant", "A one"],
      ["user", "Q two"],
    ]);
  });

  it("returns the messages exactly as sent, through parseChatRequest", () => {
    const messages = [user("u1", "Q one"), assistant("a1", "A one"), user("u2", "Q two")];

    const result = parseChatRequest(json(validBody({ messages })));

    expect(result).toEqual({ ok: true, messages });
  });
});

// ---------------------------------------------------------------------------------------------------
// 2.2 to 2.8: what is refused
// ---------------------------------------------------------------------------------------------------

type Rejection = readonly [label: string, bodyText: string, code: string];

/** The rows of the plan's judgement table. Each label names the row. */
const TABLE_ROWS: readonly Rejection[] = [
  ["a lone brace (2.2)", "{", "invalid-json"],
  [
    "a body that stops in the middle of a message (2.2)",
    `{"id":"c","messages":[{"id":"u1","role":"user","parts":[{"type":"text","text":"${MARKER}`,
    "invalid-json",
  ],
  ["an empty array", "[]", "invalid-shape"],
  ["a body with a `system` key (2.3)", json(validBody({ system: MARKER })), "unknown-key"],
  [
    "a system message that has `content` and no `parts` (keys come first, 2.3)",
    json(validBody({ messages: [{ id: "s1", role: "system", content: MARKER }, user("u1")] })),
    "unknown-key",
  ],
  [
    "a system message in the right shape (2.4)",
    json(
      validBody({
        messages: [{ id: "s1", role: "system", parts: [textPart(MARKER)] }, user("u1")],
      }),
    ),
    "invalid-role",
  ],
  [
    "a user file part (kind comes before keys, 2.6)",
    json(
      validBody({
        messages: [
          {
            id: "u1",
            role: "user",
            parts: [{ type: "file", mediaType: "image/png", url: `data:text/plain,${MARKER}` }],
          },
        ],
      }),
    ),
    "unsupported-part",
  ],
  [
    "an assistant step-start part (2.6)",
    json(
      validBody({
        messages: [
          user("u1", "Q one"),
          {
            id: "a1",
            role: "assistant",
            parts: [{ type: "step-start" }, textPart(MARKER, { state: "done" })],
          },
          user("u2"),
        ],
      }),
    ),
    "unsupported-part",
  ],
  [
    "a user text part with `state` (2.3)",
    json(
      validBody({
        messages: [{ id: "u1", role: "user", parts: [textPart(MARKER, { state: "done" })] }],
      }),
    ),
    "unknown-key",
  ],
  [
    "an assistant text part with `providerMetadata` (2.3)",
    json(
      validBody({
        messages: [
          user("u1", "Q one"),
          {
            id: "a1",
            role: "assistant",
            parts: [textPart(MARKER, { state: "done", providerMetadata: { any: { x: 1 } } })],
          },
          user("u2"),
        ],
      }),
    ),
    "unknown-key",
  ],
  [
    "an assistant text part with `citations` (2.3)",
    json(
      validBody({
        messages: [
          user("u1", "Q one"),
          {
            id: "a1",
            role: "assistant",
            parts: [textPart(MARKER, { state: "done", citations: [] })],
          },
          user("u2"),
        ],
      }),
    ),
    "unknown-key",
  ],
  [
    "`metadata: null`",
    json(validBody({ messages: [{ ...user("u1"), metadata: null }] })),
    "invalid-shape",
  ],
  ["`messages` that is a string", json(validBody({ messages: MARKER })), "invalid-shape"],
  [
    "`parts` that is an object",
    json(validBody({ messages: [{ id: "u1", role: "user", parts: { text: MARKER } }] })),
    "invalid-shape",
  ],
  [
    "a message without `role`",
    json(validBody({ messages: [{ id: "u1", parts: [textPart(MARKER)] }] })),
    "invalid-shape",
  ],
  [
    "a message with `role: 1`",
    json(validBody({ messages: [{ id: "u1", role: 1, parts: [textPart(MARKER)] }] })),
    "invalid-shape",
  ],
  [
    "`trigger: resume-stream`",
    json(validBody({ trigger: "resume-stream", messages: [user("u1")] })),
    "invalid-shape",
  ],
  ["an empty history (2.5)", json(validBody({ messages: [] })), "invalid-history"],
  [
    "a history that ends with the assistant (2.5)",
    json(validBody({ messages: [user("u1"), assistant("a1", MARKER)] })),
    "invalid-history",
  ],
  [
    "a user message without parts (2.7)",
    json(validBody({ messages: [{ id: "u1", role: "user", parts: [] }] })),
    "empty-text",
  ],
  [
    "a user text of only white space (2.7)",
    json(validBody({ messages: [{ id: "u1", role: "user", parts: [textPart("  \n ")] }] })),
    "empty-text",
  ],
];

/** Rows that follow from the seven stages: each stage covers the whole body before the next one starts. */
const STAGE_ROWS: readonly Rejection[] = [
  [
    "an unknown top-level key beats a bad message (stage 2 before 3)",
    json(validBody({ system: MARKER, messages: [{ id: "u1", role: "system", parts: [] }] })),
    "unknown-key",
  ],
  [
    "a later message's bad role beats an earlier message's file part (stage 3 before 4)",
    json(
      validBody({
        messages: [
          { id: "u1", role: "user", parts: [{ type: "file", url: MARKER }] },
          { id: "s1", role: "system", parts: [textPart(MARKER)] },
          user("u2"),
        ],
      }),
    ),
    "invalid-role",
  ],
  [
    "a later part's kind beats an earlier part's wrong text type (stage 4 before 5)",
    json(
      validBody({
        messages: [
          {
            id: "u1",
            role: "user",
            parts: [
              { type: "text", text: 5 },
              { type: "file", url: MARKER },
            ],
          },
        ],
      }),
    ),
    "unsupported-part",
  ],
  [
    "a wrong value type beats an empty history (stage 5 before 6)",
    json(
      validBody({
        messages: [{ id: 1, role: "user", parts: [textPart(MARKER)] }, assistant("a1", MARKER)],
      }),
    ),
    "invalid-shape",
  ],
  [
    "a history that ends with the assistant beats an empty user text (stage 6 before 7)",
    json(validBody({ messages: [user("u1", "  "), assistant("a1", MARKER)] })),
    "invalid-history",
  ],
  [
    "an earlier user message without parts is refused even when the last one is fine (2.7)",
    json(
      validBody({
        messages: [{ id: "u1", role: "user", parts: [] }, assistant("a1", MARKER), user("u2")],
      }),
    ),
    "empty-text",
  ],
  [
    "an earlier user message of only white space is refused even when the last one is fine (2.7)",
    json(validBody({ messages: [user("u1", " \t"), assistant("a1", MARKER), user("u2")] })),
    "empty-text",
  ],
  [
    "one empty text among several user texts (2.7)",
    json(
      validBody({
        messages: [{ id: "u1", role: "user", parts: [textPart(MARKER), textPart("   ")] }],
      }),
    ),
    "empty-text",
  ],
];

/** Odd bodies that a browser never sends. None may throw or end in a 500. */
const ODD_ROWS: readonly Rejection[] = [
  ["`null`", "null", "invalid-shape"],
  ["a bare string", json(MARKER), "invalid-shape"],
  ["a bare number", "123", "invalid-shape"],
  ["an empty body", "", "invalid-json"],
  ["white space only", " \n ", "invalid-json"],
  ["a `__proto__` key", `{"__proto__":{"x":"${MARKER}"}}`, "unknown-key"],
  ["a `constructor` key", `{"constructor":"${MARKER}"}`, "unknown-key"],
  ["`messages` that holds `null`", json({ messages: [null, MARKER] }), "invalid-shape"],
  ["`messages` that holds an array", json({ messages: [[MARKER]] }), "invalid-shape"],
  [
    "a part that is `null`",
    json(validBody({ messages: [{ id: "u1", role: "user", parts: [null] }] })),
    "invalid-shape",
  ],
  [
    "a part without `type`",
    json(validBody({ messages: [{ id: "u1", role: "user", parts: [{ text: MARKER }] }] })),
    "invalid-shape",
  ],
  [
    "a part with a non-string `type`",
    json(validBody({ messages: [{ id: "u1", role: "user", parts: [{ type: 1, text: MARKER }] }] })),
    "invalid-shape",
  ],
  ["a body without `id`", json(validBody({ id: undefined })), "invalid-shape"],
  ["a body without `trigger`", json(validBody({ trigger: undefined })), "invalid-shape"],
  ["a body without `messages`", json(validBody({ messages: undefined })), "invalid-shape"],
  ["a `messageId` that is a number", json(validBody({ messageId: 5 })), "invalid-shape"],
  [
    "a message without `id`",
    json(validBody({ messages: [{ role: "user", parts: [textPart(MARKER)] }] })),
    "invalid-shape",
  ],
  [
    "a text part with a non-string `text`",
    json(
      validBody({
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: [MARKER] }] }],
      }),
    ),
    "invalid-shape",
  ],
  [
    "an assistant `state` outside streaming and done",
    json(
      validBody({
        messages: [
          user("u1", "Q one"),
          { id: "a1", role: "assistant", parts: [textPart(MARKER, { state: "finished" })] },
          user("u2"),
        ],
      }),
    ),
    "invalid-shape",
  ],
  [
    "`metadata` that holds an object",
    json(validBody({ messages: [{ ...user("u1"), metadata: { note: MARKER } }] })),
    "invalid-shape",
  ],
  [
    "a deeply nested array in `messages`",
    json(validBody({ messages: [JSON.parse(`${"[".repeat(500)}"${MARKER}"${"]".repeat(500)}`)] })),
    "invalid-shape",
  ],
];

/** Rows that carry no request text: nothing for the response to echo. */
const WITHOUT_TEXT = new Set([
  "a lone brace (2.2)",
  "an empty array",
  "`null`",
  "a bare number",
  "an empty body",
  "white space only",
]);

async function expectRefused(label: string, bodyText: string, code: string): Promise<void> {
  const model = modelAnswering(answer("never sent"));
  const logged = captureConsole();

  const response = await handleChatRequest(post(bodyText), model, {
    rateLimiter: createRateLimiter(CHAT_RATE_LIMIT),
  });
  const text = await response.text();

  expect(response.status).toBe(400);
  expect(text).toBe(`{"error":"${code}"}`);
  expect(response.headers.get("content-type")).toMatch(/^application\/json(;|$)/);
  // The request's own text must not come back. A guard: the request did carry it.
  if (!WITHOUT_TEXT.has(label)) expect(bodyText).toContain(MARKER);
  expect(text).not.toContain(MARKER);
  expect(model.doStreamCalls, "the model must not be called").toHaveLength(0);
  expect(logged.calls(), "handleChatRequest logs nothing").toEqual([]);
}

describe(
  "a request in the wrong shape is answered with 400 and a fixed code (2.2 to 2.8)",
  PER_TEST_TIMEOUT,
  () => {
    it.each(TABLE_ROWS)("%s -> %s", async (label, bodyText, code) => {
      await expectRefused(label, bodyText, code);
    });
  },
);

describe("the stages run in order, each over the whole body", PER_TEST_TIMEOUT, () => {
  it.each(STAGE_ROWS)("%s -> %s", async (label, bodyText, code) => {
    await expectRefused(label, bodyText, code);
  });
});

describe("odd bodies never throw and never end in a 500", PER_TEST_TIMEOUT, () => {
  it.each(ODD_ROWS)("%s -> %s", async (label, bodyText, code) => {
    await expectRefused(label, bodyText, code);
  });

  it("never throws from parseChatRequest, whatever the text", () => {
    for (const [, bodyText] of [...TABLE_ROWS, ...STAGE_ROWS, ...ODD_ROWS]) {
      expect(() => parseChatRequest(bodyText), bodyText.slice(0, 40)).not.toThrow();
    }
  });
});

describe("every refusal code is covered (2.2 to 2.7)", PER_TEST_TIMEOUT, () => {
  it("has at least one row for each of the seven codes", () => {
    const codes = new Set([...TABLE_ROWS, ...STAGE_ROWS, ...ODD_ROWS].map(([, , code]) => code));
    expect([...codes].sort()).toEqual(
      [
        "empty-text",
        "invalid-history",
        "invalid-json",
        "invalid-role",
        "invalid-shape",
        "unknown-key",
        "unsupported-part",
      ].sort(),
    );
  });
});

// ---------------------------------------------------------------------------------------------------
// 4.4: the abort signal of the request reaches the model
// ---------------------------------------------------------------------------------------------------

describe("the request's abort signal reaches the model (4.4)", PER_TEST_TIMEOUT, () => {
  it("fires the signal that the model received when the request is aborted", async () => {
    const parts: ModelPart[] = [];
    let controller: ReadableStreamDefaultController<ModelPart> | undefined;
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream<ModelPart>({
          start(started) {
            controller = started;
            for (const part of parts) started.enqueue(part);
          },
        }),
      }),
    });
    parts.push({ type: "text-start", id: "t1" }, { type: "text-delta", id: "t1", delta: "first" });
    const aborter = new AbortController();

    const response = await handleChatRequest(post(json(validBody()), aborter.signal), model, {
      rateLimiter: createRateLimiter(CHAT_RATE_LIMIT),
    });
    const reader = response.body?.getReader();
    expect(reader, "the response has a body").toBeDefined();
    // Read until the model has certainly been called: the first delta is in the stream.
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes("first")) {
      const chunk = await reader?.read();
      if (chunk === undefined || chunk.done) break;
      seen += decoder.decode(chunk.value, { stream: true });
    }

    const received = model.doStreamCalls[0]?.abortSignal;
    expect(received, "the model must receive an abort signal").toBeDefined();
    expect(received?.aborted).toBe(false);

    aborter.abort();

    expect(received?.aborted, "the model's signal fires with the request's").toBe(true);
    await reader?.cancel().catch(() => undefined);
    try {
      controller?.close();
    } catch {
      // The SDK has already cancelled the model's stream after the abort.
    }
  });
});
