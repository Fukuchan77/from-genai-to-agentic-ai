// Stage 5: the approval round trip of the agent script, as a function that takes everything it touches as an
// argument. `task-agent.ts` wires it to Ollama, the terminal and the console; the unit tests wire it to fakes
// (ADR 5-10).
//
// Only erasable syntax, and `../src/lib/ai/limits.ts` as the sole runtime import: the types of the agent
// and the store come in through `import type`, so this module loads neither the AI SDK nor a model.
import type {
  AgentFailure,
  AgentStopped,
  ApprovalDecision,
  AwaitingApproval,
  GuardedAgent,
  PendingApproval,
} from "../src/lib/ai/agent.ts";
import { MAX_APPROVAL_ROUNDS } from "../src/lib/ai/limits.ts";
import type { StoredTask } from "../src/lib/ai/task-store.ts";

export { MAX_APPROVAL_ROUNDS };

/** Terminal control characters (C0, DEL and C1) move the cursor or draw over the screen, so they are never printed. */
function plain(text: string): string {
  return text.replace(/\p{Cc}/gu, "");
}

/** Only `y` and `yes` approve, in any case and with spaces around. Everything else, an empty line included, denies. */
export function isApproval(answer: string): boolean {
  return /^(?:y|yes)$/i.test(answer.trim());
}

/** What the person decides on: the tool name and the validated input, as one line without control characters. */
export function describePending(pending: PendingApproval): string {
  return plain(`${pending.toolName} ${JSON.stringify(pending.input)}`);
}

export interface AgentSessionDeps {
  readonly agent: GuardedAgent;
  readonly request: string;
  /** The tasks in the store, read after the run ends. */
  readonly listTasks: () => readonly StoredTask[];
  /** `process.stdin.isTTY === true`. When false, nobody can be asked. */
  readonly interactive: boolean;
  /** Shows the question and returns the typed line. It is never called when `interactive` is false. */
  readonly ask: (question: string) => Promise<string>;
  /** One line of the standard output. */
  readonly out: (line: string) => void;
  /** One line of the standard error. */
  readonly err: (line: string) => void;
  /**
   * The lines that help after a failed model call with this HTTP status (`undefined`: no response), for the
   * provider that was chosen; none when there is nothing to say. The caller binds it to the chosen model with
   * `connectionHelp` of `model-choice.ts`.
   */
  readonly connectionHelp: (statusCode: number | undefined) => readonly string[];
}

/**
 * The `code`s with which `node:readline/promises` rejects a question when the input has ended: Ctrl-D at the
 * question, and any question after the input was closed. Ending the input is not a `y`, so the call is denied
 *
 */
const INPUT_ENDED_CODES: ReadonlySet<unknown> = new Set(["ABORT_ERR", "ERR_USE_AFTER_CLOSE"]);

function isInputEnded(error: unknown): boolean {
  return error instanceof Error && "code" in error && INPUT_ENDED_CODES.has(error.code);
}

/** The typed line, or an empty line (a denial) when the input ended at the question. Other failures are rethrown. */
async function askOrDeny(deps: AgentSessionDeps, question: string): Promise<string> {
  try {
    return await deps.ask(question);
  } catch (error) {
    if (!isInputEnded(error)) {
      throw error;
    }
    // The call itself stays out of the error output.
    deps.err("The input ended at the question: the call is denied.");
    return "";
  }
}

/** The decision for every pending call: asked one by one in a terminal, otherwise all denied. */
async function decide(
  deps: AgentSessionDeps,
  previous: AwaitingApproval,
): Promise<Record<string, ApprovalDecision>> {
  const decisions = new Map<string, ApprovalDecision>();
  if (!deps.interactive) {
    for (const pending of previous.pending) {
      decisions.set(pending.approvalId, "deny");
    }
    // Only the count is printed: the calls themselves stay out of the error output.
    deps.err(
      `Standard input is not a terminal: denied ${previous.pending.length} pending call(s) without asking.`,
    );
    return Object.fromEntries(decisions);
  }
  for (const pending of previous.pending) {
    // One at a time: the person reads and answers each question before the next one is shown.
    const answer = await askOrDeny(deps, `Approve ${describePending(pending)}? [y/N] `);
    decisions.set(pending.approvalId, isApproval(answer) ? "approve" : "deny");
  }
  return Object.fromEntries(decisions);
}

/**
 * How to recover from a failed model call: the lines of `connectionHelp` for its status, or else the reason and
 * the attempts. Nothing else of the failure is printed.
 */
function explainFailure(deps: AgentSessionDeps, failure: AgentFailure): void {
  const help = deps.connectionHelp(failure.statusCode);
  if (help.length > 0) {
    for (const line of help) deps.err(line);
    return;
  }
  deps.err(`The model call failed: ${failure.reason} after ${failure.attempts} attempt(s).`);
}

/** The stop reason, the steps, the cumulative tokens and the final task list. The model's answer is not shown. */
function printSummary(deps: AgentSessionDeps, stopped: AgentStopped): void {
  const { inputTokens, outputTokens } = stopped.usage;
  deps.out(`stopReason: ${stopped.stopReason}`);
  deps.out(`steps: ${stopped.steps}`);
  deps.out(`inputTokens: ${inputTokens}`);
  deps.out(`outputTokens: ${outputTokens}`);
  deps.out(`totalTokens: ${inputTokens + outputTokens}`);
  const tasks = deps.listTasks();
  if (tasks.length === 0) {
    deps.out("tasks: none");
    return;
  }
  deps.out("tasks:");
  for (const task of tasks) {
    deps.out(
      plain(`  ${task.id}  ${task.priority}  ${task.dueDate ?? "no due date"}  ${task.title}`),
    );
  }
}

/**
 * Runs `start`, then asks and `resume`s until the run stops, and resolves to the exit code: 0 when the run
 * completed, 1 for any other stop reason and for more than `MAX_APPROVAL_ROUNDS` pauses (ADR 5-10).
 * A rejection of the agent itself (a setting that is invalid) is not caught: it is not a stop.
 */
export async function runAgentSession(deps: AgentSessionDeps): Promise<0 | 1> {
  let result = await deps.agent.start(deps.request);
  let rounds = 0;
  while (result.status === "awaiting-approval") {
    if (rounds >= MAX_APPROVAL_ROUNDS) {
      deps.err(
        `Stopped: the run asked for approval more than ${MAX_APPROVAL_ROUNDS} times, so it is not resumed again.`,
      );
      return 1;
    }
    rounds += 1;
    const decisions = await decide(deps, result);
    result = await deps.agent.resume(result, decisions);
  }

  printSummary(deps, result);
  if (result.stopReason === "completed") {
    return 0;
  }
  deps.err(`Stopped: ${result.stopReason}`);
  if (result.stopReason === "error") {
    explainFailure(deps, result.failure);
  }
  return 1;
}
