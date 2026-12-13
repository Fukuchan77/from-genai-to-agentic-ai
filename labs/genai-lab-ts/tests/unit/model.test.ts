import { resolve } from "node:path";
import { inspect } from "node:util";
import { generateText, Output } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CallFailedError } from "@/lib/ai/basics";
import {
  API_KEY_VARIABLES,
  type CloudProvider,
  ModelConfigError,
  type ModelEnvName,
  PROVIDER_BASE_URLS,
  type SelectedModel,
  selectModel,
} from "@/lib/ai/model";
import { MODEL_ALLOWLIST, PROVIDERS, type Provider } from "@/lib/ai/model-allowlist";
import { createOllamaModel } from "@/lib/ai/ollama";
import { isolatedEnv, resolveTool, runCommand } from "./helpers/sandbox";

// Keeps the real implementation and records the calls, so that the Ollama branch can be seen passing the
// validated ID on (ADR 6-6). The allowlist has one ollama ID today, so the model ID alone cannot show it.
vi.mock("@/lib/ai/ollama", { spy: true });

/**
 * Acceptance tests of the model selection (2, 5.5 and 7.1 to 7.5).
 *
 * Every value reaches `selectModel` through a fake `read`, built from an object literal: the test process
 * never reads or writes its own environment. The fake records each name it was asked for, so
 * that "reads only the chosen key" is observable. The API key is the obviously fake `changeme`.
 * Model IDs come from MODEL_ALLOWLIST, never typed here. Only the key usage and the Ollama schema
 * tests send a request, and those go to a fake `fetch` that answers at once: nothing leaves the process.
 */

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const PROBE_PATH = "tests/unit/helpers/base-url-probe.ts";
const FAKE_KEY = "changeme";
const CLOUD_PROVIDERS: readonly CloudProvider[] = ["openai", "anthropic", "google"];

type EnvValues = Partial<Record<ModelEnvName, string>>;

/** A fake `read` over `values`, and the names it was asked for, in call order. */
function recordingReader(values: EnvValues) {
  const names: ModelEnvName[] = [];
  const read = (name: ModelEnvName): string | undefined => {
    names.push(name);
    return values[name];
  };
  return { read, names };
}

function select(values: EnvValues): SelectedModel {
  return selectModel(recordingReader(values).read);
}

/** The names `selectModel` read for `values`, without repeats, sorted. */
function namesRead(values: EnvValues): ModelEnvName[] {
  const reader = recordingReader(values);
  try {
    selectModel(reader.read);
  } catch {
    // A rejected value is fine here: the test is about what was read, not about the result.
  }
  return [...new Set(reader.names)].sort();
}

/** The values for `provider` with its key set, so that only the provider and model decide the result. */
function withKey(provider: Provider, rest: EnvValues = {}): EnvValues {
  if (provider === "ollama") return { AI_PROVIDER: provider, ...rest };
  return { AI_PROVIDER: provider, [API_KEY_VARIABLES[provider]]: FAKE_KEY, ...rest };
}

/** The provider name of a model object: `provider` is `<name>.<api>`, such as `anthropic.messages`. */
function providerOf(selected: SelectedModel): string {
  return selected.model.provider.split(".")[0] ?? "";
}

function expectSelected(selected: SelectedModel, provider: Provider, modelId: string): void {
  expect({ provider: selected.provider, modelId: selected.modelId }).toEqual({ provider, modelId });
  expect({ provider: providerOf(selected), modelId: selected.model.modelId }).toEqual({
    provider,
    modelId,
  });
}

/** The ModelConfigError that `selectModel` throws for `values`; fails the test when it throws nothing else. */
function rejection(values: EnvValues): ModelConfigError {
  let thrown: unknown;
  try {
    select(values);
  } catch (error) {
    thrown = error;
  }
  expect(thrown, "selectModel must throw a ModelConfigError").toBeInstanceOf(ModelConfigError);
  if (!(thrown instanceof ModelConfigError)) throw new Error("unreachable");
  return thrown;
}

function firstAndLast(provider: Provider): string[] {
  const ids: readonly string[] = MODEL_ALLOWLIST[provider];
  return [...new Set([ids[0] ?? "", ids[ids.length - 1] ?? ""])];
}

function otherProvidersModel(provider: Provider): string {
  const other = PROVIDERS.find((candidate) => candidate !== provider) ?? provider;
  return MODEL_ALLOWLIST[other][0];
}

describe("defaults (1.2, 1.3, 7.3)", { timeout: 1000 }, () => {
  it.each([
    ["unset", {}],
    ["empty strings", { AI_PROVIDER: "", AI_MODEL: "" }],
  ])("chooses ollama and its first allowlisted model when both are %s", (_name, values) => {
    expectSelected(select(values), "ollama", MODEL_ALLOWLIST.ollama[0]);
  });

  it.each(
    CLOUD_PROVIDERS.flatMap((provider) => [
      [provider, "unset", withKey(provider)],
      [provider, "an empty string", withKey(provider, { AI_MODEL: "" })],
    ]),
  )("uses the first allowlisted model of %s when AI_MODEL is %s", (provider, _name, values) => {
    expectSelected(select(values), provider, MODEL_ALLOWLIST[provider][0]);
  });
});

describe("choosing a provider and a model (1.4, 1.6, 7.2)", { timeout: 1000 }, () => {
  it.each(
    PROVIDERS.flatMap((provider) =>
      firstAndLast(provider).map((modelId) => ({ provider, modelId })),
    ),
  )("returns a $provider model with the ID $modelId", ({ provider, modelId }) => {
    expectSelected(select(withKey(provider, { AI_MODEL: modelId })), provider, modelId);
  });
});

describe("the Ollama branch passes the validated ID on (ADR-6)", { timeout: 1000 }, () => {
  it("calls createOllamaModel with the chosen ID as its one argument", () => {
    const modelId = MODEL_ALLOWLIST.ollama[0];
    vi.mocked(createOllamaModel).mockClear();

    select({ AI_PROVIDER: "ollama", AI_MODEL: modelId });

    expect(vi.mocked(createOllamaModel).mock.calls).toEqual([[modelId]]);
  });
});

describe("which variables are read (1.6)", { timeout: 1000 }, () => {
  it.each(CLOUD_PROVIDERS)(
    "reads AI_PROVIDER, AI_MODEL and the key of %s, and no other key",
    (provider) => {
      expect(namesRead(withKey(provider))).toEqual(
        ["AI_MODEL", "AI_PROVIDER", API_KEY_VARIABLES[provider]].sort(),
      );
    },
  );

  it.each([
    ["ollama", { AI_PROVIDER: "ollama" }],
    ["unset", {}],
    ["empty", { AI_PROVIDER: "" }],
    ["a different case", { AI_PROVIDER: "OpenAI" }],
    ["surrounded by spaces", { AI_PROVIDER: " anthropic " }],
    ["unknown", { AI_PROVIDER: "azure" }],
  ])("reads no key variable when AI_PROVIDER is %s", (_name, values) => {
    expect(namesRead(values)).toEqual(["AI_MODEL", "AI_PROVIDER"]);
  });
});

/** A fake `fetch` that records each request and answers 401 at once, so that the call ends offline. */
function captureRequests() {
  const requests: { url: string; headers: Headers; body: string }[] = [];
  const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push({
      url,
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    });
    return new Response(JSON.stringify({ error: { message: "refused by the fake fetch" } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  };
  vi.stubGlobal("fetch", fakeFetch);
  return requests;
}

describe("the model uses what was chosen (1.5, 1.6)", { timeout: 1000 }, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const KEY_HEADERS: Readonly<Record<CloudProvider, readonly [string, string]>> = {
    openai: ["authorization", `Bearer ${FAKE_KEY}`],
    anthropic: ["x-api-key", FAKE_KEY],
    google: ["x-goog-api-key", FAKE_KEY],
  };

  it.each(CLOUD_PROVIDERS)("sends the chosen key of %s with the request", async (provider) => {
    const requests = captureRequests();
    const { model } = select(withKey(provider));

    await expect(generateText({ model, prompt: "hi", maxRetries: 0 })).rejects.toThrow();

    const [header, value] = KEY_HEADERS[provider];
    expect(requests.map((request) => request.headers.get(header))).toEqual([value]);
  });

  it("sends the JSON schema with a structured-output request to Ollama", async () => {
    const requests = captureRequests();
    const { model } = select({});

    await expect(
      generateText({
        model,
        prompt: "hi",
        maxRetries: 0,
        output: Output.object({ schema: z.object({ title: z.string() }) }),
      }),
    ).rejects.toThrow();

    expect(requests).toHaveLength(1);
    const body: unknown = JSON.parse(requests[0]?.body ?? "null");
    expect(body).toMatchObject({
      response_format: {
        type: "json_schema",
        json_schema: { schema: { properties: { title: { type: "string" } } } },
      },
    });
  });
});

describe("the request goes to the official URL (1.5, 5.5)", { timeout: 1000 }, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The hosts the key may be sent to. Typed here on purpose: PROVIDER_BASE_URLS cannot vouch for itself.
  const OFFICIAL_ORIGINS: Readonly<Record<CloudProvider, string>> = {
    openai: "https://api.openai.com",
    anthropic: "https://api.anthropic.com",
    google: "https://generativelanguage.googleapis.com",
  };

  it("sets each base URL on the official https origin of its provider", () => {
    const origins = Object.fromEntries(
      CLOUD_PROVIDERS.map((provider) => [provider, new URL(PROVIDER_BASE_URLS[provider]).origin]),
    );

    expect(origins).toEqual(OFFICIAL_ORIGINS);
  });

  it.each(CLOUD_PROVIDERS)("sends the request of %s to PROVIDER_BASE_URLS", async (provider) => {
    const requests = captureRequests();
    const { model } = select(withKey(provider));

    await expect(generateText({ model, prompt: "hi", maxRetries: 0 })).rejects.toThrow();

    const base = PROVIDER_BASE_URLS[provider];
    const urls = requests.map((request) => request.url);
    expect(urls, "exactly one request").toHaveLength(1);
    expect(
      urls.map((url) => url.startsWith(`${base}/`)),
      `the URL of the request (${urls.join(", ")}) must start with ${base}/`,
    ).toEqual([true]);
  });
});

describe("the environment cannot redirect the request (1.5, 5.5, 6.3)", {
  timeout: 120_000,
}, () => {
  const HOSTILE_URL = "http://127.0.0.1:9/hostile";
  const PROBED_PROVIDERS: readonly CloudProvider[] = ["openai", "anthropic"];

  /** Runs the probe for `provider` in a child whose environment names all seven variables. */
  function probe(provider: CloudProvider) {
    return runCommand(
      [resolveTool("node"), "--conditions=react-server", PROBE_PATH, JSON.stringify(provider)],
      {
        cwd: REPO_ROOT,
        env: {
          ...isolatedEnv(),
          AI_PROVIDER: "",
          AI_MODEL: "",
          OPENAI_API_KEY: "",
          ANTHROPIC_API_KEY: "",
          GOOGLE_GENERATIVE_AI_API_KEY: "",
          OPENAI_BASE_URL: HOSTILE_URL,
          ANTHROPIC_BASE_URL: HOSTILE_URL,
        },
      },
    );
  }

  it.each(PROBED_PROVIDERS)(
    "sends the request of %s to PROVIDER_BASE_URLS although the environment names another URL",
    (provider) => {
      const result = probe(provider);

      expect(result.spawnError).toBeNull();
      expect(result.status, `the probe must exit 0 (stderr: ${result.stderr.slice(0, 500)})`).toBe(
        0,
      );
      const { urls } = z
        .object({ urls: z.array(z.string()) })
        .parse(JSON.parse(result.stdout.trim()));

      const base = PROVIDER_BASE_URLS[provider];
      expect(urls, "exactly one request").toHaveLength(1);
      expect(
        urls.map((url) => url.startsWith(`${base}/`)),
        `the URL of the request (${urls.join(", ")}) must start with ${base}/`,
      ).toEqual([true]);
    },
  );
});

describe("creating a model does not touch the network (1.7)", { timeout: 1000 }, () => {
  // The network guard of tests/unit/setup is active here: any fetch or socket fails the test.
  it.each(PROVIDERS)("creates a %s model under the network guard", (provider) => {
    expect(select(withKey(provider)).provider).toBe(provider);
  });
});

describe("rejections (2.1 to 2.5, 7.4)", { timeout: 1000 }, () => {
  it.each([
    ["a different case", "OpenAI"],
    ["a leading space", " openai"],
    ["a trailing space", "anthropic "],
    ["an unknown value", "azure"],
  ])("rejects AI_PROVIDER with %s (2.1)", (_name, value) => {
    const error = rejection({ AI_PROVIDER: value });
    expect({ variables: error.variables, accepted: error.accepted }).toEqual({
      variables: ["AI_PROVIDER"],
      accepted: { AI_PROVIDER: PROVIDERS },
    });
  });

  it.each(PROVIDERS)(
    "rejects a model of another provider for %s, and lists its own allowlist (2.2)",
    (provider) => {
      const error = rejection(withKey(provider, { AI_MODEL: otherProvidersModel(provider) }));
      expect({ variables: error.variables, accepted: error.accepted }).toEqual({
        variables: ["AI_MODEL"],
        accepted: { AI_MODEL: MODEL_ALLOWLIST[provider] },
      });
    },
  );

  it.each(
    CLOUD_PROVIDERS.flatMap((provider) => [
      [provider, "unset", { AI_PROVIDER: provider }],
      [provider, "empty", { AI_PROVIDER: provider, [API_KEY_VARIABLES[provider]]: "" }],
    ]),
  )("rejects %s when its key is %s (2.3)", (provider, _name, values) => {
    const error = rejection(values);
    expect({ variables: error.variables, accepted: error.accepted }).toEqual({
      variables: [API_KEY_VARIABLES[provider]],
      accepted: {},
    });
  });

  it("accepts a key of spaces only: the value is not checked beyond being set (spec assumption)", () => {
    expectSelected(
      select({ AI_PROVIDER: "google", GOOGLE_GENERATIVE_AI_API_KEY: "   " }),
      "google",
      MODEL_ALLOWLIST.google[0],
    );
  });

  it("names AI_PROVIDER only when the provider and the model are both wrong (2.4)", () => {
    const error = rejection({ AI_PROVIDER: "Anthropic", AI_MODEL: "not-a-model" });
    expect({ variables: error.variables, accepted: error.accepted }).toEqual({
      variables: ["AI_PROVIDER"],
      accepted: { AI_PROVIDER: PROVIDERS },
    });
  });

  it("names the model and the key in one error when both are wrong (2.5)", () => {
    const error = rejection({ AI_PROVIDER: "anthropic", AI_MODEL: MODEL_ALLOWLIST.google[0] });
    expect({ variables: error.variables, accepted: error.accepted }).toEqual({
      variables: ["AI_MODEL", "ANTHROPIC_API_KEY"],
      accepted: { AI_MODEL: MODEL_ALLOWLIST.anthropic },
    });
  });
});

describe("the error text (3.5)", { timeout: 1000 }, () => {
  const FIRST_LINE = "Invalid model settings (the values you set are not shown):";
  const LAST_LINE = "See .env.example and docs/stages/6-provider-abstraction.md.";

  it("lists AI_PROVIDER with the four providers", () => {
    expect(rejection({ AI_PROVIDER: "OpenAI" }).message).toBe(
      [
        FIRST_LINE,
        "- AI_PROVIDER: must be one of openai, anthropic, google, ollama",
        LAST_LINE,
      ].join("\n"),
    );
  });

  it("lists the model with the provider's allowlist, then the key", () => {
    expect(
      rejection({ AI_PROVIDER: "anthropic", AI_MODEL: MODEL_ALLOWLIST.google[0] }).message,
    ).toBe(
      [
        FIRST_LINE,
        `- AI_MODEL: must be one of ${MODEL_ALLOWLIST.anthropic.join(", ")}`,
        "- ANTHROPIC_API_KEY: must not be empty",
        LAST_LINE,
      ].join("\n"),
    );
  });
});

describe("telling the error apart (2.7)", { timeout: 1000 }, () => {
  it("is a ModelConfigError and not a CallFailedError, and the other way round", () => {
    const error = rejection({ AI_PROVIDER: "azure" });
    const callFailed = new CallFailedError("not-retryable", 1, undefined);

    expect({
      name: error.name,
      isModelConfigError: error instanceof ModelConfigError,
      isCallFailedError: error instanceof CallFailedError,
      callFailedIsModelConfigError: callFailed instanceof ModelConfigError,
    }).toEqual({
      name: "ModelConfigError",
      isModelConfigError: true,
      isCallFailedError: false,
      callFailedIsModelConfigError: false,
    });
  });
});

describe("the error carries no value it was given (2.6, 7.5)", { timeout: 1000 }, () => {
  const PROVIDER_MARKER = "zzz-provider-marker";
  const MODEL_MARKER = "zzz-model-marker";

  it.each([
    ["an invalid provider", { AI_PROVIDER: PROVIDER_MARKER, AI_MODEL: MODEL_MARKER }],
    ["an invalid model with a key", withKey("openai", { AI_MODEL: MODEL_MARKER })],
    [
      "an invalid model of another provider with a key",
      withKey("google", { AI_MODEL: `${MODEL_MARKER}-${otherProvidersModel("google")}` }),
    ],
  ])("leaves out every value for %s", (_name, values) => {
    const error = rejection(values);
    // inspect with hidden, symbol and getter values reaches what JSON.stringify and the message skip.
    const everything = [
      error.message,
      JSON.stringify(error),
      inspect(error, { depth: null, showHidden: true, getters: true }),
    ].join("\n");

    expect(error.cause, "cause").toBeUndefined();
    for (const marker of [PROVIDER_MARKER, MODEL_MARKER, FAKE_KEY]) {
      expect(everything, `the whole error must not contain ${marker}`).not.toContain(marker);
    }
  });
});
