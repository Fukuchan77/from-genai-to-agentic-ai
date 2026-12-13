import {
  AbstractChat,
  APICallError,
  type ChatState,
  type ChatStatus,
  DefaultChatTransport,
  type UIMessage,
} from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleChatRequest } from "@/lib/ai/chat";
import { CHAT_RATE_LIMIT, createRateLimiter } from "@/lib/ai/limits";

/**
 * Round trips between the real AI SDK client and `handleChatRequest` (ADR 3-12).
 *
 * `AbstractChat` is the class that `useChat` is built on, and `DefaultChatTransport` is the transport
 * `useChat` uses. Both are the SDK's own; only the `ChatState` (where the messages live) is written here,
 * the smallest one that works. The transport's `fetch` is `handleChatRequest` itself, so every request the
 * client really builds goes through the real check, in this process, with no network. If a version of the
 * SDK adds a field to a message or a part, the schema refuses the second turn and these tests fail.
 *
 * The history that the client holds when it sends is recorded by the test itself, from the client's own
 * state, and the model's prompt is compared with it. Neither side is taken from the other.
 */

const PER_TEST_TIMEOUT = { timeout: 1000 } as const;
/** How long a test waits for a thing that must already be happening. Only a failing test waits this long. */
const DEADLINE_MS = 500;
const API = "http://localhost/api/chat";

type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type ModelPart = StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never;

// ---------------------------------------------------------------------------------------------------
// The client's state, the smallest one that `AbstractChat` accepts
// ---------------------------------------------------------------------------------------------------

class TestChatState implements ChatState<UIMessage> {
  messages: UIMessage[] = [];
  error: Error | undefined = undefined;
  #status: ChatStatus = "ready";
  readonly #listeners = new Set<() => void>();

  get status(): ChatStatus {
    return this.#status;
  }

  set status(value: ChatStatus) {
    this.#status = value;
    this.#notify();
  }

  pushMessage = (message: UIMessage): void => {
    this.messages = [...this.messages, message];
    this.#notify();
  };

  popMessage = (): void => {
    this.messages = this.messages.slice(0, -1);
    this.#notify();
  };

  replaceMessage = (index: number, message: UIMessage): void => {
    this.messages = [
      ...this.messages.slice(0, index),
      this.snapshot(message),
      ...this.messages.slice(index + 1),
    ];
    this.#notify();
  };

  snapshot = <T>(thing: T): T => structuredClone(thing);

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Resolves when `predicate` holds, checked now and after every change of the state. */
  until(predicate: () => boolean, what: string): Promise<void> {
    if (predicate()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#listeners.delete(check);
        reject(new Error(`timed out waiting for: ${what}`));
      }, DEADLINE_MS);
      const check = (): void => {
        if (!predicate()) return;
        clearTimeout(timer);
        this.#listeners.delete(check);
        resolve();
      };
      this.#listeners.add(check);
    });
  }
}

class TestChat extends AbstractChat<UIMessage> {}

// ---------------------------------------------------------------------------------------------------
// Models that the test steps through, one answer per call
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

/** What the model does on one call. */
interface Reply {
  respond: () => Promise<StreamResult>;
}

/** An answer that is complete at once. */
function complete(...fragments: readonly string[]): Reply {
  const parts = [TEXT_START, ...fragments.map(delta), TEXT_END, FINISH];
  return {
    respond: async () => ({
      stream: new ReadableStream<ModelPart>({
        start(controller) {
          for (const part of parts) controller.enqueue(part);
          controller.close();
        },
      }),
    }),
  };
}

/** An answer that starts, then fails inside the stream. */
function failingInTheStream(partial: string): Reply {
  return {
    respond: async () => ({
      stream: new ReadableStream<ModelPart>({
        start(controller) {
          controller.enqueue(TEXT_START);
          controller.enqueue(delta(partial));
          controller.enqueue({ type: "error", error: new Error("provider broke") });
          controller.close();
        },
      }),
    }),
  };
}

/** A call that fails before any part: the request never got an answer. Not retried by the SDK. */
function failingAtTheStart(): Reply {
  return {
    respond: async () => {
      throw new APICallError({
        message: "provider unreachable",
        url: "https://provider.invalid/v1",
        requestBodyValues: {},
        statusCode: 401,
        isRetryable: false,
      });
    },
  };
}

/** An answer that the test feeds by hand, so that a Stop can come at a chosen moment. */
function held() {
  let controller: ReadableStreamDefaultController<ModelPart> | undefined;
  let cancelled = false;
  let markCalled: () => void = () => undefined;
  const called = new Promise<void>((resolve) => {
    markCalled = resolve;
  });
  const reply: Reply = {
    respond: async () => {
      markCalled();
      return {
        stream: new ReadableStream<ModelPart>({
          start(started) {
            controller = started;
          },
          cancel() {
            cancelled = true;
          },
        }),
      };
    },
  };
  /** Only a stream that the SDK cancelled may refuse the parts; any other failure is rethrown. */
  const tryPush = (...parts: ModelPart[]): void => {
    try {
      for (const part of parts) controller?.enqueue(part);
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
  return { reply, called, tryPush, tryClose };
}

/** A model that gives the replies in order, one per call. A call beyond the script fails the test. */
function modelWithScript(replies: readonly Reply[]): MockLanguageModelV4 {
  let next = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const reply = replies[next];
      next += 1;
      if (reply === undefined)
        throw new Error(`the model was called ${next} times; the script has ${replies.length}`);
      return reply.respond();
    },
  });
}

// ---------------------------------------------------------------------------------------------------
// The client under test
// ---------------------------------------------------------------------------------------------------

/** `[role, text]` of every message, the form that both the client's history and the model's prompt reduce to. */
type RoleAndText = Array<[string, string]>;

function ofUiMessages(messages: readonly UIMessage[]): RoleAndText {
  return messages
    .filter((message) => message.parts.length > 0)
    .map((message) => [
      message.role,
      message.parts.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join(""),
    ]);
}

function ofPrompt(prompt: readonly { role: string; content: unknown }[]): RoleAndText {
  return prompt
    .filter((message) => message.role !== "system")
    .map((message) => {
      const content = message.content;
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .map((part: { type: string; text?: string }) =>
                  part.type === "text" ? (part.text ?? "") : `[${part.type}]`,
                )
                .join("")
            : "?";
      return [message.role, text];
    });
}

interface Sent {
  /** The status code that `handleChatRequest` answered. */
  status: number;
  /** The `trigger` of the request body, as the client wrote it. */
  trigger: unknown;
  /** The client's history at the moment it sent the request. */
  history: RoleAndText;
}

function startClient(model: MockLanguageModelV4) {
  const state = new TestChatState();
  const sent: Sent[] = [];
  const rateLimiter = createRateLimiter(CHAT_RATE_LIMIT);
  const chat = new TestChat({
    state,
    transport: new DefaultChatTransport({
      api: API,
      fetch: async (url, init) => {
        const request = new Request(url, init);
        const body: unknown = await request.clone().json();
        const history = ofUiMessages(state.messages);
        const response = await handleChatRequest(request, model, { rateLimiter });
        sent.push({
          status: response.status,
          trigger:
            typeof body === "object" && body !== null && "trigger" in body
              ? body.trigger
              : undefined,
          history,
        });
        return response;
      },
    }),
  });
  return { chat, state, sent };
}

function silenceConsole(): void {
  for (const method of ["error", "warn", "info", "log", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

function promptOfCall(model: MockLanguageModelV4, index: number): RoleAndText {
  const call = model.doStreamCalls[index];
  expect(call, `the model must have been called ${index + 1} times`).toBeDefined();
  return ofPrompt(call?.prompt ?? []);
}

/** Every request was answered 200, and the model's prompt for each equals the history the client held. */
function expectEveryRequestAcceptedAndMatched(
  sent: readonly Sent[],
  model: MockLanguageModelV4,
): void {
  expect(model.doStreamCalls).toHaveLength(sent.length);
  sent.forEach((request, index) => {
    expect(request.status, `request ${index + 1} must be accepted`).toBe(200);
    expect(promptOfCall(model, index), `the prompt of request ${index + 1}`).toEqual(
      request.history,
    );
  });
}

// ---------------------------------------------------------------------------------------------------
// The tests
// ---------------------------------------------------------------------------------------------------

describe("a conversation with the SDK's own client (2.1, 3.4, 5.2, 5.4)", PER_TEST_TIMEOUT, () => {
  it("accepts send, second send, Stop before any fragment, send, Stop mid-answer, regenerate, stream error, regenerate", async () => {
    silenceConsole();
    const beforeFirstFragment = held();
    const midAnswer = held();
    const model = modelWithScript([
      complete("A one"),
      complete("A two"),
      beforeFirstFragment.reply,
      midAnswer.reply,
      complete("A four"),
      failingInTheStream("broken"),
      complete("A five"),
    ]);
    const { chat, state, sent } = startClient(model);

    // 1. A first send, answered in full.
    await chat.sendMessage({ text: "Q one" });
    expect(chat.status).toBe("ready");
    expect(ofUiMessages(chat.messages)).toEqual([
      ["user", "Q one"],
      ["assistant", "A one"],
    ]);

    // 2. A second send: the history now holds the assistant message the client built from the stream.
    await chat.sendMessage({ text: "Q two" });
    expect(ofUiMessages(chat.messages)).toEqual([
      ["user", "Q one"],
      ["assistant", "A one"],
      ["user", "Q two"],
      ["assistant", "A two"],
    ]);

    // 3. Stop before the model produced anything.
    const third = chat.sendMessage({ text: "Q three" });
    await beforeFirstFragment.called;
    await chat.stop();
    await third;
    beforeFirstFragment.tryClose();
    expect(chat.status).toBe("ready");
    expect(model.doStreamCalls[2]?.abortSignal?.aborted, "the model's signal fired (4.4)").toBe(
      true,
    );

    // 4. A send after that Stop, then a Stop in the middle of the answer.
    const fourth = chat.sendMessage({ text: "Q four" });
    await midAnswer.called;
    midAnswer.tryPush(TEXT_START, delta("par"));
    await state.until(
      () =>
        ofUiMessages(chat.messages).some(([role, text]) => role === "assistant" && text === "par"),
      "the partial answer shown",
    );
    await chat.stop();
    await fourth;
    midAnswer.tryPush(delta("tial"), TEXT_END, FINISH);
    midAnswer.tryClose();
    expect(chat.status).toBe("ready");
    expect(model.doStreamCalls[3]?.abortSignal?.aborted, "the model's signal fired (4.4)").toBe(
      true,
    );
    expect(
      JSON.stringify(ofUiMessages(chat.messages)),
      "nothing after the Stop is shown",
    ).not.toContain("partial");

    // 5. Regenerate: the last assistant message (the partial one) goes, and a new answer comes.
    await chat.regenerate();
    expect(chat.status).toBe("ready");
    expect(ofUiMessages(chat.messages).at(-1)).toEqual(["assistant", "A four"]);
    expect(
      JSON.stringify(ofUiMessages(chat.messages)),
      "the partial answer is gone (5.2)",
    ).not.toContain('par"');

    // 6. A send whose stream fails in the middle.
    await chat.sendMessage({ text: "Q five" });
    expect(chat.status).toBe("error");

    // 7. Regenerate after the failure.
    await chat.regenerate();
    expect(chat.status).toBe("ready");
    expect(ofUiMessages(chat.messages).at(-1)).toEqual(["assistant", "A five"]);

    // Every request was accepted, and the model got what the client held.
    expectEveryRequestAcceptedAndMatched(sent, model);
    expect(sent.map((request) => request.trigger)).toEqual([
      "submit-message",
      "submit-message",
      "submit-message",
      "submit-message",
      "regenerate-message",
      "submit-message",
      "regenerate-message",
    ]);

    // Anchors that do not come from the client's history, but from the requirements.
    expect(promptOfCall(model, 1)).toEqual([
      ["user", "Q one"],
      ["assistant", "A one"],
      ["user", "Q two"],
    ]);
    // 3.4: the second turn after Stop carries everything so far, including the unanswered question.
    expect(promptOfCall(model, 3).slice(0, 5)).toEqual([
      ["user", "Q one"],
      ["assistant", "A one"],
      ["user", "Q two"],
      ["assistant", "A two"],
      ["user", "Q three"],
    ]);
    expect(promptOfCall(model, 3).at(-1)).toEqual(["user", "Q four"]);
    // 5.2: the regenerate request ends with the question, and the removed partial answer is not in it.
    expect(promptOfCall(model, 4).at(-1)).toEqual(["user", "Q four"]);
    expect(JSON.stringify(promptOfCall(model, 4))).not.toContain("par");
  });

  it("sends a history that holds an answer that Stop left unfinished (state: streaming)", async () => {
    silenceConsole();
    const midAnswer = held();
    const model = modelWithScript([midAnswer.reply, complete("A two")]);
    const { chat, state, sent } = startClient(model);

    const first = chat.sendMessage({ text: "Q one" });
    await midAnswer.called;
    midAnswer.tryPush(TEXT_START, delta("half an ans"));
    await state.until(
      () =>
        ofUiMessages(chat.messages).some(
          ([role, text]) => role === "assistant" && text === "half an ans",
        ),
      "the partial answer shown",
    );
    await chat.stop();
    await first;
    midAnswer.tryClose();
    // The client keeps the text part in the state it had when it was stopped.
    const partial = chat.messages.at(-1)?.parts.at(-1);
    expect(partial).toMatchObject({ type: "text", text: "half an ans" });

    await chat.sendMessage({ text: "Q two" });

    expectEveryRequestAcceptedAndMatched(sent, model);
    expect(promptOfCall(model, 1)).toEqual([
      ["user", "Q one"],
      ["assistant", "half an ans"],
      ["user", "Q two"],
    ]);
  });

  it("sends a history that holds an assistant text that Stop left empty (Stop right after text-start)", async () => {
    silenceConsole();
    const afterTextStart = held();
    const model = modelWithScript([afterTextStart.reply, complete("A two")]);
    const { chat, state, sent } = startClient(model);

    const first = chat.sendMessage({ text: "Q one" });
    await afterTextStart.called;
    afterTextStart.tryPush(TEXT_START);
    // The client now holds an assistant message whose only part is a text with no characters.
    await state.until(
      () => chat.messages.at(-1)?.role === "assistant",
      "the empty assistant message shown",
    );
    await chat.stop();
    await first;
    afterTextStart.tryClose();
    expect(chat.messages.at(-1)).toMatchObject({
      role: "assistant",
      parts: [{ type: "text", text: "" }],
    });

    await chat.sendMessage({ text: "Q two" });

    expectEveryRequestAcceptedAndMatched(sent, model);
    expect(promptOfCall(model, 1)).toEqual([
      ["user", "Q one"],
      ["assistant", ""],
      ["user", "Q two"],
    ]);
  });

  it("regenerates with the same history when the first request failed before any answer (5.4)", async () => {
    silenceConsole();
    const model = modelWithScript([failingAtTheStart(), complete("A one")]);
    const { chat, sent } = startClient(model);

    await chat.sendMessage({ text: "Q one" });
    expect(chat.status).toBe("error");
    const afterFailure = ofUiMessages(chat.messages);
    expect(afterFailure.at(-1)).toEqual(["user", "Q one"]);

    await chat.regenerate();

    expect(chat.status).toBe("ready");
    expectEveryRequestAcceptedAndMatched(sent, model);
    // 5.4: the user's message stays, and the second request carries the same history as the first.
    expect(promptOfCall(model, 0)).toEqual([["user", "Q one"]]);
    expect(promptOfCall(model, 1)).toEqual([["user", "Q one"]]);
    expect(sent.map((request) => request.trigger)).toEqual([
      "submit-message",
      "regenerate-message",
    ]);
  });
});
