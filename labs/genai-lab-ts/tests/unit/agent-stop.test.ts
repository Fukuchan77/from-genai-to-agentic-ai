import { inspect } from "node:util";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import {
  AGENT_LIMIT_CEILINGS,
  AgentConfigError,
  type AgentConfigField,
  type AgentLimits,
  type AgentResult,
  type AgentStopped,
  type ApprovalDecision,
  type AwaitingApproval,
  createGuardedAgent,
  DEFAULT_AGENT_LIMITS,
  STOP_REASONS,
  type StopReason,
} from "@/lib/ai/agent";
import { DEFAULT_MAX_RETRIES } from "@/lib/ai/basics";
import { createTaskStore } from "@/lib/ai/task-store";
import {
  failingModel,
  hangingModel,
  listTasksEveryStep,
  type MockUsage,
  recordingStore,
  repeatingModel,
  scriptedModel,
  textReply,
  toolCall,
  toolCallsReply,
  UNREPORTED_USAGE,
} from "./helpers/agent-mock";

/**
 * Limits and stop reasons of the guarded agent (spec 005, Requirements 5 and 6; plan C3, ADR-3, ADR-4, ADR-5,
 * ADR-8, ADR-11). The first half covers the defaults, the validation of the three limits, and how many generation
 * requests `maxSteps` allows (task 3.1). The second half covers the six stop reasons, their order, and what an
 * ended run records (task 3.4). The defaults and the ceilings are read from the constants: the numbers are
 * estimates (ADR 5-8) and are not written here. Time limits use a model that does not return until its signal
 * fires, never fake timers, so the results do not depend on how fast the machine is (ADR 5-11).
 */

const LIMIT_FIELDS = ["maxSteps", "maxTotalTokens", "timeoutMs"] as const;
type LimitField = (typeof LIMIT_FIELDS)[number];

const REQUEST = "Please tidy my tasks.";

/** The error that `createGuardedAgent` throws for `limits`, or a failure of the test when it does not throw. */
function configErrorFor(limits: AgentLimits): AgentConfigError {
  const model = scriptedModel([textReply("never asked")]);
  try {
    createGuardedAgent({ model, store: createTaskStore(), limits });
  } catch (error) {
    if (error instanceof AgentConfigError) {
      expect(model.doGenerateCalls, "the model must not be called").toHaveLength(0);
      return error;
    }
    throw error;
  }
  throw new Error(`createGuardedAgent accepted ${inspect(limits)}`);
}

/** A `limits` object with one invalid item, and the other two items left out. */
function onlyOne(field: LimitField, value: number): AgentLimits {
  return { [field]: value };
}

/** How many generation requests a run makes when the model calls `listTasks` at every step. */
async function requestsMade(limits: AgentLimits | undefined): Promise<number> {
  const model = listTasksEveryStep();
  const agent = createGuardedAgent({ model, store: createTaskStore(), limits });
  await agent.start(REQUEST);
  return model.doGenerateCalls.length;
}

describe("defaults and ceilings (6.6, 6.7)", { timeout: 1000 }, () => {
  it.each(LIMIT_FIELDS)(
    "has a default of %s that is a positive integer not above its ceiling (6.7)",
    (field) => {
      const value = DEFAULT_AGENT_LIMITS[field];

      expect(Number.isInteger(value), `default ${field}`).toBe(true);
      expect(value, `default ${field}`).toBeGreaterThanOrEqual(1);
      expect(value, `default ${field} against its ceiling`).toBeLessThanOrEqual(
        AGENT_LIMIT_CEILINGS[field],
      );
    },
  );

  it("has defaults and ceilings for the same three items, and no item that switches a limit off (6.6)", () => {
    expect(Object.keys(DEFAULT_AGENT_LIMITS).sort()).toEqual([...LIMIT_FIELDS].sort());
    expect(Object.keys(AGENT_LIMIT_CEILINGS).sort()).toEqual([...LIMIT_FIELDS].sort());
  });

  it("accepts the defaults and the ceilings themselves as limits (they are valid values)", () => {
    const model = scriptedModel([]);

    expect(() =>
      createGuardedAgent({ model, store: createTaskStore(), limits: DEFAULT_AGENT_LIMITS }),
    ).not.toThrow();
    expect(() =>
      createGuardedAgent({ model, store: createTaskStore(), limits: AGENT_LIMIT_CEILINGS }),
    ).not.toThrow();
  });

  it("cannot be changed by a caller that ignores the types (6.6)", () => {
    // Under the types the constants are readonly. A caller that ignores them must still not be able to
    // raise a ceiling or a default, which would be a way to switch a limit off.
    expect(Object.isFrozen(DEFAULT_AGENT_LIMITS)).toBe(true);
    expect(Object.isFrozen(AGENT_LIMIT_CEILINGS)).toBe(true);
  });
});

describe("maxSteps default (6.1)", { timeout: 1000 }, () => {
  it("uses the default when no limits are given", async () => {
    expect(await requestsMade(undefined)).toBe(DEFAULT_AGENT_LIMITS.maxSteps);
  });

  it("uses the default when limits is empty", async () => {
    expect(await requestsMade({})).toBe(DEFAULT_AGENT_LIMITS.maxSteps);
  });

  it("uses the default when only other items are given", async () => {
    expect(await requestsMade({ timeoutMs: DEFAULT_AGENT_LIMITS.timeoutMs })).toBe(
      DEFAULT_AGENT_LIMITS.maxSteps,
    );
    expect(await requestsMade({ maxTotalTokens: DEFAULT_AGENT_LIMITS.maxTotalTokens })).toBe(
      DEFAULT_AGENT_LIMITS.maxSteps,
    );
  });

  it("uses the default when maxSteps is written out as undefined, not an unlimited loop", async () => {
    expect(await requestsMade({ maxSteps: undefined })).toBe(DEFAULT_AGENT_LIMITS.maxSteps);
  });

  it("ignores keys of limits that it does not know, so none of them can lift the default (6.6)", async () => {
    // The nested keys of `limits` are not checked by the types (plan, "Interfaces / Contracts"); the run
    // time reads the three items only. A value that looks like "no limit" must change nothing.
    const widened: AgentLimits & Record<string, unknown> = {
      unlimited: true,
      noLimit: true,
      stopWhen: [],
      maxStepCount: Number.POSITIVE_INFINITY,
    };

    expect(await requestsMade(widened)).toBe(DEFAULT_AGENT_LIMITS.maxSteps);
  });
});

describe("maxSteps given (6.2)", { timeout: 1000 }, () => {
  // The smallest value, one above the default, and the ceiling itself: a limit that is only clamped to the
  // default, or that is off by one at either end, would give a different number of requests.
  const GIVEN = [1, 2, DEFAULT_AGENT_LIMITS.maxSteps + 1, AGENT_LIMIT_CEILINGS.maxSteps];

  it.each(GIVEN)(
    "makes exactly %i generation requests when the model never finishes",
    async (steps) => {
      expect(await requestsMade({ maxSteps: steps })).toBe(steps);
    },
  );

  it("keeps the given values inside the ceiling, so the table above is valid", () => {
    expect(DEFAULT_AGENT_LIMITS.maxSteps + 1).toBeLessThanOrEqual(AGENT_LIMIT_CEILINGS.maxSteps);
  });

  it("takes maxSteps from the limits, with the other two items given at the same time", async () => {
    expect(
      await requestsMade({
        maxSteps: 3,
        maxTotalTokens: DEFAULT_AGENT_LIMITS.maxTotalTokens,
        timeoutMs: DEFAULT_AGENT_LIMITS.timeoutMs,
      }),
    ).toBe(3);
  });

  it("stops after one request when the model answers in text before the limit", async () => {
    // The limit is an upper bound: a model that finishes sooner is not asked again.
    const model = scriptedModel([textReply("done")]);
    const agent = createGuardedAgent({
      model,
      store: createTaskStore(),
      limits: { maxSteps: AGENT_LIMIT_CEILINGS.maxSteps },
    });

    await agent.start(REQUEST);

    expect(model.doGenerateCalls).toHaveLength(1);
  });
});

describe("invalid limits are refused before the model is called (6.3, 6.4, 6.5)", () => {
  const timeout = { timeout: 1000 } as const;

  // Not a positive integer. `-0` is zero. The strings and `null` are what a caller that ignores the types
  // can pass; none of them is a positive integer.
  const NOT_POSITIVE_INTEGERS: ReadonlyArray<readonly [string, number]> = [
    ["0", 0],
    ["-0", -0],
    ["a negative integer", -1],
    ["a fraction", 1.5],
    ["a fraction between 0 and 1", 0.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
  ];

  describe.each(LIMIT_FIELDS)("%s", (field) => {
    it.each(NOT_POSITIVE_INTEGERS)("refuses %s (6.3)", { timeout: 1000 }, (_label, value) => {
      const error = configErrorFor(onlyOne(field, value));

      expect(error.field).toBe(field);
    });

    it("refuses a value one above the ceiling (6.4)", timeout, () => {
      const error = configErrorFor(onlyOne(field, AGENT_LIMIT_CEILINGS[field] + 1));

      expect(error.field).toBe(field);
    });

    it("refuses a value far above the ceiling (6.4)", timeout, () => {
      expect(configErrorFor(onlyOne(field, Number.MAX_SAFE_INTEGER)).field).toBe(field);
      expect(configErrorFor(onlyOne(field, 1e21)).field).toBe(field);
    });

    it("accepts the ceiling itself and the value 1 (the boundaries of the range)", timeout, () => {
      const model = scriptedModel([]);
      const store = createTaskStore();

      expect(() => createGuardedAgent({ model, store, limits: onlyOne(field, 1) })).not.toThrow();
      expect(() =>
        createGuardedAgent({ model, store, limits: onlyOne(field, AGENT_LIMIT_CEILINGS[field]) }),
      ).not.toThrow();
    });
  });

  it(
    "refuses values of the wrong type that a caller can pass when the types are ignored (6.3)",
    timeout,
    () => {
      // JSON.parse returns `any`, which is how a value that is not a number reaches a typed parameter without
      // a type assertion: the shape of an object read from outside the program.
      const fromOutside: ReadonlyArray<readonly [LimitField, string]> = [
        ["maxSteps", '{ "maxSteps": "5" }'],
        ["maxSteps", '{ "maxSteps": null }'],
        ["maxTotalTokens", '{ "maxTotalTokens": true }'],
        ["timeoutMs", '{ "timeoutMs": [1000] }'],
      ];

      for (const [field, json] of fromOutside) {
        const limits: AgentLimits = JSON.parse(json);

        expect(configErrorFor(limits).field, json).toBe(field);
      }
    },
  );

  it(
    "reports the first invalid item in the order maxSteps, maxTotalTokens, timeoutMs (6.5)",
    timeout,
    () => {
      const bad = 0;

      expect(configErrorFor({ maxSteps: bad, maxTotalTokens: bad, timeoutMs: bad }).field).toBe(
        "maxSteps",
      );
      expect(configErrorFor({ maxTotalTokens: bad, timeoutMs: bad }).field).toBe("maxTotalTokens");
      expect(configErrorFor({ timeoutMs: bad }).field).toBe("timeoutMs");
      // A valid item in front does not hide an invalid one behind it.
      expect(configErrorFor({ maxSteps: 1, maxTotalTokens: bad, timeoutMs: bad }).field).toBe(
        "maxTotalTokens",
      );
      expect(configErrorFor({ maxSteps: 1, maxTotalTokens: 1, timeoutMs: bad }).field).toBe(
        "timeoutMs",
      );
    },
  );

  it("reports in that order whatever the order of the keys in the object", timeout, () => {
    expect(configErrorFor({ timeoutMs: 0, maxTotalTokens: 0, maxSteps: 0 }).field).toBe("maxSteps");
    expect(configErrorFor({ timeoutMs: 0, maxTotalTokens: 0 }).field).toBe("maxTotalTokens");
  });

  it(
    "does not call the model when the limits are valid either: creating an agent asks nothing",
    timeout,
    () => {
      const model = scriptedModel([textReply("never asked")]);

      createGuardedAgent({ model, store: createTaskStore(), limits: { maxSteps: 2 } });

      expect(model.doGenerateCalls).toHaveLength(0);
    },
  );

  it("makes no generation request after a refusal, and start is not reachable", timeout, () => {
    const model = listTasksEveryStep();

    expect(() =>
      createGuardedAgent({ model, store: createTaskStore(), limits: { maxSteps: 0 } }),
    ).toThrow(AgentConfigError);
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});

describe("the message of a limit error (6.5)", { timeout: 1000 }, () => {
  // A marker for each field: a value that cannot appear in the message by chance. The value is above the
  // ceiling of every field, so each one is refused for being too large.
  const MARKERS: Readonly<Record<LimitField, number>> = {
    maxSteps: 987_654_321,
    maxTotalTokens: 876_543_219,
    timeoutMs: 765_432_198,
  };

  it.each(LIMIT_FIELDS)("names %s and says what is required, without the value", (field) => {
    const error = configErrorFor(onlyOne(field, MARKERS[field]));

    expect(error.message).toContain(field);
    expect(error.message).toMatch(/must be .+/);
    expect(error.message).not.toContain(String(MARKERS[field]));
    expect(error.cause, "cause").toBeUndefined();
    expect(error.approvalIds, "approvalIds of a limit error").toEqual([]);
    // The whole error, with hidden values, symbols and getters: a value copied into any property would show.
    expect(inspect(error, { depth: null, showHidden: true, getters: true })).not.toContain(
      String(MARKERS[field]),
    );
  });

  it("does not put the value of a fraction in the message either", () => {
    const fraction = 4.3217;
    const error = configErrorFor({ maxSteps: fraction });

    expect(error.message).not.toContain(String(fraction));
    expect(inspect(error, { depth: null, showHidden: true, getters: true })).not.toContain(
      String(fraction),
    );
  });

  it("is an AgentConfigError whose field is one of the limit items, not decisions", () => {
    const fields: AgentConfigField[] = LIMIT_FIELDS.map((field) =>
      configErrorFor(onlyOne(field, 0)),
    ).map((error) => error.field);

    expect(fields).toEqual([...LIMIT_FIELDS]);
  });
});

// ---------------------------------------------------------------------------------------------------
// Stop reasons (task 3.4)
// ---------------------------------------------------------------------------------------------------

/** The result of a run that the test expects to have ended, or a failure of the test when it is paused. */
function stoppedOf(result: AgentResult): AgentStopped {
  if (result.status !== "stopped") {
    throw new Error(`the run did not stop: ${result.status}`);
  }
  return result;
}

/** The same decision for every pending approval of a paused run, keyed by its approval ID. */
function decideAll(
  paused: AwaitingApproval,
  decision: ApprovalDecision,
): Record<string, ApprovalDecision> {
  return Object.fromEntries(paused.pending.map((pending) => [pending.approvalId, decision]));
}

/** A reply of the mock model that calls `listTasks`, with these token counts. */
function listTasksReply(id: string, usage?: MockUsage) {
  return toolCallsReply([toolCall(id, "listTasks")], usage);
}

/** An error the SDK does not retry, as a provider reports it. */
function notRetryable(fields: Partial<ConstructorParameters<typeof APICallError>[0]> = {}) {
  return new APICallError({
    message: "unauthorized",
    url: "https://provider.invalid/v1",
    requestBodyValues: {},
    statusCode: 401,
    isRetryable: false,
    ...fields,
  });
}

/** An error the SDK retries, with a zero wait so that no real time passes (ADR 2-6). */
function retryable(fields: Partial<ConstructorParameters<typeof APICallError>[0]> = {}) {
  return new APICallError({
    message: "busy",
    url: "https://provider.invalid/v1",
    requestBodyValues: {},
    statusCode: 503,
    responseHeaders: { "retry-after-ms": "0" },
    isRetryable: true,
    ...fields,
  });
}

describe("step-limit (5.2)", { timeout: 1000 }, () => {
  it("stops after maxSteps requests while the model still calls tools, and records the steps and tokens", async () => {
    const model = listTasksEveryStep({ input: 2, output: 3 });
    const agent = createGuardedAgent({ model, store: createTaskStore(), limits: { maxSteps: 3 } });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(model.doGenerateCalls).toHaveLength(3);
    expect(result).toEqual({
      status: "stopped",
      stopReason: "step-limit",
      steps: 3,
      usage: { inputTokens: 6, outputTokens: 9 },
    });
  });

  it("returns completed, not step-limit, when the model answers in text at the last step (priority rule)", async () => {
    const model = scriptedModel([
      listTasksReply("c1"),
      listTasksReply("c2"),
      textReply("all tidy", { input: 50, output: 50 }),
    ]);
    const agent = createGuardedAgent({
      model,
      store: createTaskStore(),
      limits: { maxSteps: 3, maxTotalTokens: 10 },
    });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(result.stopReason).toBe("completed");
    expect(result.steps).toBe(3);
    expect(result).toMatchObject({ text: "all tidy" });
  });
});

describe("token-budget (5.3, 5.8)", { timeout: 1000 }, () => {
  it("stops after the step at which the tokens reach the budget (8 a step, budget 20: 3 steps)", async () => {
    const model = listTasksEveryStep({ input: 3, output: 5 });
    const agent = createGuardedAgent({
      model,
      store: createTaskStore(),
      limits: { maxTotalTokens: 20 },
    });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(model.doGenerateCalls).toHaveLength(3);
    expect(result).toEqual({
      status: "stopped",
      stopReason: "token-budget",
      steps: 3,
      usage: { inputTokens: 9, outputTokens: 15 },
    });
  });

  it("stops when the tokens are exactly the budget (at or above, not only above)", async () => {
    const model = listTasksEveryStep({ input: 4, output: 4 });
    const agent = createGuardedAgent({
      model,
      store: createTaskStore(),
      limits: { maxTotalTokens: 16 },
    });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(model.doGenerateCalls).toHaveLength(2);
    expect(result.stopReason).toBe("token-budget");
  });

  it("returns token-budget when the step limit is reached at the same step (5.8)", async () => {
    const model = listTasksEveryStep({ input: 4, output: 4 });
    const agent = createGuardedAgent({
      model,
      store: createTaskStore(),
      limits: { maxSteps: 3, maxTotalTokens: 20 },
    });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(model.doGenerateCalls).toHaveLength(3);
    expect(result.stopReason).toBe("token-budget");
  });

  it("is never reached by a model that reports no tokens: the step limit stops it, with 0 tokens", async () => {
    const model = listTasksEveryStep(UNREPORTED_USAGE);
    const agent = createGuardedAgent({
      model,
      store: createTaskStore(),
      limits: { maxSteps: 3, maxTotalTokens: 1 },
    });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(model.doGenerateCalls).toHaveLength(3);
    expect(result).toEqual({
      status: "stopped",
      stopReason: "step-limit",
      steps: 3,
      usage: { inputTokens: 0, outputTokens: 0 },
    });
  });

  it("counts a step that reports only one of the two token counts (the other counts as 0)", async () => {
    const model = listTasksEveryStep({ output: 10 });
    const agent = createGuardedAgent({
      model,
      store: createTaskStore(),
      limits: { maxTotalTokens: 25 },
    });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(result).toEqual({
      status: "stopped",
      stopReason: "token-budget",
      steps: 3,
      usage: { inputTokens: 0, outputTokens: 30 },
    });
  });
});

describe("a write that waits for approval is not thrown away by a limit (assumption: approval and limits)", {
  timeout: 1000,
}, () => {
  const ADD = toolCall("w1", "addTask", { title: "Pay rent", priority: "high", dueDate: null });

  it("returns awaiting-approval when the step that asks is also the last allowed step", async () => {
    const model = scriptedModel([toolCallsReply([ADD])]);
    const agent = createGuardedAgent({ model, store: createTaskStore(), limits: { maxSteps: 1 } });

    const result = await agent.start(REQUEST);

    expect(result.status).toBe("awaiting-approval");
  });

  it("returns awaiting-approval when the step that asks also reaches the token budget", async () => {
    const model = scriptedModel([toolCallsReply([ADD], { input: 40, output: 40 })]);
    const agent = createGuardedAgent({
      model,
      store: createTaskStore(),
      limits: { maxTotalTokens: 10 },
    });

    const result = await agent.start(REQUEST);

    expect(result.status).toBe("awaiting-approval");
  });
});

describe("timeout (5.4, ADR-4, ADR-11)", { timeout: 1000 }, () => {
  it("cuts the hanging request, sends no more requests, runs no more tools, and returns timeout", async () => {
    const recording = recordingStore([{ title: "Water plants", priority: "low", dueDate: null }]);
    const model = hangingModel();
    const agent = createGuardedAgent({ model, store: recording.store, limits: { timeoutMs: 50 } });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(result).toEqual({
      status: "stopped",
      stopReason: "timeout",
      steps: 0,
      usage: { inputTokens: 0, outputTokens: 0 },
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(recording.calls).toEqual({ list: 0, add: 0, remove: 0 });
  });

  it("records only the step that ended before the time ran out", async () => {
    const recording = recordingStore();
    const model = hangingModel([listTasksReply("c1", { input: 5, output: 7 })]);
    const agent = createGuardedAgent({ model, store: recording.store, limits: { timeoutMs: 50 } });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(result).toEqual({
      status: "stopped",
      stopReason: "timeout",
      steps: 1,
      usage: { inputTokens: 5, outputTokens: 7 },
    });
    expect(model.doGenerateCalls).toHaveLength(2);
    // The tool of the step that ended ran once; nothing ran after the time ran out.
    expect(recording.calls.list).toBe(1);
  });

  it("uses a default time limit that is not cut short when timeoutMs is left out (6.1)", async () => {
    // The default (two minutes) is not waited for in real time: a model that answers after 100 ms must finish.
    // That the default is the constant is checked by the run that passes DEFAULT_AGENT_LIMITS below.
    // The model honors its signal as a provider does: a time limit shorter than 100 ms cuts it off. A model that
    // ignored the signal would let any limit pass, because the SDK waits for the request to return.
    const model = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => resolve(textReply("done")), 100);
          abortSignal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(abortSignal.reason);
            },
            { once: true },
          );
        }),
    });
    const agent = createGuardedAgent({ model, store: createTaskStore() });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(result.stopReason).toBe("completed");
  });
});

describe("the time limit is the one the caller gives (6.1, 6.2, ADR-11)", { timeout: 1000 }, () => {
  /**
   * The values that the SDK turns into a timer signal during one run. The timer itself is replaced by a signal
   * that never fires, so no real time is waited for or compared: only the number that reaches the SDK is read.
   */
  async function timerValuesOf(limits: AgentLimits | undefined): Promise<number[]> {
    const spy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation(() => new AbortController().signal);
    try {
      const model = scriptedModel([textReply("done")]);
      const agent = createGuardedAgent({ model, store: createTaskStore(), limits });
      const result = stoppedOf(await agent.start(REQUEST));
      expect(result.stopReason, "the run itself completes").toBe("completed");
      return spy.mock.calls.map(([milliseconds]) => milliseconds);
    } finally {
      spy.mockRestore();
    }
  }

  it.each([
    { name: "a small value", timeoutMs: 1 },
    { name: "an ordinary value", timeoutMs: 777 },
    { name: "the ceiling", timeoutMs: AGENT_LIMIT_CEILINGS.timeoutMs },
  ])(
    "gives the SDK $name of timeoutMs as the time limit, unchanged (6.2)",
    async ({ timeoutMs }) => {
      const values = await timerValuesOf({ timeoutMs });

      expect(values.length, "the SDK was given a time limit").toBeGreaterThan(0);
      expect(new Set(values)).toEqual(new Set([timeoutMs]));
    },
  );

  it("gives the SDK the default time limit, unchanged, when timeoutMs is left out (6.1)", async () => {
    const values = await timerValuesOf(undefined);

    expect(values.length, "the SDK was given a time limit").toBeGreaterThan(0);
    expect(new Set(values)).toEqual(new Set([DEFAULT_AGENT_LIMITS.timeoutMs]));
  });
});

describe("aborted (5.5, 5.6, 5.8)", { timeout: 1000 }, () => {
  it("stops a run whose signal fires during a request, and sends no more requests", async () => {
    const controller = new AbortController();
    const recording = recordingStore();
    const model = hangingModel([listTasksReply("c1", { input: 2, output: 2 })], () => {
      controller.abort();
    });
    const agent = createGuardedAgent({ model, store: recording.store });

    const result = stoppedOf(await agent.start(REQUEST, { abortSignal: controller.signal }));

    expect(result).toEqual({
      status: "stopped",
      stopReason: "aborted",
      steps: 1,
      usage: { inputTokens: 2, outputTokens: 2 },
    });
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(recording.calls.list).toBe(1);
  });

  it("does not call the model when the signal has already fired at the start (5.6)", async () => {
    const controller = new AbortController();
    controller.abort();
    const recording = recordingStore();
    const model = listTasksEveryStep();
    const agent = createGuardedAgent({ model, store: recording.store });

    const result = stoppedOf(await agent.start(REQUEST, { abortSignal: controller.signal }));

    expect(model.doGenerateCalls).toHaveLength(0);
    expect(recording.calls).toEqual({ list: 0, add: 0, remove: 0 });
    expect(result).toEqual({
      status: "stopped",
      stopReason: "aborted",
      steps: 0,
      usage: { inputTokens: 0, outputTokens: 0 },
    });
  });

  it("does not call the model when resume gets a signal that has already fired (5.6)", async () => {
    const recording = recordingStore();
    const model = scriptedModel([
      toolCallsReply([
        toolCall("w1", "addTask", { title: "Pay rent", priority: "high", dueDate: null }),
      ]),
      textReply("never asked"),
    ]);
    const agent = createGuardedAgent({ model, store: recording.store });
    const paused = await agent.start(REQUEST);
    if (paused.status !== "awaiting-approval") {
      throw new Error("the first run did not pause");
    }
    const controller = new AbortController();
    controller.abort();

    const result = stoppedOf(
      await agent.resume(paused, decideAll(paused, "approve"), { abortSignal: controller.signal }),
    );

    expect(model.doGenerateCalls).toHaveLength(1);
    expect(recording.calls.add).toBe(0);
    expect(result.stopReason).toBe("aborted");
    expect(result.steps).toBe(0);
  });

  it("returns aborted, not timeout, when the time runs out and the caller aborts too (5.8)", async () => {
    const controller = new AbortController();
    // When the request is cut by the time limit, the caller's signal fires as well: both reasons hold.
    const model = hangingModel([], (signal) => {
      signal?.addEventListener("abort", () => controller.abort(), { once: true });
    });
    const agent = createGuardedAgent({
      model,
      store: createTaskStore(),
      limits: { timeoutMs: 50 },
    });

    const result = stoppedOf(await agent.start(REQUEST, { abortSignal: controller.signal }));

    expect(controller.signal.aborted).toBe(true);
    expect(result.stopReason).toBe("aborted");
  });
});

describe("error (5.7, ADR-5)", { timeout: 1000 }, () => {
  it("returns not-retryable with 1 attempt and the status for an error the SDK does not retry", async () => {
    const model = failingModel(notRetryable());
    const agent = createGuardedAgent({ model, store: createTaskStore() });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(model.doGenerateCalls).toHaveLength(1);
    expect(result).toEqual({
      status: "stopped",
      stopReason: "error",
      steps: 0,
      usage: { inputTokens: 0, outputTokens: 0 },
      failure: { reason: "not-retryable", attempts: 1, statusCode: 401 },
    });
  });

  it("returns retries-exhausted with every attempt counted when the retries run out", async () => {
    // The SDK wraps this failure in a RetryError, a path of its own: the result is checked whole, with the same
    // markers as the leak checks below, so that no part of the wrapped errors reaches it.
    const model = failingModel(
      retryable({
        message: `${SDK_MESSAGE_MARKER} ${REQUEST_MARKER}`,
        requestBodyValues: { prompt: `${BODY_MARKER} ${REQUEST_MARKER}` },
        responseBody: RAW_REPLY_MARKER,
      }),
    );
    const agent = createGuardedAgent({ model, store: createTaskStore() });

    const result = stoppedOf(await agent.start(`${REQUEST} ${REQUEST_MARKER}`));

    expect(model.doGenerateCalls).toHaveLength(DEFAULT_MAX_RETRIES + 1);
    expect(result).toEqual({
      status: "stopped",
      stopReason: "error",
      steps: 0,
      usage: { inputTokens: 0, outputTokens: 0 },
      failure: {
        reason: "retries-exhausted",
        attempts: DEFAULT_MAX_RETRIES + 1,
        statusCode: 503,
      },
    });
    expect(classInstancesIn(result)).toEqual([]);
    for (const marker of [REQUEST_MARKER, RAW_REPLY_MARKER, SDK_MESSAGE_MARKER, BODY_MARKER]) {
      expect(wholeText(result), marker).not.toContain(marker);
    }
  });

  it("has no status code when no response came back (the server could not be reached)", async () => {
    const model = failingModel(notRetryable({ statusCode: undefined }));
    const agent = createGuardedAgent({ model, store: createTaskStore() });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(result).toMatchObject({
      stopReason: "error",
      failure: { reason: "not-retryable", attempts: 1, statusCode: undefined },
    });
  });

  it("records the steps that ended before the failure", async () => {
    const model = failingModel(notRetryable(), [listTasksReply("c1", { input: 6, output: 1 })]);
    const agent = createGuardedAgent({ model, store: createTaskStore() });

    const result = stoppedOf(await agent.start(REQUEST));

    expect(result).toMatchObject({
      stopReason: "error",
      steps: 1,
      usage: { inputTokens: 6, outputTokens: 1 },
    });
  });

  it.each([
    {
      name: "a DOMException named AbortError",
      thrown: () => new DOMException("the request was cut", "AbortError"),
    },
    {
      name: "a plain Error named TimeoutError",
      thrown: () => Object.assign(new Error("the request took long"), { name: "TimeoutError" }),
    },
  ])(
    "is not a timeout when the model throws $name and neither the time limit nor the caller's signal has fired (5.4)",
    async ({ thrown }) => {
      const controller = new AbortController();
      const model = failingModel(thrown());
      const agent = createGuardedAgent({ model, store: createTaskStore() });

      const result = stoppedOf(await agent.start(REQUEST, { abortSignal: controller.signal }));

      expect(controller.signal.aborted, "the caller did not abort").toBe(false);
      expect(result.stopReason, "the stop reason").toBe("error");
      expect(result).toMatchObject({
        stopReason: "error",
        steps: 0,
        failure: { reason: "not-retryable", attempts: 1, statusCode: undefined },
      });
    },
  );

  it("classifies a failure of a resumed run the same way", async () => {
    const model = failingModel(notRetryable({ statusCode: 404 }), [
      toolCallsReply([
        toolCall("w1", "addTask", { title: "Pay rent", priority: "high", dueDate: null }),
      ]),
    ]);
    const agent = createGuardedAgent({ model, store: createTaskStore() });
    const paused = await agent.start(REQUEST);
    if (paused.status !== "awaiting-approval") {
      throw new Error("the first run did not pause");
    }

    const result = stoppedOf(await agent.resume(paused, decideAll(paused, "deny")));

    expect(result).toMatchObject({
      stopReason: "error",
      failure: { reason: "not-retryable", attempts: 1, statusCode: 404 },
    });
  });
});

describe("limits given and left out, by behavior (6.1, 6.2)", { timeout: 1000 }, () => {
  // Every step uses a third of the default budget (rounded up), so the default budget ends the run at step 3,
  // well before the default step limit. A given budget ends it at ceil(budget / perStep).
  const perStep = Math.ceil(DEFAULT_AGENT_LIMITS.maxTotalTokens / 3);

  async function tokenRun(limits: AgentLimits | undefined) {
    const model = listTasksEveryStep({ input: perStep, output: 0 });
    const agent = createGuardedAgent({ model, store: createTaskStore(), limits });
    const result = stoppedOf(await agent.start(REQUEST));
    return { reason: result.stopReason, steps: result.steps };
  }

  it("keeps the arithmetic of this table inside the default step limit", () => {
    expect(3).toBeLessThan(DEFAULT_AGENT_LIMITS.maxSteps);
    expect(Math.ceil((DEFAULT_AGENT_LIMITS.maxTotalTokens * 2) / perStep)).toBeLessThan(
      DEFAULT_AGENT_LIMITS.maxSteps,
    );
    expect(DEFAULT_AGENT_LIMITS.maxTotalTokens * 2).toBeLessThanOrEqual(
      AGENT_LIMIT_CEILINGS.maxTotalTokens,
    );
  });

  it("uses the default token budget when maxTotalTokens is left out", async () => {
    expect(await tokenRun(undefined)).toEqual({ reason: "token-budget", steps: 3 });
    expect(await tokenRun({ maxSteps: DEFAULT_AGENT_LIMITS.maxSteps })).toEqual({
      reason: "token-budget",
      steps: 3,
    });
  });

  it("uses a given token budget below and above the default", async () => {
    expect(await tokenRun({ maxTotalTokens: perStep })).toEqual({
      reason: "token-budget",
      steps: 1,
    });
    const twice = DEFAULT_AGENT_LIMITS.maxTotalTokens * 2;
    expect(await tokenRun({ maxTotalTokens: twice })).toEqual({
      reason: "token-budget",
      steps: Math.ceil(twice / perStep),
    });
  });

  it("uses the default limits object as the defaults themselves", async () => {
    expect(await tokenRun(DEFAULT_AGENT_LIMITS)).toEqual(await tokenRun(undefined));
  });
});

// ---------------------------------------------------------------------------------------------------
// What a stopped result holds
// ---------------------------------------------------------------------------------------------------

const REQUEST_MARKER = "REQUEST-MARKER-7c41";
const ARGUMENT_MARKER = "ARGUMENT-MARKER-2b9e";
const RAW_REPLY_MARKER = "RAW-REPLY-MARKER-5d03";
const SDK_MESSAGE_MARKER = "SDK-MESSAGE-MARKER-91fa";
const BODY_MARKER = "REQUEST-BODY-MARKER-e66a";

/** Every value inside `value` that is an object made by a class: an Error, or an SDK object, would show here. */
function classInstancesIn(value: unknown, path = "result"): string[] {
  if (value === null || typeof value !== "object") {
    return [];
  }
  const prototype = Object.getPrototypeOf(value);
  const own =
    prototype === Object.prototype || prototype === Array.prototype || prototype === null
      ? []
      : [`${path} (${value.constructor?.name ?? "unknown"})`];
  return [
    ...own,
    ...Reflect.ownKeys(value).flatMap((key) =>
      classInstancesIn(Reflect.get(value, key), `${path}.${String(key)}`),
    ),
  ];
}

/** The whole result as text: its JSON and an inspection with hidden properties, symbols and getters. */
function wholeText(result: AgentResult): string {
  return `${JSON.stringify(result)}\n${inspect(result, { depth: null, showHidden: true, getters: true })}`;
}

/**
 * One run for each stop reason. The request carries a marker, a tool call carries a marker in its arguments
 * (which the input schema refuses, so the SDK sends an error result back), and the failing call carries markers
 * in the SDK message, the request body and the raw response body.
 */
function scenarios(): ReadonlyArray<{
  readonly reason: StopReason;
  readonly run: () => Promise<AgentResult>;
}> {
  const badArguments = toolCallsReply([toolCall("bad-1", "listTasks", { note: ARGUMENT_MARKER })]);
  const request = `Please tidy my tasks. ${REQUEST_MARKER}`;
  const run = (
    model: MockLanguageModelV4,
    limits?: AgentLimits,
    abortSignal?: AbortSignal,
  ): Promise<AgentResult> =>
    createGuardedAgent({ model, store: createTaskStore(), limits }).start(request, {
      abortSignal,
    });
  return [
    {
      reason: "completed",
      run: () => run(scriptedModel([badArguments, textReply("all tidy")])),
    },
    {
      reason: "step-limit",
      run: () =>
        run(
          repeatingModel(() => badArguments),
          { maxSteps: 2 },
        ),
    },
    {
      reason: "token-budget",
      // One input and one output token a step: a budget of 3 ends the run after step 2.
      run: () =>
        run(
          repeatingModel(() => badArguments),
          { maxTotalTokens: 3 },
        ),
    },
    {
      reason: "timeout",
      run: () => run(hangingModel([badArguments]), { timeoutMs: 50 }),
    },
    {
      reason: "aborted",
      run: () => {
        const controller = new AbortController();
        return run(
          hangingModel([badArguments], () => controller.abort()),
          undefined,
          controller.signal,
        );
      },
    },
    {
      reason: "error",
      run: () =>
        run(
          failingModel(
            notRetryable({
              message: `${SDK_MESSAGE_MARKER} ${REQUEST_MARKER}`,
              requestBodyValues: { prompt: `${BODY_MARKER} ${REQUEST_MARKER} ${ARGUMENT_MARKER}` },
              responseBody: `${RAW_REPLY_MARKER} ${ARGUMENT_MARKER}`,
            }),
            [badArguments],
          ),
        ),
    },
  ];
}

describe("every stop reason, with what its result holds (5.9, 5.10, 5.11, 10.4)", {
  timeout: 1000,
}, () => {
  it("has one scenario for each of the six reasons", () => {
    expect(scenarios().map((scenario) => scenario.reason)).toEqual([...STOP_REASONS]);
  });

  it.each(scenarios())("ends with $reason", async ({ reason, run }) => {
    const result = stoppedOf(await run());

    expect(result.stopReason).toBe(reason);
    expect(STOP_REASONS).toContain(result.stopReason);
    expect(Number.isInteger(result.steps) && result.steps >= 0, "steps").toBe(true);
    expect(Object.keys(result.usage).sort()).toEqual(["inputTokens", "outputTokens"]);
    expect(Number.isInteger(result.usage.inputTokens), "inputTokens").toBe(true);
    expect(Number.isInteger(result.usage.outputTokens), "outputTokens").toBe(true);
  });

  it.each(scenarios())(
    "holds no SDK object or error, and only its own keys, when it ends with $reason (5.10)",
    async ({ reason, run }) => {
      const result = stoppedOf(await run());
      const extra =
        reason === "completed" ? ["text"] : reason === "error" ? ["failure"] : ([] as string[]);

      expect(Object.keys(result).sort()).toEqual(
        ["status", "steps", "stopReason", "usage", ...extra].sort(),
      );
      expect(classInstancesIn(result)).toEqual([]);
      if (result.stopReason === "error") {
        expect(Object.keys(result.failure).sort()).toEqual(["attempts", "reason", "statusCode"]);
      }
    },
  );

  it.each(scenarios())(
    "puts no request, argument, raw reply, SDK message or request body into the result of $reason (5.11, 10.8)",
    async ({ run }) => {
      const result = stoppedOf(await run());
      const text = wholeText(result);

      for (const marker of [
        REQUEST_MARKER,
        ARGUMENT_MARKER,
        RAW_REPLY_MARKER,
        SDK_MESSAGE_MARKER,
        BODY_MARKER,
      ]) {
        expect(text, marker).not.toContain(marker);
      }
    },
  );

  it("puts no part of the lab's system text into the result of an error", async () => {
    const model = failingModel(notRetryable(), [
      toolCallsReply([toolCall("bad-1", "listTasks", { note: ARGUMENT_MARKER })]),
    ]);
    const result = await createGuardedAgent({ model, store: createTaskStore() }).start(REQUEST);
    const system = model.doGenerateCalls[0]?.prompt.find((message) => message.role === "system");
    if (system === undefined || typeof system.content !== "string") {
      throw new Error("the first request had no system message");
    }

    expect(stoppedOf(result).stopReason).toBe("error");
    expect(wholeText(result)).not.toContain(system.content);
  });
});
