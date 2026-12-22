import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_STREAM_ERROR_TEXT, CHAT_SYSTEM, streamChat } from "@/lib/ai/chat";
import type { ChatMessage } from "@/lib/ai/chat-request";
import { CHAT_MAX_OUTPUT_TOKENS } from "@/lib/ai/limits";

/**
 * Acceptance tests of `streamChat`. Only `MockLanguageModelV4`
 * is used: no real model, no Ollama, no network. Each test has a 1000 ms limit (non-functional
 * requirement). Retries of a retryable error would wait for seconds, so the content checks of 6.4 and 6.5
 * use an error that the SDK does not retry (`isRetryable: false`); the one retry test moves a fake clock.
 *
 * The expected values come from the requirements and from the fixtures below, never from what
 * `streamChat` printed.
 */

const PER_TEST_TIMEOUT = { timeout: 1000 } as const;
/** How long a test waits for a part that must already be there. Only a failing test waits this long. */
const DEADLINE_MS = 500;

const PROMPT_MARKER = "PROMPT-BODY-MARKER-4f1a";
const SDK_MESSAGE_MARKER = "SDK-ERROR-MESSAGE-MARKER-7d3b";
const PROVIDER_ADDRESS = "https://provider.invalid/v1/chat";

type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type ModelPart = StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never;
type Prompt = NonNullable<MockLanguageModelV4["doStreamCalls"][number]>["prompt"];

// ---------------------------------------------------------------------------------------------------
// Histories
// ---------------------------------------------------------------------------------------------------

function user(id: string, text: string): ChatMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

function assistant(id: string, text: string): ChatMessage {
  return { id, role: "assistant", parts: [{ type: "text", text, state: "done" }] };
}

// ---------------------------------------------------------------------------------------------------
// Model parts and models
// ---------------------------------------------------------------------------------------------------

const FINISH: ModelPart = {
  type: "finish",
  finishReason: { unified: "stop", raw: "stop" },
  usage: {
    inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 5, text: 5, reasoning: undefined },
  },
};

const TEXT_START: ModelPart = { type: "text-start", id: "t1" };
const TEXT_END: ModelPart = { type: "text-end", id: "t1" };

function delta(text: string): ModelPart {
  return { type: "text-delta", id: "t1", delta: text };
}

/** A complete answer: start, one part per fragment, end, finish. */
function answer(...fragments: readonly string[]): ModelPart[] {
  return [TEXT_START, ...fragments.map(delta), TEXT_END, FINISH];
}

function streamOf(parts: readonly ModelPart[]): ReadableStream<ModelPart> {
  return new ReadableStream<ModelPart>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
}

/** A model that answers every call with the given parts, all at once. */
function modelAnswering(parts: readonly ModelPart[]): MockLanguageModelV4 {
  return new MockLanguageModelV4({ doStream: async () => ({ stream: streamOf(parts) }) });
}

/** A model whose stream the test moves one part at a time. */
function controlledModel() {
  let controller: ReadableStreamDefaultController<ModelPart> | undefined;
  let cancelled = false;
  const stream = new ReadableStream<ModelPart>({
    start(started) {
      controller = started;
    },
    cancel() {
      cancelled = true;
    },
  });
  const model = new MockLanguageModelV4({ doStream: async () => ({ stream }) });

  /** Enqueues parts. Throws if the stream was cancelled, as it is after an abort. */
  const push = (...parts: ModelPart[]): void => {
    for (const part of parts) controller?.enqueue(part);
  };
  /**
   * Like `push`, but only a stream that the SDK cancelled may refuse the parts: nothing more can reach it.
   * Any other failure is a bug of the test or of the code under test and is rethrown.
   */
  const tryPush = (...parts: ModelPart[]): void => {
    try {
      push(...parts);
    } catch (error) {
      if (!cancelled) throw error;
    }
  };
  const tryClose = (): void => {
    try {
      controller?.close();
    } catch (error) {
      if (!cancelled) throw error;
    }
  };
  /** True once the SDK has cancelled the model's stream, which it does after an abort. */
  const wasCancelled = (): boolean => cancelled;
  return { model, push, tryPush, tryClose, wasCancelled };
}

/** An error the SDK does not retry. Its message, address, and request body all hold secrets. */
function fatalError(): APICallError {
  return new APICallError({
    message: `${SDK_MESSAGE_MARKER} at ${PROVIDER_ADDRESS}`,
    url: PROVIDER_ADDRESS,
    requestBodyValues: { prompt: PROMPT_MARKER },
    statusCode: 401,
    isRetryable: false,
  });
}

// ---------------------------------------------------------------------------------------------------
// Reading what the response sends
// ---------------------------------------------------------------------------------------------------

/** One `data:` line of the response: a JSON object, or the end marker. */
type SseData = { readonly type: string; readonly [key: string]: unknown } | "[DONE]";

function parseSse(text: string): SseData[] {
  const events: SseData[] = [];
  for (const block of text.split("\n\n")) {
    if (!block.startsWith("data: ")) continue;
    const payload = block.slice("data: ".length);
    events.push(payload === "[DONE]" ? "[DONE]" : (JSON.parse(payload) as SseData));
  }
  return events;
}

function typesOf(events: readonly SseData[]): string[] {
  return events.map((event) => (event === "[DONE]" ? event : event.type));
}

/** The text of every `text-delta` part, in the order sent. */
function deltasOf(events: readonly SseData[]): unknown[] {
  return events.flatMap((event) =>
    event !== "[DONE]" && event.type === "text-delta" ? [event.delta] : [],
  );
}

/** The `error` parts, which carry the text the browser shows. */
function errorsOf(events: readonly SseData[]): unknown[] {
  return events.flatMap((event) => (event !== "[DONE]" && event.type === "error" ? [event] : []));
}

async function readAll(response: Response): Promise<{ text: string; events: SseData[] }> {
  const text = await response.text();
  return { text, events: parseSse(text) };
}

function withDeadline<T>(promise: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), DEADLINE_MS);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Reads a response part by part, so that a test can look at what has arrived so far. `readUntil` waits
 * for a predicate over the events read so far; it fails when the response ends first or the next part
 * does not arrive within `DEADLINE_MS`.
 */
function incrementalReader(response: Response) {
  if (response.body === null) throw new Error("the response has no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events: SseData[] = [];
  let buffer = "";
  let ended = false;

  /** Parses every complete block in the buffer and keeps the unfinished tail for the next chunk. */
  const takeCompleteEvents = (): void => {
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    events.push(...parseSse(blocks.map((block) => `${block}\n\n`).join("")));
  };

  const readUntil = async (
    predicate: (read: readonly SseData[]) => boolean,
    what: string,
  ): Promise<void> => {
    while (!predicate(events)) {
      if (ended) throw new Error(`the response ended before ${what}`);
      const chunk = await withDeadline(reader.read(), `no part arrived for: ${what}`);
      if (chunk.done) {
        ended = true;
        // The last block may lack its blank line; the SSE format ends with one, but nothing may be lost.
        events.push(...parseSse(buffer));
        buffer = "";
      } else {
        buffer += decoder.decode(chunk.value, { stream: true });
        takeCompleteEvents();
      }
    }
  };

  return {
    events,
    readUntil,
    readToEnd: (): Promise<void> => readUntil(() => ended, "the end of the response"),
  };
}

function hasDelta(text: string): (events: readonly SseData[]) => boolean {
  return (events) => deltasOf(events).includes(text);
}

// ---------------------------------------------------------------------------------------------------
// The text that the model received
// ---------------------------------------------------------------------------------------------------

/** Each message of the prompt as `[role, text]`. A part that is not text shows as `[type]`. */
function roleAndText(prompt: Prompt): Array<[string, string]> {
  return prompt.map((message) => [
    message.role,
    typeof message.content === "string"
      ? message.content
      : message.content
          .map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
          .join(""),
  ]);
}

// ---------------------------------------------------------------------------------------------------
// Console capture
// ---------------------------------------------------------------------------------------------------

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
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------------------------------
// The tests
// ---------------------------------------------------------------------------------------------------

describe("the model is the argument", PER_TEST_TIMEOUT, () => {
  it("calls the model that was passed, once, and no other model", async () => {
    const passed = modelAnswering(answer("Hi"));
    const bystander = modelAnswering(answer("Other"));

    const response = await streamChat(passed, { messages: [user("u1", "Hello")] });
    await readAll(response);

    expect(passed.doStreamCalls).toHaveLength(1);
    expect(bystander.doStreamCalls).toHaveLength(0);
  });
});

describe("what the model receives", PER_TEST_TIMEOUT, () => {
  it.each([
    [
      "user, assistant, user",
      [
        user("u1", "First question"),
        assistant("a1", "First answer"),
        user("u2", "Second question"),
      ],
      [
        ["user", "First question"],
        ["assistant", "First answer"],
        ["user", "Second question"],
      ],
    ],
    ["a single user message", [user("u1", "Only question")], [["user", "Only question"]]],
    [
      "two full turns and a new question",
      [
        user("u1", "Q one"),
        assistant("a1", "A one"),
        user("u2", "Q two"),
        assistant("a2", "A two"),
        user("u3", "Q three"),
      ],
      [
        ["user", "Q one"],
        ["assistant", "A one"],
        ["user", "Q two"],
        ["assistant", "A two"],
        ["user", "Q three"],
      ],
    ],
  ])(
    "passes the history of %s in the same order, roles, and text, after the fixed system message",
    async (_name, history, expected) => {
      const model = modelAnswering(answer("ok"));

      await readAll(await streamChat(model, { messages: history }));

      expect(model.doStreamCalls).toHaveLength(1);
      const prompt = model.doStreamCalls[0]?.prompt;
      expect(prompt).toBeDefined();
      expect(roleAndText(prompt ?? [])).toEqual([["system", CHAT_SYSTEM], ...expected]);
    },
  );

  it("has a fixed system message that is real text, not an empty string", () => {
    expect(CHAT_SYSTEM.trim()).not.toBe("");
  });

  it("sends the model no tools", async () => {
    const model = modelAnswering(answer("ok"));

    await readAll(await streamChat(model, { messages: [user("u1", "Hello")] }));

    const call = model.doStreamCalls[0];
    expect(call).toBeDefined();
    // The requirement is the tools. The SDK fills `toolChoice` with its own default (`auto`); with no
    // tools it has nothing to choose from, so it is not part of 1.6.
    expect(call?.tools).toBeUndefined();
  });

  it("sets no temperature and caps the output at CHAT_MAX_OUTPUT_TOKENS (1.6, ADR 8-11)", async () => {
    const model = modelAnswering(answer("ok"));

    await readAll(await streamChat(model, { messages: [user("u1", "Hello")] }));

    const call = model.doStreamCalls[0];
    expect(call?.temperature).toBeUndefined();
    expect(call?.maxOutputTokens).toBe(CHAT_MAX_OUTPUT_TOKENS);
  });
});

describe("fragments are sent as they come", PER_TEST_TIMEOUT, () => {
  it("can read the first fragment before the model has finished", async () => {
    const mock = controlledModel();
    const response = await streamChat(mock.model, { messages: [user("u1", "Hello")] });
    const sse = incrementalReader(response);

    // The finish part of the model has not been sent. Only a stream that passes fragments on as they
    // come can show the first one now.
    mock.push(TEXT_START, delta("Hel"));
    await sse.readUntil(hasDelta("Hel"), "the first text-delta, before the model finished");
    expect(typesOf(sse.events)).not.toContain("finish");

    mock.push(delta("lo"));
    await sse.readUntil(hasDelta("lo"), "the second text-delta, before the model finished");
    expect(typesOf(sse.events)).not.toContain("finish");

    mock.push(TEXT_END, FINISH);
    mock.tryClose();
    await sse.readToEnd();

    expect(deltasOf(sse.events)).toEqual(["Hel", "lo"]);
    expect(typesOf(sse.events)).toContain("finish");
  });

  it("sends the fragments in the order the model produced them", async () => {
    const model = modelAnswering(answer("one ", "two ", "three"));

    const { events } = await readAll(await streamChat(model, { messages: [user("u1", "Count")] }));

    expect(deltasOf(events)).toEqual(["one ", "two ", "three"]);
  });
});

describe("the response and the end of the stream", PER_TEST_TIMEOUT, () => {
  it("is a 200 event stream", async () => {
    const response = await streamChat(modelAnswering(answer("Hi")), {
      messages: [user("u1", "Hello")],
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    await readAll(response);
  });

  it("goes start, text-start, text-delta, text-end, finish-step, finish, [DONE], with no start-step", async () => {
    const model = modelAnswering(answer("Hel", "lo"));

    const { text, events } = await readAll(
      await streamChat(model, { messages: [user("u1", "Hello")] }),
    );

    expect(typesOf(events)).toEqual([
      "start",
      "text-start",
      "text-delta",
      "text-delta",
      "text-end",
      "finish-step",
      "finish",
      "[DONE]",
    ]);
    // Not as a part type and not anywhere else in the body (ADR 3-3).
    expect(text).not.toContain("start-step");
  });
});

describe("an abort signal reaches the model and stops the text", PER_TEST_TIMEOUT, () => {
  it("hands the model a signal that fires when the one passed in fires", async () => {
    const mock = controlledModel();
    const controller = new AbortController();
    const response = await streamChat(mock.model, {
      messages: [user("u1", "Hello")],
      abortSignal: controller.signal,
    });
    const sse = incrementalReader(response);
    mock.push(TEXT_START, delta("first"));
    await sse.readUntil(hasDelta("first"), "the first text-delta");

    const received = mock.model.doStreamCalls[0]?.abortSignal;
    expect(received, "the model must receive an abort signal").toBeDefined();
    expect(received?.aborted).toBe(false);

    controller.abort();

    expect(received?.aborted).toBe(true);
    mock.tryClose();
  });

  it("sends no text part after the signal fires, even when the model keeps producing", async () => {
    const mock = controlledModel();
    const controller = new AbortController();
    const response = await streamChat(mock.model, {
      messages: [user("u1", "Hello")],
      abortSignal: controller.signal,
    });
    const sse = incrementalReader(response);
    mock.push(TEXT_START, delta("first"));
    await sse.readUntil(hasDelta("first"), "the first text-delta");

    controller.abort();
    // The model keeps producing, as a slow provider may. Whatever reaches the response now is a leak.
    mock.tryPush(delta("second"), delta("third"), TEXT_END, FINISH);
    mock.tryClose();
    await sse.readToEnd();

    expect(deltasOf(sse.events)).toEqual(["first"]);
  });
});

describe("an abort before any text arrived", PER_TEST_TIMEOUT, () => {
  it("sends no text part when the signal fires before the model produced anything", async () => {
    const mock = controlledModel();
    const controller = new AbortController();
    const response = await streamChat(mock.model, {
      messages: [user("u1", "Hello")],
      abortSignal: controller.signal,
    });
    const sse = incrementalReader(response);

    controller.abort();
    // The model starts producing only now, as a slow provider may. Whatever reaches the response is a leak.
    mock.tryPush(TEXT_START, delta("late"), TEXT_END, FINISH);
    await sse.readToEnd();

    // The SDK cancelled the model's stream, so the producer saw a real cancellation, not some other failure.
    // The cancel can arrive a few milliseconds after the response ends (seen on Node 26.15.1), so wait for
    // it. The producer must not close its stream first: a closed stream is never cancelled.
    await expect
      .poll(() => mock.wasCancelled(), { message: "the SDK must cancel the model's stream" })
      .toBe(true);
    expect(deltasOf(sse.events)).toEqual([]);
    for (const textPart of ["text-start", "text-delta", "text-end"]) {
      expect(typesOf(sse.events), `${textPart} must not be sent after the abort`).not.toContain(
        textPart,
      );
    }
    // A model call that was made got a signal that had already fired.
    const received = mock.model.doStreamCalls[0]?.abortSignal;
    if (received !== undefined) expect(received.aborted).toBe(true);
  });
});

describe("a failed model call", PER_TEST_TIMEOUT, () => {
  it("answers with the fixed error text and nothing of the error, the address, or the prompt", async () => {
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw fatalError();
      },
    });
    captureConsole();

    const { text, events } = await readAll(
      await streamChat(model, { messages: [user("u1", PROMPT_MARKER)] }),
    );

    expect(errorsOf(events)).toEqual([{ type: "error", errorText: CHAT_STREAM_ERROR_TEXT }]);
    expect(CHAT_STREAM_ERROR_TEXT).toBe("The response could not be generated.");
    for (const secret of [SDK_MESSAGE_MARKER, "provider.invalid", PROMPT_MARKER, CHAT_SYSTEM]) {
      expect(text, `the response must not contain ${secret}`).not.toContain(secret);
    }
  });

  it("answers with the same fixed text when the model fails in the middle of an answer", async () => {
    const model = modelAnswering([
      TEXT_START,
      delta("partial"),
      { type: "error", error: new Error(`${SDK_MESSAGE_MARKER} at ${PROVIDER_ADDRESS}`) },
    ]);
    captureConsole();

    const { text, events } = await readAll(
      await streamChat(model, { messages: [user("u1", PROMPT_MARKER)] }),
    );

    expect(deltasOf(events)).toEqual(["partial"]);
    expect(errorsOf(events)).toEqual([{ type: "error", errorText: CHAT_STREAM_ERROR_TEXT }]);
    for (const secret of [SDK_MESSAGE_MARKER, "provider.invalid", PROMPT_MARKER]) {
      expect(text, `the response must not contain ${secret}`).not.toContain(secret);
    }
  });
});

describe("what the server logs on a failure", PER_TEST_TIMEOUT, () => {
  it("logs the kind of the failure and nothing else", async () => {
    const error = fatalError();
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw error;
      },
    });
    const logged = captureConsole();

    await readAll(await streamChat(model, { messages: [user("u1", PROMPT_MARKER)] }));

    // One line, on `console.error`, made of the fixed words and the name of the error.
    expect(logged.calls()).toEqual([["error", [`chat stream failed: ${error.name}`]]]);
  });

  it("logs no message text, no system text, and no part of the error message", async () => {
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw fatalError();
      },
    });
    const logged = captureConsole();

    await readAll(await streamChat(model, { messages: [user("u1", PROMPT_MARKER)] }));

    const everything = JSON.stringify(logged.calls());
    for (const secret of [PROMPT_MARKER, CHAT_SYSTEM, SDK_MESSAGE_MARKER, "provider.invalid"]) {
      expect(everything, `the log must not contain ${secret}`).not.toContain(secret);
    }
  });

  it.each([
    ["an Error of another class", new TypeError(`${SDK_MESSAGE_MARKER} detail`), "TypeError"],
    ["a thrown string", `${SDK_MESSAGE_MARKER} as a string`, "string"],
  ])("logs the kind for %s", async (_name, failure, expectedKind) => {
    const model = modelAnswering([TEXT_START, { type: "error", error: failure }]);
    const logged = captureConsole();

    await readAll(await streamChat(model, { messages: [user("u1", PROMPT_MARKER)] }));

    expect(logged.calls()).toEqual([["error", [`chat stream failed: ${expectedKind}`]]]);
  });

  it.each([
    ["a plain Error", () => new Error("x"), "Error"],
    ["a TypeError", () => new TypeError("x"), "TypeError"],
    ["an SDK error", () => fatalError(), "AI_APICallError"],
  ])(
    "logs a fixed kind, never the name the provider put on %s",
    async (_label, make, expectedKind) => {
      const failure = make();
      // `name` is data from outside. It may hold the prompt, the system text, or the provider's address.
      failure.name = `${PROMPT_MARKER} ${CHAT_SYSTEM}`;
      const model = modelAnswering([TEXT_START, { type: "error", error: failure }]);
      const logged = captureConsole();

      await readAll(await streamChat(model, { messages: [user("u1", PROMPT_MARKER)] }));

      expect(logged.calls()).toEqual([["error", [`chat stream failed: ${expectedKind}`]]]);
    },
  );

  it("logs the name of the retry error once, after the SDK's default retries", async () => {
    vi.useFakeTimers();
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new APICallError({
          message: `${SDK_MESSAGE_MARKER} at ${PROVIDER_ADDRESS}`,
          url: PROVIDER_ADDRESS,
          requestBodyValues: { prompt: PROMPT_MARKER },
          statusCode: 503,
          isRetryable: true,
        });
      },
    });
    const logged = captureConsole();

    const response = await streamChat(model, { messages: [user("u1", PROMPT_MARKER)] });
    const body = readAll(response);
    // The waits between the attempts run on the fake clock, so the test takes no real time.
    await vi.advanceTimersByTimeAsync(60_000);
    const { text } = await body;

    // The first attempt and the SDK's default of two retries: `streamChat` sets no retry count.
    expect(model.doStreamCalls).toHaveLength(3);
    expect(logged.calls()).toEqual([["error", ["chat stream failed: AI_RetryError"]]]);
    for (const secret of [SDK_MESSAGE_MARKER, "provider.invalid", PROMPT_MARKER, CHAT_SYSTEM]) {
      expect(text, `the response must not contain ${secret}`).not.toContain(secret);
      expect(JSON.stringify(logged.calls()), `the log must not contain ${secret}`).not.toContain(
        secret,
      );
    }
  });
});
