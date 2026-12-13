import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import type {
  AgentResult,
  AgentUsage,
  ApprovalDecision,
  AwaitingApproval,
  GuardedAgent,
  PendingApproval,
} from "@/lib/ai/agent";
import type { CallFailureReason } from "@/lib/ai/basics";
import type { Task } from "@/lib/ai/extract-task";
import type { StoredTask } from "@/lib/ai/task-store";
import {
  type AgentSessionDeps,
  describePending,
  isApproval,
  MAX_APPROVAL_ROUNDS,
  runAgentSession,
} from "../../scripts/agent-session.ts";

/**
 * Behavior of `scripts/agent-session.ts`. The session takes the agent,
 * the terminal and the two output lines as arguments, so a fake of each is enough: no model, no Ollama, no
 * terminal. The wiring (`task-agent.ts`) and the `agent` task are read as text by `agent-script.test.ts`.
 *
 * Threat scope: the leak checks stop an ordinary change from printing the tool
 * arguments, the model's answer, the history or the request in a stop or error display. They do not try to
 * stop a rewrite that is written to evade them.
 */

// The fake `connectionHelp` (task 4.4): fixed lines for no response and for a 404, none for any other
// status. The real lines per provider are tested in `model-choice.test.ts`; here only their passage matters.
const HELP_NO_RESPONSE: readonly string[] = ["HELP_NO_RESPONSE_LINE_1", "HELP_NO_RESPONSE_LINE_2"];
const HELP_404: readonly string[] = ["HELP_404_LINE"];

function fakeConnectionHelp(calls: (number | undefined)[]) {
  return (statusCode: number | undefined): readonly string[] => {
    calls.push(statusCode);
    if (statusCode === undefined) return HELP_NO_RESPONSE;
    if (statusCode === 404) return HELP_404;
    return [];
  };
}
// Markers that no other value contains: each one travels through a place that must not be printed.
const ARG_MARKER = "ARG_MARKER_7f3a";
const TEXT_MARKER = "TEXT_MARKER_91c2";
const HISTORY_MARKER = "HISTORY_MARKER_5d08";
const REQUEST_MARKER = "REQUEST_MARKER_c4e1";

const REPORT_TASK: Task = { title: "Write the report", priority: "high", dueDate: "2026-12-01" };
const MARKED_TASK: Task = { title: ARG_MARKER, priority: "low", dueDate: null };

function addPending(approvalId: string, input: Task = REPORT_TASK): PendingApproval {
  return { approvalId, toolName: "addTask", input };
}

function deletePending(approvalId: string, id: string): PendingApproval {
  return { approvalId, toolName: "deleteTask", input: { id } };
}

function awaiting(
  pending: readonly PendingApproval[],
  history: readonly ModelMessage[] = [],
): AwaitingApproval {
  return { status: "awaiting-approval", pending, history };
}

const SOME_USAGE: AgentUsage = { inputTokens: 1, outputTokens: 1 };

function completed(text = "done", steps = 1, usage: AgentUsage = SOME_USAGE): AgentResult {
  return { status: "stopped", stopReason: "completed", text, steps, usage };
}

function stoppedFor(
  stopReason: "step-limit" | "token-budget" | "timeout" | "aborted",
): AgentResult {
  return { status: "stopped", stopReason, steps: 2, usage: SOME_USAGE };
}

function failed(
  statusCode: number | undefined,
  attempts = 3,
  reason: CallFailureReason = "retries-exhausted",
): AgentResult {
  return {
    status: "stopped",
    stopReason: "error",
    steps: 1,
    usage: SOME_USAGE,
    failure: { reason, attempts, statusCode },
  };
}

interface ResumeCall {
  readonly previous: AwaitingApproval;
  readonly decisions: Readonly<Record<string, ApprovalDecision>>;
}

/** An agent that gives these results in order, whether it is started or resumed, and records the calls. */
function fakeAgent(results: readonly AgentResult[]) {
  const starts: string[] = [];
  const resumes: ResumeCall[] = [];
  let taken = 0;
  const take = (): AgentResult => {
    const result = results[taken];
    taken += 1;
    if (result === undefined) {
      throw new Error(`the fake agent has no result for call ${taken}`);
    }
    return result;
  };
  const agent: GuardedAgent = {
    async start(request) {
      starts.push(request);
      return take();
    },
    async resume(previous, decisions) {
      resumes.push({ previous, decisions });
      return take();
    },
  };
  return { agent, starts, resumes };
}

interface SessionOptions {
  readonly interactive?: boolean;
  /** What the person types, in order; an error rejects that question. A question with no answer left fails the test. */
  readonly answers?: readonly (string | Error)[];
  readonly tasks?: readonly StoredTask[];
  readonly request?: string;
}

async function runSession(agent: GuardedAgent, options: SessionOptions = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const questions: string[] = [];
  const helpCalls: (number | undefined)[] = [];
  const deps: AgentSessionDeps = {
    agent,
    request: options.request ?? "Plan my week.",
    listTasks: () => options.tasks ?? [],
    interactive: options.interactive ?? true,
    ask: async (question) => {
      questions.push(question);
      const answer = options.answers?.[questions.length - 1];
      if (answer === undefined) {
        throw new Error(`no answer is scripted for question ${questions.length}`);
      }
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
    out: (line) => {
      out.push(line);
    },
    err: (line) => {
      err.push(line);
    },
    connectionHelp: fakeConnectionHelp(helpCalls),
  };
  const exitCode = await runAgentSession(deps);
  return { exitCode, out, err, questions, helpCalls };
}

describe("isApproval (9.3)", { timeout: 1000 }, () => {
  it.each([["y"], ["Y"], [" yes "], ["YES"], ["Yes"], ["\ty\n"]])("approves %j", (answer) => {
    expect(isApproval(answer), `isApproval(${JSON.stringify(answer)})`).toBe(true);
  });

  it.each([
    ["n"],
    ["N"],
    ["no"],
    [""],
    ["   "],
    ["yeah"],
    ["ys"],
    ["yy"],
    ["y y"],
    ["yes please"],
    ["ok"],
  ])("denies %j", (answer) => {
    expect(isApproval(answer), `isApproval(${JSON.stringify(answer)})`).toBe(false);
  });
});

describe("describePending (9.3)", { timeout: 1000 }, () => {
  it("names the tool and shows the validated input of an addTask call", () => {
    const text = describePending(addPending("a1"));

    expect(text).toContain("addTask");
    expect(text).toContain("Write the report");
    expect(text).toContain("high");
    expect(text).toContain("2026-12-01");
  });

  it("names the tool and shows the ID of a deleteTask call", () => {
    const text = describePending(deletePending("d1", "task-7"));

    expect(text).toContain("deleteTask");
    expect(text).toContain("task-7");
  });

  it("removes control characters, so that the text cannot move the cursor or draw over the terminal", () => {
    // JSON.stringify escapes the C0 controls but leaves DEL and the C1 controls (U+009B starts a control
    // sequence on some terminals) as they are: those two are what the removal has to catch.
    const title = "a\u001b[2Jb\u009bc\u007fd\ne";
    const text = describePending(addPending("a1", { ...REPORT_TASK, title }));

    expect(text).not.toMatch(/\p{Cc}/u);
    expect(text, "the printable characters are kept").toContain("bcd");
  });
});

describe("the approval round trip (9.3)", { timeout: 1000 }, () => {
  it("asks once per pending call and resumes with each answer as its decision", async () => {
    const first = awaiting([addPending("a1"), deletePending("d1", "task-1")]);
    const { agent, starts, resumes } = fakeAgent([first, completed()]);

    const { exitCode, questions } = await runSession(agent, { answers: ["y", "n"] });

    expect(starts, "the request reaches the agent once, unchanged").toEqual(["Plan my week."]);
    expect(questions, "one question per pending call").toHaveLength(2);
    expect(questions[0]).toContain("addTask");
    expect(questions[0]).toContain("Write the report");
    expect(questions[1]).toContain("deleteTask");
    expect(questions[1]).toContain("task-1");
    expect(resumes).toHaveLength(1);
    expect(resumes[0]?.previous, "the paused result goes back unchanged").toBe(first);
    expect(resumes[0]?.decisions).toEqual({ a1: "approve", d1: "deny" });
    expect(exitCode).toBe(0);
  });

  it("denies every answer that is not y or yes", async () => {
    const first = awaiting([
      addPending("a1"),
      addPending("a2"),
      addPending("a3"),
      addPending("a4"),
    ]);
    const { agent, resumes } = fakeAgent([first, completed()]);

    await runSession(agent, { answers: ["YES", "", "yeah", " y "] });

    expect(resumes[0]?.decisions).toEqual({
      a1: "approve",
      a2: "deny",
      a3: "deny",
      a4: "approve",
    });
  });

  it("asks again for the next pause, and each question has its own answer", async () => {
    const { agent, resumes } = fakeAgent([
      awaiting([addPending("a1")]),
      awaiting([deletePending("d1", "task-1")]),
      completed(),
    ]);

    const { exitCode, questions } = await runSession(agent, { answers: ["y", "n"] });

    expect(questions).toHaveLength(2);
    expect(resumes.map((call) => call.decisions)).toEqual([{ a1: "approve" }, { d1: "deny" }]);
    expect(exitCode).toBe(0);
  });
});

/** A rejection of `question()` as `node:readline/promises` gives it: an error with a `code`. */
function readlineError(code: string): Error {
  return Object.assign(new Error(`readline rejected the question (${code})`), { code });
}

describe("input that ends at the question (9.3, task 4.3)", { timeout: 1000 }, () => {
  it("denies the call when Ctrl-D ends the input, and denies the next one once the input is closed", async () => {
    const first = awaiting([addPending("a1", MARKED_TASK), deletePending("d1", "task-1")]);
    const { agent, resumes } = fakeAgent([first, completed()]);

    const { exitCode, err } = await runSession(agent, {
      answers: [readlineError("ABORT_ERR"), readlineError("ERR_USE_AFTER_CLOSE")],
    });

    expect(resumes).toHaveLength(1);
    expect(resumes[0]?.decisions).toEqual({ a1: "deny", d1: "deny" });
    expect(exitCode, "the exit code still follows the stop reason").toBe(0);
    expect(err.length, "the error output says the input ended").toBeGreaterThan(0);
    expect(err.join("\n")).toMatch(/input/i);
    expect(err.join("\n"), "the tool input stays out of the error output (9.8)").not.toContain(
      ARG_MARKER,
    );
  });

  it("keeps asking the calls after an answered one: only the rejected question is denied", async () => {
    const { agent, resumes } = fakeAgent([
      awaiting([addPending("a1")]),
      awaiting([addPending("a2")]),
      completed(),
    ]);

    await runSession(agent, { answers: ["y", readlineError("ABORT_ERR")] });

    expect(resumes.map((call) => call.decisions)).toEqual([{ a1: "approve" }, { a2: "deny" }]);
  });

  it("does not swallow any other failure of the question: the session rejects and nothing is resumed", async () => {
    const { agent, resumes } = fakeAgent([awaiting([addPending("a1")]), completed()]);

    await expect(runSession(agent, { answers: [readlineError("EIO")] })).rejects.toThrow(/EIO/);
    expect(resumes).toHaveLength(0);
  });
});

describe("no terminal (9.4)", { timeout: 1000 }, () => {
  it("denies every pending call without asking, and says so on the error line", async () => {
    const { agent, resumes } = fakeAgent([
      awaiting([addPending("a1", MARKED_TASK), deletePending("d1", "task-1")]),
      completed(),
    ]);

    const { questions, err } = await runSession(agent, { interactive: false });

    expect(questions, "ask is never called").toHaveLength(0);
    expect(resumes).toHaveLength(1);
    expect(resumes[0]?.decisions).toEqual({ a1: "deny", d1: "deny" });
    expect(err, "one line on the error output").toHaveLength(1);
    expect(err[0]).toMatch(/denied/i);
    expect(err[0], "the line does not show the tool input").not.toContain(ARG_MARKER);
  });

  it("denies at every pause of the run, not only the first", async () => {
    const { agent, resumes } = fakeAgent([
      awaiting([addPending("a1")]),
      awaiting([addPending("a2")]),
      completed(),
    ]);

    const { questions, err } = await runSession(agent, { interactive: false });

    expect(questions).toHaveLength(0);
    expect(resumes.map((call) => call.decisions)).toEqual([{ a1: "deny" }, { a2: "deny" }]);
    expect(err).toHaveLength(2);
  });
});

describe("the limit on approval rounds (ADR-10)", { timeout: 1000 }, () => {
  it("allows five rounds", () => {
    expect(MAX_APPROVAL_ROUNDS).toBe(5);
  });

  it("finishes when the fifth round ends the run", async () => {
    const { agent, resumes } = fakeAgent([
      awaiting([addPending("a1")]),
      awaiting([addPending("a2")]),
      awaiting([addPending("a3")]),
      awaiting([addPending("a4")]),
      awaiting([addPending("a5")]),
      completed(),
    ]);

    const { exitCode, err } = await runSession(agent, {
      answers: ["y", "y", "y", "y", "y"],
    });

    expect(resumes).toHaveLength(5);
    expect(exitCode).toBe(0);
    expect(err).toHaveLength(0);
  });

  it("stops with 1 at the sixth pause, without asking or resuming again", async () => {
    const results = ["a1", "a2", "a3", "a4", "a5", "a6"].map((id) =>
      awaiting([addPending(id, MARKED_TASK)]),
    );
    const { agent, resumes } = fakeAgent(results);

    const { exitCode, questions, out, err } = await runSession(agent, {
      answers: ["y", "y", "y", "y", "y", "y"],
    });

    expect(exitCode).toBe(1);
    expect(questions, "the sixth pause is not asked").toHaveLength(5);
    expect(resumes, "the run is resumed five times, no more").toHaveLength(5);
    expect(err.join("\n")).toMatch(/5/);
    expect(err.join("\n")).toMatch(/approval/i);
    expect(err.join("\n"), "the limit message does not show the tool input").not.toContain(
      ARG_MARKER,
    );
    expect(out.join("\n")).not.toContain(ARG_MARKER);
  });
});

describe("exit code and stop reason (9.5)", { timeout: 1000 }, () => {
  it("ends with 0 and nothing on the error output when the run completed", async () => {
    const { agent } = fakeAgent([completed()]);

    const { exitCode, err } = await runSession(agent);

    expect(exitCode).toBe(0);
    expect(err).toHaveLength(0);
  });

  it.each([["step-limit"], ["token-budget"], ["timeout"], ["aborted"]] as const)(
    "ends with 1 and names the reason on the error output for %s",
    async (reason) => {
      const { agent } = fakeAgent([stoppedFor(reason)]);

      const { exitCode, err } = await runSession(agent);

      expect(exitCode).toBe(1);
      expect(err.join("\n")).toContain(reason);
    },
  );

  it("ends with 1 and names the reason when the model call failed", async () => {
    const { agent } = fakeAgent([failed(401, 1, "not-retryable")]);

    const { exitCode, err } = await runSession(agent);

    expect(exitCode).toBe(1);
    expect(err.join("\n")).toContain("error");
  });

  it("stops after the answer to the last pause, with the stop reason of that run", async () => {
    const { agent } = fakeAgent([awaiting([addPending("a1")]), stoppedFor("step-limit")]);

    const { exitCode, err } = await runSession(agent, { answers: ["y"] });

    expect(exitCode).toBe(1);
    expect(err.join("\n")).toContain("step-limit");
  });
});

describe("when the model cannot be reached (9.7; spec 006, 4.6, 4.7)", { timeout: 1000 }, () => {
  // `connectionHelp` picks the lines for the chosen provider (Ollama: how to start it and pull the model). The
  // session prints what it gives, in order, after the stop reason, and nothing of the failure itself.
  it.each([
    ["no response", undefined, HELP_NO_RESPONSE, 2, "retries-exhausted"],
    ["a 404", 404, HELP_404, 1, "not-retryable"],
  ] as const)(
    "prints the lines that connectionHelp gives for %s, and not the reason or the attempts",
    async (_name, status, lines, attempts, reason) => {
      const { agent } = fakeAgent([failed(status, attempts, reason)]);

      const { exitCode, err, helpCalls } = await runSession(agent);

      expect(exitCode).toBe(1);
      expect(helpCalls, "connectionHelp gets the status of the failure").toEqual([status]);
      expect(err, "the stop reason, then the lines of connectionHelp").toEqual([
        "Stopped: error",
        ...lines,
      ]);
    },
  );

  it.each([
    [503, 3, "retries-exhausted"],
    [401, 1, "not-retryable"],
  ] as const)(
    "prints the reason and the attempts when connectionHelp gives no line for status %i",
    async (status, attempts, reason) => {
      const { agent } = fakeAgent([failed(status, attempts, reason)]);

      const { exitCode, err, helpCalls } = await runSession(agent);

      expect(exitCode).toBe(1);
      expect(helpCalls, "connectionHelp gets the status of the failure").toEqual([status]);
      expect(err).toEqual([
        "Stopped: error",
        `The model call failed: ${reason} after ${attempts} attempt(s).`,
      ]);
    },
  );

  it("asks connectionHelp nothing when the run did not fail", async () => {
    const { agent } = fakeAgent([stoppedFor("timeout")]);

    const { helpCalls } = await runSession(agent);

    expect(helpCalls).toEqual([]);
  });
});

describe("a rejection of the agent is not a stop (9.5)", { timeout: 1000 }, () => {
  const REJECTION = "REJECTION_MARKER_2b6e";
  const rejecting = async (): Promise<never> => {
    throw new Error(REJECTION);
  };

  it("rejects, with the same error, when start rejects, and never resumes", async () => {
    const resumed: string[] = [];
    const agent: GuardedAgent = {
      start: rejecting,
      async resume(previous) {
        resumed.push(previous.status);
        return completed();
      },
    };

    await expect(runSession(agent)).rejects.toThrow(REJECTION);
    expect(resumed).toEqual([]);
  });

  it("rejects, with the same error, when resume rejects after an answered pause", async () => {
    const agent: GuardedAgent = {
      start: async () => awaiting([addPending("a1")]),
      resume: rejecting,
    };

    await expect(runSession(agent, { answers: ["y"] })).rejects.toThrow(REJECTION);
  });
});

describe("what is shown at the end (9.1)", { timeout: 1000 }, () => {
  const TASKS: readonly StoredTask[] = [
    { id: "task-1", title: "Write the report", priority: "high", dueDate: "2026-12-01" },
    { id: "task-3", title: "Call Bob", priority: "low", dueDate: null },
  ];

  it("shows the stop reason, the steps, the cumulative tokens and the final task list on the standard output", async () => {
    const { agent } = fakeAgent([completed("done", 3, { inputTokens: 10, outputTokens: 20 })]);

    const { out } = await runSession(agent, { tasks: TASKS });

    expect(out).toContain("stopReason: completed");
    expect(out).toContain("steps: 3");
    expect(out).toContain("inputTokens: 10");
    expect(out).toContain("outputTokens: 20");
    expect(out).toContain("totalTokens: 30");
    const report = out.find((line) => line.includes("task-1"));
    expect(report, "the line of the first task").toBeDefined();
    expect(report).toContain("Write the report");
    expect(report).toContain("high");
    expect(report).toContain("2026-12-01");
    const call = out.find((line) => line.includes("task-3"));
    expect(call, "the line of the second task").toBeDefined();
    expect(call).toContain("Call Bob");
    expect(call).toContain("low");
    expect(call).toContain("no due date");
  });

  it("shows the summary of a run that did not complete, too, and the list at that moment", async () => {
    const { agent } = fakeAgent([stoppedFor("timeout")]);

    const { out } = await runSession(agent, { tasks: TASKS });

    expect(out).toContain("stopReason: timeout");
    expect(out).toContain("steps: 2");
    expect(out.some((line) => line.includes("task-1"))).toBe(true);
  });

  it("says that the list is empty when the store holds nothing", async () => {
    const { agent } = fakeAgent([completed()]);

    const { out } = await runSession(agent, { tasks: [] });

    expect(out.some((line) => /none/i.test(line))).toBe(true);
  });

  it("reads the list after the run, not before", async () => {
    // The store changes while the agent works, so a list read before `start` would be the old one.
    const store: StoredTask[] = [];
    const { agent } = fakeAgent([completed()]);
    const writer: GuardedAgent = {
      async start(request) {
        store.push({ id: "task-1", title: "Added by the run", priority: "medium", dueDate: null });
        return agent.start(request);
      },
      resume: (previous, decisions) => agent.resume(previous, decisions),
    };
    const out: string[] = [];

    await runAgentSession({
      agent: writer,
      request: "go",
      listTasks: () => [...store],
      interactive: true,
      ask: async () => "y",
      out: (line) => {
        out.push(line);
      },
      err: () => {},
      connectionHelp: () => [],
    });

    expect(out.some((line) => line.includes("Added by the run"))).toBe(true);
  });

  it("removes control characters from the titles it shows", async () => {
    const { agent } = fakeAgent([completed()]);
    const tasks: readonly StoredTask[] = [
      { id: "task-1", title: "a\u001bb\u009bc\u007fd", priority: "low", dueDate: null },
    ];

    const { out } = await runSession(agent, { tasks });

    for (const line of out) {
      expect(line, "a line of the standard output").not.toMatch(/\p{Cc}/u);
    }
    expect(out.some((line) => line.includes("abcd"))).toBe(true);
  });
});

describe("what is never shown (9.8)", { timeout: 1000 }, () => {
  it("shows the tool input in the question and nowhere else when the run completes", async () => {
    const { agent } = fakeAgent([
      awaiting([addPending("a1", MARKED_TASK)], [{ role: "user", content: HISTORY_MARKER }]),
      completed(`the answer holds ${TEXT_MARKER}`),
    ]);

    const { questions, out, err } = await runSession(agent, {
      answers: ["y"],
      request: REQUEST_MARKER,
    });

    expect(questions[0], "the question is where the input is shown").toContain(ARG_MARKER);
    for (const [name, lines] of [
      ["standard output", out],
      ["standard error", err],
    ] as const) {
      const text = lines.join("\n");
      expect(text, `${name} has the tool input`).not.toContain(ARG_MARKER);
      expect(text, `${name} has the model's answer`).not.toContain(TEXT_MARKER);
      expect(text, `${name} has the history`).not.toContain(HISTORY_MARKER);
      expect(text, `${name} has the request`).not.toContain(REQUEST_MARKER);
    }
  });

  it("does not show the answer of a completed run on either output", async () => {
    const { agent } = fakeAgent([completed(`the answer holds ${TEXT_MARKER}`, 2)]);

    const { out, err } = await runSession(agent);

    expect(out.join("\n")).not.toContain(TEXT_MARKER);
    expect(err.join("\n")).not.toContain(TEXT_MARKER);
  });

  it("does not show the tool input, the history or the request when the run stops after a pause", async () => {
    const { agent } = fakeAgent([
      awaiting([addPending("a1", MARKED_TASK)], [{ role: "user", content: HISTORY_MARKER }]),
      stoppedFor("token-budget"),
    ]);

    const { exitCode, out, err } = await runSession(agent, {
      answers: ["n"],
      request: REQUEST_MARKER,
    });
    const text = `${out.join("\n")}\n${err.join("\n")}`;

    expect(exitCode).toBe(1);
    expect(text).not.toContain(ARG_MARKER);
    expect(text).not.toContain(HISTORY_MARKER);
    expect(text).not.toContain(REQUEST_MARKER);
  });

  it("does not show the tool input or the history of a pause that nobody was asked about", async () => {
    const { agent } = fakeAgent([
      awaiting([addPending("a1", MARKED_TASK)], [{ role: "user", content: HISTORY_MARKER }]),
      failed(undefined),
    ]);

    const { out, err } = await runSession(agent, { interactive: false });
    const text = `${out.join("\n")}\n${err.join("\n")}`;

    expect(text).not.toContain(ARG_MARKER);
    expect(text).not.toContain(HISTORY_MARKER);
  });
});
