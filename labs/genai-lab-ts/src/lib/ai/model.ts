// Stage 6: the one place that chooses the provider and the model. `selectModel` takes the
// values through a reader, validates them with one Zod schema, and builds the model object from allowlisted
// IDs only. `selectModelFromEnv` is the thin entry that reads the process environment. Only erasable syntax:
// the manual scripts run this file through Node's type stripping, so relative imports carry `.ts`.
import "server-only";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { z } from "zod";
import type { ModelObject } from "./basics.ts";
import {
  type AllowedModelId,
  MODEL_ALLOWLIST,
  PROVIDERS,
  type Provider,
} from "./model-allowlist.ts";
import { createOllamaModel } from "./ollama.ts";

/** The variables that choose the model, in the order an error lists them. */
export const MODEL_ENV_NAMES = [
  "AI_PROVIDER",
  "AI_MODEL",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
] as const;

export type ModelEnvName = (typeof MODEL_ENV_NAMES)[number];

/** Returns the value of one variable. An empty string counts as unset. `selectModel` asks only for what it needs. */
export type EnvReader = (name: ModelEnvName) => string | undefined;

export type CloudProvider = Exclude<Provider, "ollama">;

/** The API key variable of each cloud provider. */
export const API_KEY_VARIABLES = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
} as const satisfies { readonly [P in CloudProvider]: ModelEnvName };

/**
 * Where each cloud provider's requests go: the packages' own defaults, passed to `create*`
 * explicitly so that OPENAI_BASE_URL or ANTHROPIC_BASE_URL in the environment never decides where the key is sent.
 */
export const PROVIDER_BASE_URLS: { readonly [P in CloudProvider]: string } = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta",
};

const CLOUD_PROVIDERS = PROVIDERS.filter(
  (provider): provider is CloudProvider => provider !== "ollama",
);

/** The chosen provider, its allowlisted model ID, and the model object. The key never appears here. */
export type SelectedModel = {
  [P in Provider]: {
    readonly provider: P;
    readonly modelId: AllowedModelId<P>;
    readonly model: ModelObject;
  };
}[Provider];

type AcceptedValues = Readonly<{
  AI_PROVIDER?: readonly Provider[];
  AI_MODEL?: readonly string[];
}>;

const FIRST_LINE = "Invalid model settings (the values you set are not shown):";
const LAST_LINE = "See .env.example and docs/stages/6-provider-abstraction.md.";

/** One line per invalid variable, built from the names and the accepted values only. */
function describeProblem(name: ModelEnvName, accepted: AcceptedValues): string {
  if (name === "AI_PROVIDER")
    return `- ${name}: must be one of ${(accepted.AI_PROVIDER ?? []).join(", ")}`;
  if (name === "AI_MODEL")
    return `- ${name}: must be one of ${(accepted.AI_MODEL ?? []).join(", ")}`;
  return `- ${name}: must not be empty`;
}

/**
 * The model settings were invalid. It holds the names of the invalid variables and the values that are
 * accepted, never a value that was set, and it has no `cause` (ADR 6-3).
 */
export class ModelConfigError extends Error {
  override readonly name = "ModelConfigError";
  readonly variables: readonly ModelEnvName[];
  readonly accepted: AcceptedValues;

  constructor(variables: readonly ModelEnvName[], accepted: AcceptedValues) {
    super(
      [FIRST_LINE, ...variables.map((name) => describeProblem(name, accepted)), LAST_LINE].join(
        "\n",
      ),
    );
    this.variables = variables;
    this.accepted = accepted;
  }
}

/** An empty string means unset. Nothing else is changed: no trimming, no case folding. */
const unsetWhenEmpty = (value: unknown): unknown => (value === "" ? undefined : value);
const optionalValue = z.preprocess(unsetWhenEmpty, z.string().optional());

/**
 * The one schema of the settings (ADR 6-3). An invalid AI_PROVIDER stops the refinement, so the model and
 * the key are checked only for a known provider; an invalid model and a missing key are both reported.
 */
const MODEL_ENV_SCHEMA = z
  .object({
    AI_PROVIDER: z.preprocess(unsetWhenEmpty, z.enum(PROVIDERS).default("ollama")),
    AI_MODEL: optionalValue,
    OPENAI_API_KEY: optionalValue,
    ANTHROPIC_API_KEY: optionalValue,
    GOOGLE_GENERATIVE_AI_API_KEY: optionalValue,
  })
  .superRefine((env, context) => {
    const allowed: readonly string[] = MODEL_ALLOWLIST[env.AI_PROVIDER];
    if (env.AI_MODEL !== undefined && !allowed.includes(env.AI_MODEL)) {
      context.addIssue({ code: "custom", path: ["AI_MODEL"], message: "not allowlisted" });
    }
    if (env.AI_PROVIDER !== "ollama") {
      const keyName = API_KEY_VARIABLES[env.AI_PROVIDER];
      if (env[keyName] === undefined) {
        context.addIssue({ code: "custom", path: [keyName], message: "missing" });
      }
    }
  });

type ModelEnv = z.infer<typeof MODEL_ENV_SCHEMA>;

/** The model ID that was asked for, found in the allowlist; the first entry when none was asked for. */
function allowedModelId<const T extends readonly [string, ...string[]]>(
  allowed: T,
  requested: string | undefined,
): T[number] {
  if (requested === undefined) return allowed[0];
  const found = allowed.find((id) => id === requested);
  // The schema accepted only allowlisted IDs, so this cannot happen; the message carries no value.
  if (found === undefined)
    throw new Error("internal error: a validated model ID is not allowlisted");
  return found;
}

function apiKeyOf(env: ModelEnv, provider: CloudProvider): string {
  const apiKey = env[API_KEY_VARIABLES[provider]];
  // The schema rejected a missing key, so this cannot happen; the message carries no value.
  if (apiKey === undefined) throw new Error("internal error: a validated API key is missing");
  return apiKey;
}

function buildModel(env: ModelEnv): SelectedModel {
  switch (env.AI_PROVIDER) {
    case "openai": {
      const modelId = allowedModelId(MODEL_ALLOWLIST.openai, env.AI_MODEL);
      const model = createOpenAI({
        apiKey: apiKeyOf(env, "openai"),
        baseURL: PROVIDER_BASE_URLS.openai,
      })(modelId);
      return { provider: "openai", modelId, model };
    }
    case "anthropic": {
      const modelId = allowedModelId(MODEL_ALLOWLIST.anthropic, env.AI_MODEL);
      const model = createAnthropic({
        apiKey: apiKeyOf(env, "anthropic"),
        baseURL: PROVIDER_BASE_URLS.anthropic,
      })(modelId);
      return { provider: "anthropic", modelId, model };
    }
    case "google": {
      const modelId = allowedModelId(MODEL_ALLOWLIST.google, env.AI_MODEL);
      const model = createGoogleGenerativeAI({
        apiKey: apiKeyOf(env, "google"),
        baseURL: PROVIDER_BASE_URLS.google,
      })(modelId);
      return { provider: "google", modelId, model };
    }
    case "ollama": {
      const modelId = allowedModelId(MODEL_ALLOWLIST.ollama, env.AI_MODEL);
      return { provider: "ollama", modelId, model: createOllamaModel(modelId) };
    }
  }
}

/** Maps the failed schema to the names of the invalid variables and what each accepts. No issue is kept. */
function toConfigError(issues: readonly z.core.$ZodIssue[], rawProvider: string | undefined) {
  const invalid = new Set(issues.map((issue) => issue.path[0]));
  const variables = MODEL_ENV_NAMES.filter((name) => invalid.has(name));
  const chosen = rawProvider === undefined || rawProvider === "" ? "ollama" : rawProvider;
  const provider = PROVIDERS.find((candidate) => candidate === chosen);
  const accepted: AcceptedValues = {
    ...(variables.includes("AI_PROVIDER") ? { AI_PROVIDER: PROVIDERS } : {}),
    ...(variables.includes("AI_MODEL") && provider !== undefined
      ? { AI_MODEL: MODEL_ALLOWLIST[provider] }
      : {}),
  };
  return new ModelConfigError(variables, accepted);
}

/**
 * Reads AI_PROVIDER and AI_MODEL through `read`, and the key variable of the chosen cloud provider only:
 * no key is read for ollama, unset or invalid providers. Validates with one Zod schema and builds the
 * model object. Throws ModelConfigError. No network.
 */
export function selectModel(read: EnvReader): SelectedModel {
  const rawProvider = read("AI_PROVIDER");
  const rawModel = read("AI_MODEL");
  // Only picks which key to read; the schema decides whether the values are accepted.
  const cloud = CLOUD_PROVIDERS.find((provider) => provider === rawProvider);
  const keyName = cloud === undefined ? undefined : API_KEY_VARIABLES[cloud];
  const input = {
    AI_PROVIDER: rawProvider,
    AI_MODEL: rawModel,
    ...(keyName === undefined ? {} : { [keyName]: read(keyName) }),
  };

  const parsed = MODEL_ENV_SCHEMA.safeParse(input);
  if (!parsed.success) throw toConfigError(parsed.error.issues, rawProvider);
  return buildModel(parsed.data);
}

/** selectModel((name) => process.env[name]). The only place that reads these variables from the environment. */
export function selectModelFromEnv(): SelectedModel {
  return selectModel((name) => process.env[name]);
}
