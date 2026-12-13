// Stage 2 hello, switched to the chosen model in stage 6: call the model that AI_PROVIDER / AI_MODEL choose
// (Ollama by default) once through callModel and print the reply and the usage.
// Run it with `mise run hello`. With the default provider, Ollama must be running. It is not part of `mise run verify`.
//
// The script is read top to bottom: constants, how a failure is explained, the model, the call, then what to print.
// Only erasable syntax and `import type`, because Node runs this file with its type stripping.
import { APICallError } from "ai";
import { CallConfigError, CallFailedError, callModel } from "../src/lib/ai/basics.ts";
import type { SelectedModel } from "../src/lib/ai/model.ts";
import { selectModelFromEnv } from "../src/lib/ai/model.ts";
import { chooseModel, connectionHelp } from "./model-choice.ts";

const SYSTEM = "You are a concise assistant.";
const PROMPT = "Say hello in one short sentence.";

/** Describes a failure for a person. It never prints the prompt, the system text, or an error object. */
function explain(error: unknown, selected: SelectedModel): string {
  if (error instanceof CallFailedError && error.cause instanceof APICallError) {
    // The lines that help for the chosen provider. Nothing to say for this status means an empty text.
    const help = connectionHelp(selected, error.cause.statusCode).join("\n");
    if (help !== "") return help;
  }
  if (error instanceof CallFailedError) {
    const causeName = error.cause instanceof Error ? error.cause.name : typeof error.cause;
    const status = error.cause instanceof APICallError ? error.cause.statusCode : undefined;
    const detail = status === undefined ? causeName : `${causeName}, HTTP ${status}`;
    return `The call failed (${error.reason} after ${error.attempts} attempt(s)): ${detail}`;
  }
  if (error instanceof CallConfigError) {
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
    const result = await callModel(selected.model, {
      system: SYSTEM,
      prompt: PROMPT,
      temperature: 0.2,
      maxOutputTokens: 256,
      // The default, written out so that it can be changed here. Retrying a refused connection takes
      // about 6 seconds before the message above appears.
      maxRetries: 2,
    });
    console.log(`reply: ${result.text}`);
    console.log(`inputTokens: ${result.usage.inputTokens ?? "unknown"}`);
    console.log(`outputTokens: ${result.usage.outputTokens ?? "unknown"}`);
  } catch (error) {
    console.error(explain(error, selected));
    process.exitCode = 1;
  }
}
