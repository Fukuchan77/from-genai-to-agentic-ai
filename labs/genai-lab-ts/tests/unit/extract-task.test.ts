import { inspect } from "node:util";
import { APICallError, NoObjectGeneratedError, TypeValidationError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CallConfigError, CallFailedError } from "@/lib/ai/basics";
import {
  type ExtractConfig,
  ExtractConfigError,
  type ExtractConfigField,
  ExtractFailedError,
  type ExtractFailureReason,
  type ExtractViolation,
  extractTask,
} from "@/lib/ai/extract-task";

/**
 * Acceptance tests of `extractTask`. Only `MockLanguageModelV4` is used: no real model, no
 * Ollama, no network. Requests are counted and read with `doGenerateCalls` / `doStreamCalls`. Every
 * `describe` has a 1000 ms timeout per test (non-functional requirement, ADR 4-10).
 */

type GenerateResult = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;

const PER_TEST_TIMEOUT = { timeout: 1000 } as const;
const REFERENCE_DATE = "2026-12-04";
const OTHER_REFERENCE_DATE = "2027-03-09";
const TEXT_MARKER = "TEXT-BODY-MARKER-77d1";
/** Surrounding whitespace must reach the model as it is. */
const FREE_TEXT = `  Send the quarterly report to Ayumi by next Friday. ${TEXT_MARKER}  `;
const CONFIG: ExtractConfig = { text: FREE_TEXT, referenceDate: REFERENCE_DATE };

/** Token counts of one generation. `undefined` models a provider that does not report the count. */
interface Tokens {
  readonly input: number | undefined;
  readonly output: number | undefined;
}

/**
 * A successful generation whose text is `reply`. The counts are an object, not default parameters: a
 * default would replace an explicit `undefined` with a number and hide the case this helper exists to
 * build.
 */
function success(reply: string, tokens: Tokens = { input: 3, output: 5 }): GenerateResult {
  const { input, output } = tokens;
  return {
    content: [{ type: "text", text: reply }],
    finishReason: { unified: "stop", raw: "stop" },
    usage: {
      inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: output, text: output, reasoning: undefined },
    },
    warnings: [],
  };
}

/** The JSON text of a valid task reply. `overrides` replaces single fields. */
function taskReply(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    title: "Send the quarterly report",
    priority: "high",
    dueDate: "2026-12-04",
    ...overrides,
  });
}

function replying(result: GenerateResult = success(taskReply())): MockLanguageModelV4 {
  return new MockLanguageModelV4({ doGenerate: result });
}

/** An error the SDK retries, with a zero wait so that no real time passes (ADR 4-10). */
function retryable(): APICallError {
  return new APICallError({
    message: "busy",
    url: "https://provider.invalid/v1",
    requestBodyValues: { prompt: TEXT_MARKER },
    statusCode: 503,
    responseHeaders: { "retry-after-ms": "0" },
    isRetryable: true,
  });
}

/** An error the SDK does not retry (an authentication failure, for example). */
function fatal(): APICallError {
  return new APICallError({
    message: "denied",
    url: "https://provider.invalid/v1",
    requestBodyValues: { prompt: TEXT_MARKER },
    statusCode: 401,
    responseHeaders: { "retry-after-ms": "0" },
    isRetryable: false,
  });
}

/** A model whose every call fails with a retryable error, so the number of requests shows `maxRetries`. */
function alwaysBusy(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: async () => {
      throw retryable();
    },
  });
}

/** Runs `extractTask` and returns what it rejected with. Fails the test when it resolved. */
async function rejection(model: MockLanguageModelV4, config: ExtractConfig): Promise<unknown> {
  const outcome = await extractTask(model, config).then(
    (result) => ({ resolved: result }),
    (error: unknown) => ({ rejected: error }),
  );
  if ("resolved" in outcome) {
    throw new Error(`extractTask resolved with ${JSON.stringify(outcome.resolved)}`);
  }
  return outcome.rejected;
}

/** The text of the system message of the first request the model received. */
function systemTextOf(model: MockLanguageModelV4): string {
  const system = model.doGenerateCalls[0]?.prompt[0];
  if (system?.role !== "system") {
    throw new Error(`the first message is not a system message: ${JSON.stringify(system)}`);
  }
  return system.content;
}

/** The parts of the JSON schema that 1.4 checks. A shape mismatch fails the parse with its path. */
const SCHEMA_VIEW = z.object({
  properties: z.record(z.string(), z.unknown()),
  required: z.array(z.string()),
  additionalProperties: z.literal(false),
});
const ENUM_VIEW = z.object({ enum: z.array(z.string()) });

afterEach(() => {
  // `vi.setSystemTime` mocks Date even without fake timers; restore it for the next test.
  vi.useRealTimers();
});

describe("a successful extraction (2.1, 2.2, 2.3)", PER_TEST_TIMEOUT, () => {
  it("returns title, priority and dueDate as the model gave them, spaces included (2.1)", async () => {
    const model = replying(
      success(taskReply({ title: "  Send the report  ", priority: "low", dueDate: "2028-02-29" })),
    );

    const result = await extractTask(model, CONFIG);

    expect(result.task).toStrictEqual({
      title: "  Send the report  ",
      priority: "low",
      dueDate: "2028-02-29",
    });
  });

  it("returns dueDate null as null (2.1)", async () => {
    const model = replying(success(taskReply({ dueDate: null })));

    const result = await extractTask(model, CONFIG);

    expect(result.task.dueDate).toBeNull();
    expect(result.task).toStrictEqual({
      title: "Send the quarterly report",
      priority: "high",
      dueDate: null,
    });
  });

  it("returns the reported token counts as they are (2.2)", async () => {
    const model = replying(success(taskReply(), { input: 17, output: 29 }));

    const result = await extractTask(model, CONFIG);

    expect(result.usage).toStrictEqual({ inputTokens: 17, outputTokens: 29 });
  });

  it("returns undefined, not 0, for a count the model did not report (2.2)", async () => {
    const neither = await extractTask(
      replying(success(taskReply(), { input: undefined, output: undefined })),
      CONFIG,
    );
    const onlyOutput = await extractTask(
      replying(success(taskReply(), { input: undefined, output: 4 })),
      CONFIG,
    );

    expect(neither.usage.inputTokens).toBeUndefined();
    expect(neither.usage.outputTokens).toBeUndefined();
    expect(onlyOutput.usage.inputTokens).toBeUndefined();
    expect(onlyOutput.usage.outputTokens).toBe(4);
  });

  it("returns a fresh plain result with exactly task and usage (2.3)", async () => {
    const result = await extractTask(replying(), CONFIG);

    expect(Object.keys(result).sort()).toEqual(["task", "usage"]);
    expect(Object.keys(result.task).sort()).toEqual(["dueDate", "priority", "title"]);
    expect(Object.keys(result.usage).sort()).toEqual(["inputTokens", "outputTokens"]);
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(result.task)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(result.usage)).toBe(Object.prototype);
  });
});

describe("the request the model receives (1.2, 1.4, 1.5, 1.6, 1.7)", PER_TEST_TIMEOUT, () => {
  it("sends one generate request, no stream request, and no tools (1.4)", async () => {
    const model = replying();

    await extractTask(model, CONFIG);

    expect(model.doGenerateCalls).toHaveLength(1);
    expect(model.doStreamCalls).toHaveLength(0);
    // toolChoice is not checked: the SDK fills in { type: "auto" } by itself.
    expect(model.doGenerateCalls[0]?.tools).toBeUndefined();
  });

  it("asks for JSON that follows the task schema (1.4)", async () => {
    const model = replying();

    await extractTask(model, CONFIG);

    const format = model.doGenerateCalls[0]?.responseFormat;
    expect(format?.type).toBe("json");
    const schema = SCHEMA_VIEW.parse(format?.type === "json" ? format.schema : undefined);
    expect(Object.keys(schema.properties).sort()).toEqual(["dueDate", "priority", "title"]);
    expect([...schema.required].sort()).toEqual(["dueDate", "priority", "title"]);
    expect(ENUM_VIEW.parse(schema.properties.priority).enum).toEqual(["low", "medium", "high"]);
  });

  it("sends a system message, then the free text unchanged as the only user message (1.5)", async () => {
    const model = replying();

    await extractTask(model, CONFIG);

    const prompt = model.doGenerateCalls[0]?.prompt ?? [];
    expect(prompt.map((message) => message.role)).toEqual(["system", "user"]);
    expect(prompt[1]).toEqual({ role: "user", content: [{ type: "text", text: FREE_TEXT }] });
  });

  it("puts the reference date and the three field names in the system message, not the free text (1.5, 1.6)", async () => {
    const model = replying();

    await extractTask(model, CONFIG);

    const system = systemTextOf(model);
    expect(system).toContain(REFERENCE_DATE);
    for (const field of ["title", "priority", "dueDate"]) {
      expect(system, `system text must name ${field}`).toContain(field);
    }
    expect(system).not.toContain(TEXT_MARKER);
  });

  it("sends the same request whatever the clock says (1.7)", async () => {
    vi.setSystemTime(new Date("2020-01-01T00:00:00Z"));
    const early = replying();
    await extractTask(early, CONFIG);

    vi.setSystemTime(new Date("2031-07-15T12:00:00Z"));
    const late = replying();
    await extractTask(late, CONFIG);

    expect(late.doGenerateCalls).toHaveLength(1);
    expect(late.doGenerateCalls[0]).toEqual(early.doGenerateCalls[0]);
  });

  it("changes only the date in the system text when only the reference date changes (1.7)", async () => {
    const first = replying();
    const second = replying();

    await extractTask(first, { ...CONFIG, referenceDate: REFERENCE_DATE });
    await extractTask(second, { ...CONFIG, referenceDate: OTHER_REFERENCE_DATE });

    const before = systemTextOf(first);
    const after = systemTextOf(second);
    expect(after).not.toBe(before);
    expect(after).toContain(OTHER_REFERENCE_DATE);
    expect(after).not.toContain(REFERENCE_DATE);
    expect(before.replaceAll(REFERENCE_DATE, OTHER_REFERENCE_DATE)).toBe(after);
    // Everything but the system message is the same request.
    expect(second.doGenerateCalls[0]?.prompt.slice(1)).toEqual(
      first.doGenerateCalls[0]?.prompt.slice(1),
    );
    expect(second.doGenerateCalls[0]?.responseFormat).toEqual(
      first.doGenerateCalls[0]?.responseFormat,
    );
  });

  it("does not forward keys that are not settings, even when the type is widened (1.2)", async () => {
    const plain = replying();
    const widened = replying();
    const extras: ExtractConfig & Record<string, unknown> = {
      ...CONFIG,
      temperature: 0.9,
      maxOutputTokens: 7,
      topP: 0.5,
      instructions: "SNEAKED-INSTRUCTIONS",
      system: "SNEAKED-SYSTEM",
    };

    await extractTask(plain, CONFIG);
    await extractTask(widened, extras);

    expect(widened.doGenerateCalls[0]?.temperature).toBeUndefined();
    expect(widened.doGenerateCalls[0]?.maxOutputTokens).toBeUndefined();
    expect(widened.doGenerateCalls[0]?.topP).toBeUndefined();
    expect(JSON.stringify(widened.doGenerateCalls[0]?.prompt)).not.toContain("SNEAKED");
    expect(widened.doGenerateCalls[0]).toEqual(plain.doGenerateCalls[0]);
  });
});

describe(
  "rejecting invalid settings before the model is called (4.1 to 4.4, 7.5)",
  PER_TEST_TIMEOUT,
  () => {
    interface Case<T> {
      readonly label: string;
      readonly value: T;
    }

    const BLANK_TEXTS: readonly Case<string>[] = [
      { label: "an empty string", value: "" },
      { label: "one space", value: " " },
      { label: "several spaces", value: "     " },
      { label: "spaces, a newline and a tab", value: " \n\t" },
      { label: "a full-width space", value: "\u3000" },
      { label: "a no-break space", value: "\u00a0" },
      { label: "mixed whitespace", value: " \r\n\t\u3000 " },
    ];
    const BAD_DATES: readonly Case<string>[] = [
      { label: "a month and day without zero padding", value: "2026-2-3" },
      { label: "a day that does not exist in the month", value: "2026-02-30" },
      { label: "a 31st in a 30-day month", value: "2026-04-31" },
      { label: "Feb 29 of a common year", value: "2027-02-29" },
      { label: "Feb 29 of a century that is not a leap year", value: "2100-02-29" },
      { label: "month 13", value: "2026-13-01" },
      { label: "a leading space", value: " 2026-12-04" },
      { label: "a trailing newline", value: "2026-12-04\n" },
      { label: "no separators", value: "20261204" },
      { label: "a date with a time", value: "2026-12-04T00:00:00Z" },
      { label: "an empty string", value: "" },
    ];
    const BAD_RETRIES: readonly Case<number>[] = [
      { label: "-1", value: -1 },
      { label: "1.5", value: 1.5 },
      { label: "NaN", value: Number.NaN },
      { label: "Infinity", value: Number.POSITIVE_INFINITY },
      { label: "-Infinity", value: Number.NEGATIVE_INFINITY },
    ];

    /**
     * Asserts the rejection is an ExtractConfigError for `field`, that it is not a stage 2 error, and that the
     * model was never asked. Returns the error so that a test can read its message.
     */
    async function expectConfigRejected(
      config: ExtractConfig,
      field: ExtractConfigField,
    ): Promise<ExtractConfigError> {
      const model = replying();

      const error = await rejection(model, config);

      expect(error).toBeInstanceOf(ExtractConfigError);
      expect(error).not.toBeInstanceOf(CallConfigError);
      expect(error).toMatchObject({ name: "ExtractConfigError", field });
      expect(model.doGenerateCalls).toHaveLength(0);
      expect(model.doStreamCalls).toHaveLength(0);
      if (!(error instanceof ExtractConfigError)) throw new Error("not an ExtractConfigError");
      return error;
    }

    it.each(BLANK_TEXTS)("rejects text that is $label (4.1)", async ({ value }) => {
      await expectConfigRejected({ ...CONFIG, text: value }, "text");
    });

    it("accepts text of one character, and text with whitespace around its characters (4.1)", async () => {
      const short = replying();
      const padded = replying();

      await extractTask(short, { ...CONFIG, text: "x" });
      await extractTask(padded, { ...CONFIG, text: " \n x \t" });

      expect(short.doGenerateCalls).toHaveLength(1);
      expect(padded.doGenerateCalls).toHaveLength(1);
    });

    it.each(BAD_DATES)("rejects referenceDate with $label (4.2)", async ({ value }) => {
      await expectConfigRejected({ ...CONFIG, referenceDate: value }, "referenceDate");
    });

    it.each(["2028-02-29", "2000-02-29", "2026-12-31"])(
      "accepts the real date %s as referenceDate and writes it in the system message (4.2)",
      async (date) => {
        const model = replying();

        await extractTask(model, { ...CONFIG, referenceDate: date });

        expect(model.doGenerateCalls).toHaveLength(1);
        expect(systemTextOf(model)).toContain(date);
      },
    );

    it.each(BAD_RETRIES)("rejects maxRetries $label (4.3)", async ({ value }) => {
      await expectConfigRejected({ ...CONFIG, maxRetries: value }, "maxRetries");
    });

    it.each([
      { maxRetries: 0, requests: 1 },
      { maxRetries: 1, requests: 2 },
    ])(
      "accepts maxRetries $maxRetries and hands it to the SDK: $requests request(s) when every call fails (4.3)",
      async ({ maxRetries, requests }) => {
        const model = alwaysBusy();

        await rejection(model, { ...CONFIG, maxRetries });

        expect(model.doGenerateCalls).toHaveLength(requests);
      },
    );

    it("names the first invalid setting in the order text, referenceDate, maxRetries (4.1 to 4.3)", async () => {
      const invalid = { text: " ", referenceDate: "2026-02-30", maxRetries: -1 };

      await expectConfigRejected(invalid, "text");
      await expectConfigRejected({ ...invalid, text: "ok" }, "referenceDate");
      await expectConfigRejected(
        { ...invalid, text: "ok", referenceDate: "2026-12-04" },
        "maxRetries",
      );
      await expectConfigRejected({ ...invalid, referenceDate: "2026-12-04" }, "text");
      await expectConfigRejected({ ...invalid, text: "ok", maxRetries: 2 }, "referenceDate");
    });

    it("writes the message as `<field> must be <requirement>` and leaves the value and the text out (4.4)", async () => {
      const byField: Record<ExtractConfigField, string[]> = {
        text: [],
        referenceDate: [],
        maxRetries: [],
      };
      for (const { value } of BLANK_TEXTS) {
        const error = await expectConfigRejected({ ...CONFIG, text: value }, "text");
        byField.text.push(error.message);
      }
      for (const { value } of BAD_DATES) {
        const error = await expectConfigRejected(
          { ...CONFIG, referenceDate: value },
          "referenceDate",
        );
        byField.referenceDate.push(error.message);
      }
      for (const { value } of BAD_RETRIES) {
        const error = await expectConfigRejected({ ...CONFIG, maxRetries: value }, "maxRetries");
        byField.maxRetries.push(error.message);
      }

      for (const [field, messages] of Object.entries(byField)) {
        // The message depends on the field only: a different bad value gives the same message.
        expect(new Set(messages).size, `messages of ${field}: ${JSON.stringify(messages)}`).toBe(1);
        for (const message of messages) {
          expect(message).toMatch(new RegExp(`^${field} must be [A-Za-z0-9][^\\r\\n\\t]*$`));
          expect(message).not.toContain(TEXT_MARKER);
        }
      }
      // The values themselves are not in the messages either (the check above would miss a value that is
      // added to every message alike, such as the text that the call was made with).
      const everyMessage = Object.values(byField).flat().join("\n");
      for (const { value } of [...BAD_DATES, ...BAD_RETRIES]) {
        if (String(value).trim() !== "") expect(everyMessage).not.toContain(String(value));
      }
      for (const { value } of BLANK_TEXTS) {
        expect(everyMessage).not.toContain(JSON.stringify(value));
      }
    });

    it("keeps the text out of the error's properties, not only the message, and has no cause (4.4)", async () => {
      // In the referenceDate and maxRetries rows the text carries the marker, so a setting that is copied onto
      // the error (as `cause`, another property, a nested error or a Map) shows up in the inspected error even
      // when the message is clean. The text row has a blank text, so only its `cause` check can catch a copy.
      const rejections: Array<{ config: ExtractConfig; field: ExtractConfigField }> = [
        { config: { ...CONFIG, text: " \n\t" }, field: "text" },
        { config: { ...CONFIG, referenceDate: "2026-02-30" }, field: "referenceDate" },
        { config: { ...CONFIG, maxRetries: -1 }, field: "maxRetries" },
      ];
      for (const { config, field } of rejections) {
        const error = await expectConfigRejected(config, field);

        expect(error.cause, `cause of the ${field} error`).toBeUndefined();
        // `inspect` with hidden, symbol and getter values reaches what JSON.stringify skips.
        const everything = inspect(error, { depth: null, showHidden: true, getters: true });
        expect(everything, `the inspected ${field} error`).not.toContain(TEXT_MARKER);
      }
    });
  },
);

describe(
  "rejecting a reply that is not a task (2.4 to 2.8, 3.1 to 3.4, 3.6, 7.3, 7.4)",
  PER_TEST_TIMEOUT,
  () => {
    const EXTRA_FIELD_MARKER = "EXTRA-FIELD-MARKER-5c2e";
    const VALUE_MARKER = "VALUE-MARKER-91ab";

    /** A successful generation whose text is `reply` and whose finish reason is `reason`. */
    function finishing(
      reply: string,
      reason: "stop" | "length" | "content-filter",
    ): GenerateResult {
      return { ...success(reply), finishReason: { unified: reason, raw: reason } };
    }

    /**
     * Asserts the rejection is an ExtractFailedError with `reason` and exactly `violations`, after exactly
     * `requests` generate requests. Returns the error so that a test can read it further.
     */
    async function expectFailed(
      model: MockLanguageModelV4,
      reason: ExtractFailureReason,
      violations: readonly ExtractViolation[],
      requests = 1,
    ): Promise<ExtractFailedError> {
      const error = await rejection(model, CONFIG);

      expect(error).toBeInstanceOf(ExtractFailedError);
      expect(error).toMatchObject({ name: "ExtractFailedError", reason });
      if (!(error instanceof ExtractFailedError)) throw new Error("not an ExtractFailedError");
      expect(error.violations).toStrictEqual(violations);
      expect(model.doGenerateCalls).toHaveLength(requests);
      expect(model.doStreamCalls).toHaveLength(0);
      return error;
    }

    /** Asserts that the JSON `reply` is accepted and returned as the task. */
    async function expectAccepted(overrides: Record<string, unknown>): Promise<void> {
      const result = await extractTask(replying(success(taskReply(overrides))), CONFIG);

      expect(result.task).toStrictEqual(JSON.parse(taskReply(overrides)));
    }

    /** The JSON text of a task without `field`. */
    function replyWithout(field: string): string {
      const task: Record<string, unknown> = JSON.parse(taskReply());
      delete task[field];
      return JSON.stringify(task);
    }

    it("accepts dueDate null and rejects a reply without the dueDate key (2.4)", async () => {
      await expectAccepted({ dueDate: null });
      await expectFailed(replying(success(replyWithout("dueDate"))), "schema-mismatch", [
        "dueDate",
      ]);
    });

    it.each(["low", "medium", "high"])("accepts the priority %s (2.5)", async (priority) => {
      await expectAccepted({ priority });
    });

    it.each(["High", " high", "urgent"])("rejects the priority %j (2.5)", async (priority) => {
      await expectFailed(replying(success(taskReply({ priority }))), "schema-mismatch", [
        "priority",
      ]);
    });

    it("rejects a reply with a key besides the three, whatever its value (2.6)", async () => {
      for (const value of ["x", null, 3]) {
        await expectFailed(
          replying(success(taskReply({ [EXTRA_FIELD_MARKER]: value }))),
          "schema-mismatch",
          ["extra-field"],
        );
      }
    });

    it.each([
      { label: "a number", title: 42 },
      { label: "only spaces", title: "   " },
      { label: "empty", title: "" },
      { label: "a tab, a newline and a full-width space", title: "\t\n\u3000" },
    ])("rejects a title that is $label (2.7)", async ({ title }) => {
      await expectFailed(replying(success(taskReply({ title }))), "schema-mismatch", ["title"]);
    });

    it.each(["2026/12/04", "2026-2-3", "2026-02-30", "2026-13-01", "2027-02-29"])(
      "rejects the dueDate %s (2.8)",
      async (dueDate) => {
        await expectFailed(replying(success(taskReply({ dueDate }))), "schema-mismatch", [
          "dueDate",
        ]);
      },
    );

    it("accepts the dueDate 2028-02-29 (2.8)", async () => {
      await expectAccepted({ dueDate: "2028-02-29" });
    });

    it.each([
      { label: "empty", reply: "" },
      { label: "JSON cut off in the middle", reply: taskReply().slice(0, 20) },
      { label: "JSON in a code fence", reply: `\`\`\`json\n${taskReply()}\n\`\`\`` },
    ])("calls a reply that is $label unparsable, with no violations (3.1)", async ({ reply }) => {
      await expectFailed(replying(success(reply)), "unparsable", []);
    });

    it.each(["length", "content-filter"] as const)(
      "calls an empty reply that finished with %s unparsable, after one request (3.1)",
      async (reason) => {
        await expectFailed(replying(finishing("", reason)), "unparsable", []);
      },
    );

    it.each([
      { label: "an array", reply: JSON.stringify([JSON.parse(taskReply())]) },
      { label: "a number", reply: "42" },
      { label: "a string", reply: JSON.stringify("Send the report") },
    ])("calls a reply that is $label a schema mismatch of the shape", async ({ reply }) => {
      await expectFailed(replying(success(reply)), "schema-mismatch", ["shape"]);
    });

    it("lists several violations once each, in the order title, priority, dueDate, extra-field (3.2, 3.4)", async () => {
      // The keys are written in the reverse order. Zod reports both extra keys in one issue, so this reply
      // checks the order only; the built error below checks that duplicates are removed.
      const reply = JSON.stringify({
        [`${EXTRA_FIELD_MARKER}-2`]: 1,
        [EXTRA_FIELD_MARKER]: 1,
        dueDate: "2026-02-30",
        priority: "urgent",
        title: "   ",
      });

      await expectFailed(replying(success(reply)), "schema-mismatch", [
        "title",
        "priority",
        "dueDate",
        "extra-field",
      ]);
    });

    /**
     * A model that throws the SDK's own "no object" error with `cause` as the validation cause. The SDK schema
     * emits issues in schema order with at most one per field, so only a built error reaches the rule that
     * removes duplicates, sorts, and calls an issue list that is not a ZodError `shape`.
     */
    function throwingMismatch(cause: unknown): MockLanguageModelV4 {
      return new MockLanguageModelV4({
        doGenerate: async () => {
          throw new NoObjectGeneratedError({
            text: VALUE_MARKER,
            cause: new TypeValidationError({ value: VALUE_MARKER, cause }),
            response: { id: "r", timestamp: new Date(0), modelId: "mock" },
            usage: {
              inputTokens: 3,
              inputTokenDetails: {
                noCacheTokens: 3,
                cacheReadTokens: undefined,
                cacheWriteTokens: undefined,
              },
              outputTokens: 5,
              outputTokenDetails: { textTokens: 5, reasoningTokens: undefined },
              totalTokens: 8,
            },
            finishReason: "stop",
          });
        },
      });
    }

    it("removes duplicate violations and sorts them whatever order the issues come in (3.4)", async () => {
      const issues = new z.ZodError([
        { code: "custom", path: [], message: VALUE_MARKER, input: VALUE_MARKER },
        {
          code: "unrecognized_keys",
          keys: [EXTRA_FIELD_MARKER],
          path: [],
          message: "x",
          input: {},
        },
        { code: "custom", path: ["dueDate"], message: "x", input: VALUE_MARKER },
        { code: "custom", path: ["priority"], message: "x", input: VALUE_MARKER },
        { code: "custom", path: ["dueDate"], message: "x", input: VALUE_MARKER },
        { code: "custom", path: ["title", 0], message: "x", input: VALUE_MARKER },
        { code: "custom", path: [EXTRA_FIELD_MARKER], message: "x", input: VALUE_MARKER },
        { code: "unrecognized_keys", keys: ["other"], path: [], message: "x", input: {} },
      ]);

      await expectFailed(throwingMismatch(issues), "schema-mismatch", [
        "title",
        "priority",
        "dueDate",
        "extra-field",
        "shape",
      ]);
    });

    it("calls a validation cause that is not a ZodError a mismatch of the shape (3.4)", async () => {
      await expectFailed(throwingMismatch(new Error(VALUE_MARKER)), "schema-mismatch", ["shape"]);
    });

    it.each([1, 2])(
      "does not try again after a schema mismatch with maxRetries %i: one request (3.3, 7.4)",
      async (maxRetries) => {
        const model = replying(success(taskReply({ priority: "urgent" })));

        const error = await rejection(model, { ...CONFIG, maxRetries });

        expect(error).toBeInstanceOf(ExtractFailedError);
        expect(model.doGenerateCalls).toHaveLength(1);
      },
    );

    it("reports a schema mismatch that follows a retried 503, after two requests (3.3, ADR-6)", async () => {
      let calls = 0;
      const model = new MockLanguageModelV4({
        doGenerate: async () => {
          calls += 1;
          if (calls === 1) throw retryable();
          return success(taskReply({ priority: "urgent" }));
        },
      });

      await expectFailed(model, "schema-mismatch", ["priority"], 2);
    });

    it("keeps the text, the reply, the extra key, the values and the system text out of the error (3.6)", async () => {
      const reply = taskReply({ priority: VALUE_MARKER, [EXTRA_FIELD_MARKER]: VALUE_MARKER });
      const replies: Array<{ model: MockLanguageModelV4; reason: ExtractFailureReason }> = [
        { model: replying(success(reply)), reason: "schema-mismatch" },
        { model: replying(success(`${VALUE_MARKER} ${reply}`)), reason: "unparsable" },
      ];
      for (const { model, reason } of replies) {
        const error = await rejection(model, CONFIG);

        expect(error).toBeInstanceOf(ExtractFailedError);
        expect(error).toMatchObject({ name: "ExtractFailedError", reason });
        if (!(error instanceof ExtractFailedError)) throw new Error("not an ExtractFailedError");
        expect(error.cause, `cause of the ${reason} error`).toBeUndefined();
        // `inspect` with hidden, symbol and getter values reaches what JSON.stringify skips.
        const everything = [
          error.message,
          JSON.stringify(error.violations),
          inspect(error, { depth: null, showHidden: true, getters: true }),
        ].join("\n");
        const systemLines = systemTextOf(model).split("\n");
        for (const secret of [TEXT_MARKER, EXTRA_FIELD_MARKER, VALUE_MARKER, ...systemLines]) {
          expect(everything, `the ${reason} error`).not.toContain(secret);
        }
      }
    });

    it("builds the message from the reason and the violations only (3.6)", async () => {
      const mismatch = await expectFailed(
        replying(success(taskReply({ priority: "urgent", [EXTRA_FIELD_MARKER]: 1 }))),
        "schema-mismatch",
        ["priority", "extra-field"],
      );
      const unparsable = await expectFailed(replying(success("")), "unparsable", []);

      expect(mismatch.message).toBe(
        "The model's reply did not match the task schema: priority, extra-field",
      );
      expect(unparsable.message).toBe("The model's reply could not be read as JSON");
    });
  },
);

describe("a model call that fails (1.8, 3.5, 3.7, 7.5)", PER_TEST_TIMEOUT, () => {
  /** A model whose every call fails with the error that `make` builds. */
  function alwaysFailing(make: () => APICallError): MockLanguageModelV4 {
    return new MockLanguageModelV4({
      doGenerate: async () => {
        throw make();
      },
    });
  }

  /**
   * Asserts the rejection is a CallFailedError with `reason` and `attempts`, that its message holds neither the
   * free text nor a line of the system message, and that it keeps the last API error as its `cause`.
   * Returns the error so that a test can read it further.
   */
  function expectCallFailed(
    error: unknown,
    model: MockLanguageModelV4,
    expected: { reason: "retries-exhausted" | "not-retryable"; attempts: number },
  ): CallFailedError {
    expect(error).toBeInstanceOf(CallFailedError);
    expect(error).toMatchObject({ name: "CallFailedError", ...expected });
    if (!(error instanceof CallFailedError)) throw new Error("not a CallFailedError");
    expect(error.cause).toBeInstanceOf(APICallError);
    const secrets = [TEXT_MARKER, FREE_TEXT.trim(), ...systemTextOf(model).split("\n")];
    for (const secret of secrets) {
      expect(error.message, "the message of the call failure").not.toContain(secret);
    }
    return error;
  }

  it.each([0, 1, 2, 3])(
    "stops after maxRetries + 1 requests of 503 with retries-exhausted, maxRetries %i (3.7, 7.5)",
    async (maxRetries) => {
      const model = alwaysFailing(retryable);

      const error = await rejection(model, { ...CONFIG, maxRetries });

      expectCallFailed(error, model, { reason: "retries-exhausted", attempts: maxRetries + 1 });
      expect(model.doGenerateCalls).toHaveLength(maxRetries + 1);
      expect(model.doStreamCalls).toHaveLength(0);
    },
  );

  it.each([0, 2])(
    "stops after one request of 401 with not-retryable, maxRetries %i (3.7, 7.5)",
    async (maxRetries) => {
      const model = alwaysFailing(fatal);

      const error = await rejection(model, { ...CONFIG, maxRetries });

      expectCallFailed(error, model, { reason: "not-retryable", attempts: 1 });
      expect(model.doGenerateCalls).toHaveLength(1);
      expect(model.doStreamCalls).toHaveLength(0);
    },
  );

  it("tries 3 times when maxRetries is left out: the limit of retries is 2 (1.8)", async () => {
    const model = alwaysFailing(retryable);

    const error = await rejection(model, CONFIG);

    expect(model.doGenerateCalls).toHaveLength(3);
    expectCallFailed(error, model, { reason: "retries-exhausted", attempts: 3 });
  });

  it("makes each of the three errors an instance of exactly one error class (3.5)", async () => {
    const classes = [ExtractFailedError, CallFailedError, ExtractConfigError] as const;
    const cases = [
      {
        label: "a reply that is not a task",
        error: await rejection(replying(success(taskReply({ priority: "urgent" }))), CONFIG),
        expected: ExtractFailedError,
      },
      {
        label: "a model call that fails",
        error: await rejection(alwaysFailing(fatal), CONFIG),
        expected: CallFailedError,
      },
      {
        label: "an invalid setting",
        error: await rejection(replying(), { ...CONFIG, text: " " }),
        expected: ExtractConfigError,
      },
    ];

    for (const { label, error, expected } of cases) {
      const matching = classes.filter((errorClass) => error instanceof errorClass);
      expect(matching, `the classes that ${label} is an instance of`).toStrictEqual([expected]);
    }
  });
});
