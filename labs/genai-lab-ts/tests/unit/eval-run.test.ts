import { inspect } from "node:util";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { EVAL_CASES, type EvalCase, EvalSetError, parseEvalSet } from "@/lib/ai/eval-cases";
import { EvalCallFailedError, type EvalReport, runEval } from "@/lib/ai/eval-run";

/**
 * Acceptance tests of `runEval`. Only `MockLanguageModelV4` is used: no real model
 * and no network. The mock finds the case from the user message of the request, so no test depends on the
 * order of the calls (ADR 7-6). A failed call is not retryable, so no real time passes.
 */

type GenerateResult = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
type Prompt = MockLanguageModelV4["doGenerateCalls"][number]["prompt"];

const PER_TEST_TIMEOUT = { timeout: 1000 } as const;

const TEXT_MARKER = "TEXT-MARKER-41ac";
const TITLE_MARKER = "TITLE-MARKER-9be2";
const REPLY_MARKER = "REPLY-MARKER-c07f";
const MARKERS = [TEXT_MARKER, TITLE_MARKER, REPLY_MARKER];

/** Three cases of the test's own, with different reference dates and expectations. */
const CASES: readonly EvalCase[] = [
  {
    id: "first-case",
    text: `Send the quote by Friday, urgently. ${TEXT_MARKER}`,
    referenceDate: "2031-03-03",
    expected: { priority: "high", dueDate: "2031-03-07", titleWords: ["quote"] },
  },
  {
    id: "second-case",
    text: `Water the plants, no rush. ${TEXT_MARKER}`,
    referenceDate: "2032-04-05",
    expected: { priority: "low", dueDate: null, titleWords: ["plants"] },
  },
  {
    id: "third-case",
    text: `Call the dentist tomorrow. ${TEXT_MARKER}`,
    referenceDate: "2033-05-09",
    expected: { priority: "medium", dueDate: "2033-05-10", titleWords: ["dentist"] },
  },
];

/** The user message of a request. */
function userTextOf(prompt: Prompt): string {
  for (const message of prompt) {
    if (message.role !== "user") continue;
    return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  }
  throw new Error("the request has no user message");
}

interface Tokens {
  readonly input: number | undefined;
  readonly output: number | undefined;
}

function generation(reply: string, { input, output }: Tokens): GenerateResult {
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

/** The reply that passes every rule of `evalCase`. `overrides` replaces single fields. */
function rightReply(evalCase: EvalCase, overrides: Record<string, unknown> = {}): string {
  const { priority, dueDate, titleWords } = evalCase.expected;
  return JSON.stringify({
    title: `${titleWords.join(" ")} ${TITLE_MARKER}`,
    priority,
    dueDate,
    ...overrides,
  });
}

/** What the mock does for one case: reply with a text, or throw. */
type Behaviour = { readonly reply: string; readonly tokens?: Tokens } | { readonly error: Error };

/** A model that answers each case as `behaviourOf` says, found by the sentence in the request. */
function modelFor(
  cases: readonly EvalCase[],
  behaviourOf: (evalCase: EvalCase, position: number) => Behaviour = (evalCase) => ({
    reply: rightReply(evalCase),
  }),
): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const text = userTextOf(prompt);
      const position = cases.findIndex((evalCase) => evalCase.text === text);
      const evalCase = cases[position];
      if (evalCase === undefined) throw new Error("the request matches no case");
      const behaviour = behaviourOf(evalCase, position);
      if ("error" in behaviour) throw behaviour.error;
      return generation(behaviour.reply, behaviour.tokens ?? { input: 3, output: 5 });
    },
  });
}

/** An error the SDK does not retry (an authentication failure). */
function unauthorized(): APICallError {
  return new APICallError({
    message: `denied ${REPLY_MARKER}`,
    url: "https://provider.invalid/v1",
    requestBodyValues: { prompt: TEXT_MARKER },
    responseBody: REPLY_MARKER,
    statusCode: 401,
    isRetryable: false,
  });
}

async function rejection(run: Promise<EvalReport>): Promise<unknown> {
  return run.then(
    () => {
      throw new Error("runEval resolved");
    },
    (error: unknown) => error,
  );
}

/** Everything an object holds, hidden properties and the chain of causes included. */
function everythingIn(value: unknown): string {
  return `${inspect(value, { depth: Number.POSITIVE_INFINITY, showHidden: true })}\n${JSON.stringify(value)}`;
}

describe("a run in which every case passes (3.1, 3.2, 3.3)", PER_TEST_TIMEOUT, () => {
  it("calls the model once for each case, one at a time, and reports them in the order of the set", async () => {
    let running = 0;
    let mostAtOnce = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        running += 1;
        mostAtOnce = Math.max(mostAtOnce, running);
        await Promise.resolve();
        running -= 1;
        const evalCase = CASES.find((candidate) => candidate.text === userTextOf(prompt));
        if (evalCase === undefined) throw new Error("the request matches no case");
        return generation(rightReply(evalCase), { input: 3, output: 5 });
      },
    });

    const report = await runEval(model, CASES);

    expect(model.doGenerateCalls.map(({ prompt }) => userTextOf(prompt))).toEqual(
      CASES.map(({ text }) => text),
    );
    expect(mostAtOnce).toBe(1);
    expect(report.results.map(({ caseId }) => caseId)).toEqual([
      "first-case",
      "second-case",
      "third-case",
    ]);
    expect(report.results.map(({ passed }) => passed)).toEqual([true, true, true]);
    expect(report.passedCount).toBe(3);
    expect(report.caseCount).toBe(3);
    expect(report.passRate).toBe(1);
    expect(report.usage).toEqual({ inputTokens: 9, outputTokens: 15 });
  });

  it("returns a scored result with the three rules and the usage of the call", async () => {
    const report = await runEval(modelFor(CASES), CASES);

    expect(report.results[0]).toEqual({
      kind: "scored",
      caseId: "first-case",
      passed: true,
      rules: [
        { rule: "priority-match", passed: true, expected: "high", actual: "high" },
        { rule: "due-date-match", passed: true, expected: "2031-03-07", actual: "2031-03-07" },
        { rule: "title-words", passed: true, missingWords: 0 },
      ],
      usage: { inputTokens: 3, outputTokens: 5 },
    });
  });

  it("runs the committed set when no cases are given", async () => {
    const committed = parseEvalSet(EVAL_CASES);

    const report = await runEval(modelFor(committed));

    expect(report.results.map(({ caseId }) => caseId)).toEqual(committed.map(({ id }) => id));
    expect(report.passedCount).toBe(committed.length);
  });

  it("gives each call the reference date of its own case (3.1)", async () => {
    const model = modelFor(CASES);

    await runEval(model, CASES);

    for (const [position, { prompt }] of model.doGenerateCalls.entries()) {
      const system = prompt.find((message) => message.role === "system");
      const referenceDate = CASES[position]?.referenceDate;
      expect(system?.content).toContain(`The reference date is ${referenceDate}.`);
    }
    expect(model.doGenerateCalls).toHaveLength(CASES.length);
  });

  it("counts a token count that the model did not report as 0 (3.3)", async () => {
    const model = modelFor(CASES, (evalCase, position) => ({
      reply: rightReply(evalCase),
      tokens: position === 1 ? { input: undefined, output: undefined } : { input: 7, output: 11 },
    }));

    const report = await runEval(model, CASES);

    expect(report.usage).toEqual({ inputTokens: 14, outputTokens: 22 });
    expect(report.results[1]).toMatchObject({
      usage: { inputTokens: undefined, outputTokens: undefined },
    });
  });
});

describe("a case that the model gets wrong (3.2, 3.3)", PER_TEST_TIMEOUT, () => {
  it("fails only that case and names the rule that failed", async () => {
    const model = modelFor(CASES, (evalCase, position) => ({
      reply: rightReply(evalCase, position === 1 ? { priority: "high" } : {}),
    }));

    const report = await runEval(model, CASES);

    expect(report.results.map(({ passed }) => passed)).toEqual([true, false, true]);
    const second = report.results[1];
    if (second?.kind !== "scored") throw new Error("the second case was not scored");
    expect(second.rules.filter(({ passed }) => !passed).map(({ rule }) => rule)).toEqual([
      "priority-match",
    ]);
    expect(report.passedCount).toBe(2);
    expect(report.passRate).toBe(2 / 3);
  });
});

describe("a reply that is not a task (3.4)", PER_TEST_TIMEOUT, () => {
  /** The first reply is no JSON, the second does not match the schema, the third is right. */
  const notTasks = (evalCase: EvalCase, position: number): Behaviour => {
    if (position === 0) return { reply: `Sure! ${REPLY_MARKER}` };
    if (position === 1) {
      return {
        reply: rightReply(evalCase, { priority: REPLY_MARKER, [`${REPLY_MARKER}-key`]: 1 }),
      };
    }
    return { reply: rightReply(evalCase) };
  };

  it("records the reason and the fields, then goes on to the next case", async () => {
    const model = modelFor(CASES, notTasks);

    const report = await runEval(model, CASES);

    expect(report.results.slice(0, 2)).toEqual([
      {
        kind: "not-a-task",
        caseId: "first-case",
        passed: false,
        reason: "unparsable",
        violations: [],
      },
      {
        kind: "not-a-task",
        caseId: "second-case",
        passed: false,
        reason: "schema-mismatch",
        violations: ["priority", "extra-field"],
      },
    ]);
    expect(report.results[2]).toMatchObject({ kind: "scored", passed: true });
    expect(model.doGenerateCalls).toHaveLength(3);
  });

  it("counts every case of the set in the pass rate, and only scored cases in the usage", async () => {
    const report = await runEval(modelFor(CASES, notTasks), CASES);

    expect(report.passedCount).toBe(1);
    expect(report.caseCount).toBe(3);
    expect(report.passRate).toBe(1 / 3);
    expect(report.usage).toEqual({ inputTokens: 3, outputTokens: 5 });
  });

  it("keeps the sentence, the title and the reply out of the report (3.7)", async () => {
    const report = await runEval(modelFor(CASES, notTasks), CASES);

    const held = everythingIn(report);
    for (const marker of MARKERS) expect(held).not.toContain(marker);
  });
});

describe("a failed call (3.5, 3.7)", PER_TEST_TIMEOUT, () => {
  const failingSecond = (evalCase: EvalCase, position: number): Behaviour =>
    position === 1 ? { error: unauthorized() } : { reply: rightReply(evalCase) };

  it("stops at that case with its ID and the kind of the failure", async () => {
    const model = modelFor(CASES, failingSecond);

    const error = await rejection(runEval(model, CASES));

    if (!(error instanceof EvalCallFailedError)) throw new Error(`unexpected: ${inspect(error)}`);
    expect({ ...error, message: error.message }).toEqual({
      name: "EvalCallFailedError",
      message: "The model call failed at case second-case after 1 attempt(s): not retryable",
      caseId: "second-case",
      reason: "not-retryable",
      attempts: 1,
      statusCode: 401,
    });
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it("has no status code when the failure is not an HTTP response", async () => {
    const model = modelFor(CASES, () => ({ error: new Error("connection refused") }));

    const error = await rejection(runEval(model, CASES));

    expect(error).toMatchObject({ caseId: "first-case", statusCode: undefined });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("keeps no cause, and nothing of the request or the response (3.7)", async () => {
    const error = await rejection(runEval(modelFor(CASES, failingSecond), CASES));

    expect(error).toBeInstanceOf(EvalCallFailedError);
    expect("cause" in Object(error)).toBe(false);
    const held = everythingIn(error);
    for (const marker of MARKERS) expect(held).not.toContain(marker);
  });
});

describe("an eval set that is not usable (2.6)", PER_TEST_TIMEOUT, () => {
  it("rejects with EvalSetError before the model is called", async () => {
    const model = modelFor(CASES);
    const [first, second] = CASES;

    const error = await rejection(runEval(model, [first, { ...second, referenceDate: "someday" }]));

    expect(error).toBeInstanceOf(EvalSetError);
    expect(error).toMatchObject({ issues: [{ caseLabel: "second-case", field: "referenceDate" }] });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("rejects null instead of running the committed set", async () => {
    const model = modelFor(parseEvalSet(EVAL_CASES));

    const error = await runEval(model, null).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(EvalSetError);
    expect(error).toMatchObject({ issues: [{ caseLabel: "set", field: "shape" }] });
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});
