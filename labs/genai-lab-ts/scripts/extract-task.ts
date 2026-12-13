// Stage 4 extract, switched to the chosen model in stage 6: ask the model that AI_PROVIDER / AI_MODEL choose
// (Ollama by default) for one task in a sentence and print the task and the usage.
// Run it with `mise run extract`. With the default provider, Ollama must be running. It is not part of `mise run verify`.
//
// The script is read top to bottom: constants, how a failure is explained, the model, the call, then what to print.
// Only erasable syntax and `import type`, because Node runs this file with its type stripping.
import { APICallError } from "ai";
import { CallFailedError } from "../src/lib/ai/basics.ts";
import { ExtractConfigError, ExtractFailedError, extractTask } from "../src/lib/ai/extract-task.ts";
import type { SelectedModel } from "../src/lib/ai/model.ts";
import { selectModelFromEnv } from "../src/lib/ai/model.ts";
import { chooseModel, connectionHelp } from "./model-choice.ts";

// The sentence to read. Change it to try the model on another one.
const TEXT = "Send the quote to the client by Friday. It's urgent.";

/**
 * Today's date on this machine as YYYY-MM-DD. The model needs it to turn "by Friday" into a date.
 * `toISOString()` is not used: it gives the UTC date, which is the day before in Japan from 0:00 to 9:00.
 */
function today(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Describes a failure for a person. It never prints the sentence, the reply, or an error object. */
function explain(error: unknown, selected: SelectedModel): string {
  if (error instanceof CallFailedError && error.cause instanceof APICallError) {
    // The lines that help for the chosen provider. Nothing to say for this status means an empty text.
    const help = connectionHelp(selected, error.cause.statusCode).join("\n");
    if (help !== "") return help;
  }
  if (error instanceof ExtractFailedError) {
    // The violations name the fields that did not match. The reply itself is never printed.
    if (error.reason === "schema-mismatch") {
      return `The reply was not a task: ${error.reason} (${error.violations.join(", ")})`;
    }
    return `The reply was not a task: ${error.reason}`;
  }
  if (error instanceof ExtractConfigError) {
    return `A setting is invalid: ${error.field}`;
  }
  return `Unexpected error: ${error instanceof Error ? error.name : typeof error}`;
}

// The model comes from AI_PROVIDER and AI_MODEL (Ollama when they are empty). chooseModel prints the provider and
// the model ID before anything is called. Invalid settings print a fixed message instead and give null, so the
// script ends here without a call. To use another provider, set the two variables (see docs/stages/6-provider-abstraction.md).
const selected = chooseModel({ select: selectModelFromEnv, out: console.log, err: console.error });

if (selected === null) {
  process.exitCode = 1;
} else {
  try {
    const result = await extractTask(selected.model, {
      text: TEXT,
      referenceDate: today(),
      // The default, written out so that it can be changed here. Retrying a refused connection takes
      // about 6 seconds before the message above appears.
      maxRetries: 2,
    });
    console.log(`title: ${result.task.title}`);
    console.log(`priority: ${result.task.priority}`);
    console.log(`dueDate: ${result.task.dueDate ?? "none"}`);
    console.log(`inputTokens: ${result.usage.inputTokens ?? "unknown"}`);
    console.log(`outputTokens: ${result.usage.outputTokens ?? "unknown"}`);
  } catch (error) {
    console.error(explain(error, selected));
    process.exitCode = 1;
  }
}
