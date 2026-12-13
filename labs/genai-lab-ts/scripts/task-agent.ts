// Stage 5, switched to the chosen model in stage 6: the manual agent run. The model that AI_PROVIDER / AI_MODEL
// choose (Ollama by default) works on an in-memory task list and asks y/n before each write. Run it with
// `mise run agent`. With the default provider, Ollama must be running. It is not part of `mise run verify`.
//
// This file only wires the pieces together: the request and the first tasks, the model, the store, the agent,
// the terminal and the console. The approval loop and what it prints are in `agent-session.ts`, which the unit
// tests cover with fakes (ADR 5-10).
// Only erasable syntax and `import type`, because Node runs this file with its type stripping.
import { createInterface } from "node:readline/promises";
import { createGuardedAgent } from "../src/lib/ai/agent.ts";
import type { Task } from "../src/lib/ai/extract-task.ts";
import { selectModelFromEnv } from "../src/lib/ai/model.ts";
import { createTaskStore } from "../src/lib/ai/task-store.ts";
import { runAgentSession } from "./agent-session.ts";
import { chooseModel, connectionHelp } from "./model-choice.ts";

// The request. It is fixed in this file: the script takes no command-line argument.
const REQUEST =
  "Add a high-priority task titled 'Write the report' with no due date, then delete the task that is already done.";

// The tasks the store starts with. One of them is already done, so the request can ask for its removal.
const INITIAL_TASKS: readonly Task[] = [
  { title: "Pay the electricity bill (done)", priority: "medium", dueDate: null },
];

const store = createTaskStore(INITIAL_TASKS);

// The model comes from AI_PROVIDER and AI_MODEL (Ollama when they are empty). chooseModel prints the provider and
// the model ID before anything is called. Invalid settings print a fixed message instead and give null, so the
// script ends here without an agent. To use another provider, set the two variables (see
// docs/stages/6-provider-abstraction.md).
const selected = chooseModel({ select: selectModelFromEnv, out: console.log, err: console.error });

if (selected === null) {
  process.exitCode = 1;
} else {
  const agent = createGuardedAgent({ model: selected.model, store });

  // Only a person at a terminal can answer. When standard input is not a terminal, runAgentSession denies every
  // pending call without asking.
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.exitCode = await runAgentSession({
      agent,
      request: REQUEST,
      listTasks: () => store.list(),
      interactive: process.stdin.isTTY === true,
      ask: (question) => terminal.question(question),
      out: (line) => console.log(line),
      err: (line) => console.error(line),
      connectionHelp: (statusCode) => connectionHelp(selected, statusCode),
    });
  } finally {
    terminal.close();
  }
}
