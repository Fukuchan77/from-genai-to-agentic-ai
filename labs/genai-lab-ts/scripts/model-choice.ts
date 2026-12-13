// Stage 6: what the manual scripts share. `chooseModel` gets the model from the one place
// that chooses it and shows the choice before any call; `connectionHelp` picks the lines that help after a
// failed call, by provider. Both take everything they touch as an argument, so a unit test needs no model.
//
// The scripts never read the environment: `.env.local` and the shell reach `selectModelFromEnv` through Node's
// `--env-file-if-exists` flag (ADR 6-7). Nothing here prints a key or a value that was set.
// Only erasable syntax and `import type`, because Node runs this file with its type stripping.

import type { CloudProvider, SelectedModel } from "../src/lib/ai/model.ts";
import { API_KEY_VARIABLES, ModelConfigError } from "../src/lib/ai/model.ts";

export interface ChooseModelDeps {
  /** The scripts pass `selectModelFromEnv`. */
  readonly select: () => SelectedModel;
  /** One line of the standard output. */
  readonly out: (line: string) => void;
  /** One line of the standard error. */
  readonly err: (line: string) => void;
}

/**
 * Gets the model and shows the provider and the model ID (both allowlisted, so safe to print), in this order.
 * Invalid settings print the fixed message of the error and give `null`, so the script ends without a call.
 * Any other failure is not a settings problem and is thrown again.
 */
export function chooseModel(deps: ChooseModelDeps): SelectedModel | null {
  let selected: SelectedModel;
  try {
    selected = deps.select();
  } catch (error) {
    if (error instanceof ModelConfigError) {
      deps.err(error.message);
      return null;
    }
    throw error;
  }
  deps.out(`provider: ${selected.provider}`);
  deps.out(`model: ${selected.modelId}`);
  return selected;
}

/** The guidance of stages 2 to 5: start Ollama and pull the model, or only pull it. The model ID is allowlisted. */
function ollamaHelp(modelId: string, statusCode: number | undefined): readonly string[] {
  const pull = `  ollama pull ${modelId}`;
  if (statusCode === undefined) {
    return [
      "Could not connect to Ollama.",
      "Start it (open the Ollama app, or run `ollama serve`), then pull the model:",
      pull,
    ];
  }
  if (statusCode === 404) {
    return ["Ollama is running, but the model is not pulled yet. Pull it:", pull];
  }
  return [];
}

/** A cloud provider has no Ollama guidance. It names the key variable, never the key. */
function cloudHelp(provider: CloudProvider, statusCode: number | undefined): readonly string[] {
  if (statusCode === undefined) {
    return [`Could not connect to ${provider}.`];
  }
  if (statusCode === 401 || statusCode === 403) {
    return [`${provider} refused the API key. Check ${API_KEY_VARIABLES[provider]} in .env.local.`];
  }
  return [];
}

/**
 * The lines that help after a failed call, for the provider that was chosen. `statusCode` is the HTTP status
 * of the failure, or `undefined` when the call could not connect. No line holds a key or a value that was set.
 * An empty array means there is no guidance for this failure; the caller prints its general message.
 */
export function connectionHelp(
  selected: SelectedModel,
  statusCode: number | undefined,
): readonly string[] {
  if (selected.provider === "ollama") {
    return ollamaHelp(selected.modelId, statusCode);
  }
  return cloudHelp(selected.provider, statusCode);
}
