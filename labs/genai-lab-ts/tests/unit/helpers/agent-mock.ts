import { MockLanguageModelV4 } from "ai/test";
import type { Task } from "@/lib/ai/extract-task";
import { createTaskStore, type StoredTask, type TaskStore } from "@/lib/ai/task-store";

/**
 * Mock models for the agent tests. The agent talks to the model once per step, so a mock
 * is a list of replies: one per generation request, in order. A reply is either text (the model is done) or a
 * list of tool calls (the model wants the loop to go on). Nothing here reaches the network.
 */

/** One reply of the mock model: what `doGenerate` returns for one generation request. */
export type MockReply = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;

/** Token counts of one reply. A field that is left out is "not reported", as with a model that gives no usage. */
export interface MockUsage {
  readonly input?: number;
  readonly output?: number;
}

/** One reply of 1 input and 1 output token, for tests that do not care about tokens. */
export const DEFAULT_USAGE: MockUsage = { input: 1, output: 1 };

/** A reply that reports no token counts at all. */
export const UNREPORTED_USAGE: MockUsage = {};

function usageOf(usage: MockUsage): MockReply["usage"] {
  return {
    inputTokens: {
      total: usage.input,
      noCache: usage.input,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: { total: usage.output, text: usage.output, reasoning: undefined },
  };
}

/** One tool call of a reply. `input` is turned into the JSON string that a provider would send. */
export interface MockToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: unknown;
}

export function toolCall(toolCallId: string, toolName: string, input: unknown = {}): MockToolCall {
  return { toolCallId, toolName, input };
}

/** The model answers in text and does not call a tool: the loop ends. */
export function textReply(text: string, usage: MockUsage = DEFAULT_USAGE): MockReply {
  return {
    content: [{ type: "text", text }],
    finishReason: { unified: "stop", raw: "stop" },
    usage: usageOf(usage),
    warnings: [],
  };
}

/** The model calls these tools (in this order) and waits for their results: the loop goes on. */
export function toolCallsReply(
  calls: readonly MockToolCall[],
  usage: MockUsage = DEFAULT_USAGE,
): MockReply {
  return {
    content: calls.map((call) => ({
      type: "tool-call",
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: JSON.stringify(call.input),
    })),
    finishReason: { unified: "tool-calls", raw: "tool_calls" },
    usage: usageOf(usage),
    warnings: [],
  };
}

/** The model writes some text and then calls these tools: the text is a raw reply that is not the final answer. */
export function textAndToolCallsReply(
  text: string,
  calls: readonly MockToolCall[],
  usage: MockUsage = DEFAULT_USAGE,
): MockReply {
  const callsReply = toolCallsReply(calls, usage);
  return { ...callsReply, content: [{ type: "text", text }, ...callsReply.content] };
}

/**
 * A model that gives these replies in order, one per generation request. A request after the last reply fails
 * with a message that names it, so a loop that runs longer than the test expects is visible.
 */
export function scriptedModel(replies: readonly MockReply[]): MockLanguageModelV4 {
  let requests = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const reply = replies[requests];
      requests += 1;
      if (reply === undefined) {
        throw new Error(`the mock model has no reply for request ${requests}`);
      }
      return reply;
    },
  });
}

/** A model that answers every request with `reply(n)`, `n` being the 1-based number of the request. */
export function repeatingModel(reply: (requestNumber: number) => MockReply): MockLanguageModelV4 {
  let requests = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      requests += 1;
      return reply(requests);
    },
  });
}

/**
 * A model that calls `listTasks` at every step and never answers in text. Only a limit ends the loop, so the
 * number of generation requests (`doGenerateCalls.length`) is the number of steps that the limit allowed.
 */
export function listTasksEveryStep(usage: MockUsage = DEFAULT_USAGE): MockLanguageModelV4 {
  return repeatingModel((requestNumber) =>
    toolCallsReply([toolCall(`call-${requestNumber}`, "listTasks")], usage),
  );
}

/** One generation request that a mock model recorded (`doGenerateCalls[n]`). */
export type RecordedCall = MockLanguageModelV4["doGenerateCalls"][number];

/** A tool as a generation request offers it to the model: a name and a JSON schema for the input. */
export type OfferedTool = Extract<NonNullable<RecordedCall["tools"]>[number], { type: "function" }>;

/** Every function tool that a generation request offered to the model, in the order it was offered. */
export function offeredTools(call: RecordedCall): OfferedTool[] {
  return (call.tools ?? []).flatMap((offered) => (offered.type === "function" ? [offered] : []));
}

/** Every tool result in the `tool` messages of a generation request, in order, as the model received it. */
export function receivedToolResults(call: RecordedCall) {
  return call.prompt.flatMap((message) =>
    message.role === "tool"
      ? message.content.flatMap((part) =>
          part.type === "tool-result"
            ? [{ toolCallId: part.toolCallId, toolName: part.toolName, output: part.output }]
            : [],
        )
      : [],
  );
}

/** The roles of the messages of a generation request whose JSON text contains `needle`, in order. */
export function rolesContaining(call: RecordedCall, needle: string): string[] {
  return call.prompt
    .filter((message) => JSON.stringify(message).includes(needle))
    .map((message) => message.role);
}

/**
 * A model whose reply depends on what it was sent: `reply` gets the recorded generation request (its prompt
 * and tools) and the 1-based number of the request. Use it for a scenario in which the model reacts to a tool
 * result, so that the test also proves that the result reached the model.
 */
export function reactiveModel(
  reply: (call: RecordedCall, requestNumber: number) => MockReply,
): MockLanguageModelV4 {
  let requests = 0;
  return new MockLanguageModelV4({
    doGenerate: async (call) => {
      requests += 1;
      return reply(call, requests);
    },
  });
}

/**
 * A model that answers the first requests with `before` and then hangs: from request `before.length + 1` on,
 * it does not return until the request's `abortSignal` fires, and then rejects with the signal's reason (what a
 * provider does when its fetch is aborted). The test of a time limit or an abort then depends on the signal
 * only, not on how much real time passes (ADR 5-11). `onHang` runs once the model starts to hang, with the
 * request's signal, so a test can abort its own controller at that moment.
 */
export function hangingModel(
  before: readonly MockReply[] = [],
  onHang?: (signal: AbortSignal | undefined) => void,
): MockLanguageModelV4 {
  let requests = 0;
  return new MockLanguageModelV4({
    doGenerate: async ({ abortSignal }) => {
      const reply = before[requests];
      requests += 1;
      if (reply !== undefined) {
        return reply;
      }
      return new Promise<MockReply>((_resolve, reject) => {
        if (abortSignal === undefined) {
          reject(new Error("the hanging mock model got no abortSignal, so it would hang for ever"));
          return;
        }
        const rejectWithReason = () => {
          reject(abortSignal.reason);
        };
        if (abortSignal.aborted) {
          rejectWithReason();
          return;
        }
        abortSignal.addEventListener("abort", rejectWithReason, { once: true });
        onHang?.(abortSignal);
      });
    },
  });
}

/** A model that answers the first requests with `before` and then throws `error` on every later request. */
export function failingModel(
  error: unknown,
  before: readonly MockReply[] = [],
): MockLanguageModelV4 {
  let requests = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const reply = before[requests];
      requests += 1;
      if (reply !== undefined) {
        return reply;
      }
      throw error;
    },
  });
}

/** A task store that counts its calls. `contents()` reads the tasks without being counted. */
export interface RecordingStore {
  readonly store: TaskStore;
  readonly calls: { list: number; add: number; remove: number };
  readonly contents: () => readonly StoredTask[];
}

export function recordingStore(initial: readonly Task[] = []): RecordingStore {
  const inner = createTaskStore(initial);
  const calls = { list: 0, add: 0, remove: 0 };
  const store: TaskStore = {
    list() {
      calls.list += 1;
      return inner.list();
    },
    add(task) {
      calls.add += 1;
      return inner.add(task);
    },
    remove(id) {
      calls.remove += 1;
      return inner.remove(id);
    },
  };
  return { store, calls, contents: () => inner.list() };
}
