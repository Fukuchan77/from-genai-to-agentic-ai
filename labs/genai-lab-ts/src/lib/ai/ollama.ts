// The one place in the repository that defines the Ollama connection and its model.
// The hello script and the chat route both take the model from here. Only erasable syntax: scripts/hello.ts
// runs this file through Node's type stripping, so relative imports carry their `.ts` extension.
import "server-only";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ModelObject } from "./basics.ts";
import { type AllowedModelId, MODEL_ALLOWLIST } from "./model-allowlist.ts";

/** Ollama's OpenAI-compatible API on this machine. Not read from the environment. */
export const OLLAMA_BASE_URL = "http://localhost:11434/v1";

/** The first `ollama` entry of the allowlist. The model ID is never typed here. */
export const OLLAMA_MODEL_ID: AllowedModelId<"ollama"> = MODEL_ALLOWLIST.ollama[0];

/**
 * A new model object that calls `modelId` (by default OLLAMA_MODEL_ID) at OLLAMA_BASE_URL. `model.ts` passes
 * the allowlisted ID it validated (ADR 6-6); nothing here reads the environment.
 * `supportsStructuredOutputs` makes a structured-output request carry its JSON schema to Ollama; by default
 * the provider drops the schema and sends `json_object` only (ADR 4-7). A request without `output`,
 * such as the chat route's, is unchanged.
 */
export function createOllamaModel(
  modelId: AllowedModelId<"ollama"> = OLLAMA_MODEL_ID,
): ModelObject {
  return createOpenAICompatible({
    name: "ollama",
    baseURL: OLLAMA_BASE_URL,
    supportsStructuredOutputs: true,
  })(modelId);
}
