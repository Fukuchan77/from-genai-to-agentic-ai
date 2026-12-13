import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { type ModelEnvName, type SelectedModel, selectModel } from "@/lib/ai/model";
import { MODEL_ALLOWLIST, PROVIDERS, type Provider } from "@/lib/ai/model-allowlist";
import { chooseModel, connectionHelp } from "../../scripts/model-choice.ts";
import { isolatedEnv, runScriptTask, taskArgv } from "./helpers/sandbox";

/**
 * Behavior of `scripts/model-choice.ts`: what the three manual
 * scripts share. `chooseModel` and `connectionHelp` take everything they touch as an argument, so a fake
 * `select` and two fake output lines are enough: no model call, no Ollama, no cloud provider, no network.
 *
 * Every value reaches `selectModel` through a fake `read` built from an object literal: the test process never
 * reads or writes its own environment. The API key is the obviously fake `changeme`. Model IDs come
 * from MODEL_ALLOWLIST, never typed here. The expected lines are written out from the requirements and
 * from the stage 2 to 5 guidance, not computed from the implementation.
 *
 * The last part runs `scripts/hello.ts` in a child process with an invalid `AI_PROVIDER`: the script must end
 * before any model call. The child runs the very command of `mise run hello`, in a controlled environment that
 * names all five variables, so that neither the developer's shell nor a `.env.local` can change the result (ADR 6-8).
 * It runs under the child network guard, so a connection attempt fails the test.
 *
 * Threat scope (tasks.md, "Scope of the threat"): the leak checks stop an ordinary change from printing a value
 * that was set or a key in a display. They do not try to stop a rewrite written to evade them.
 */

const FAKE_KEY = "changeme";
// Markers that no other value contains: each one travels through a value that must not be printed.
const PROVIDER_MARKER = "PROVIDER_MARKER_3b7e";
const MODEL_MARKER = "MODEL_MARKER_8d21";

type CloudProvider = Exclude<Provider, "ollama">;
type EnvValues = Partial<Record<ModelEnvName, string>>;

/** The key variable of each cloud provider, written out here so that the expected lines do not use the source. */
const KEY_VARIABLE = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
} as const satisfies Record<CloudProvider, ModelEnvName>;

/** A fake `read` over `values`. */
function readerOf(values: EnvValues): (name: ModelEnvName) => string | undefined {
  return (name) => values[name];
}

/** The values for `provider` with its key set, so that only the provider and the model decide the result. */
function withKey(provider: Provider, rest: EnvValues = {}): EnvValues {
  if (provider === "ollama") return { AI_PROVIDER: provider, ...rest };
  return { AI_PROVIDER: provider, [KEY_VARIABLE[provider]]: FAKE_KEY, ...rest };
}

function selectedFor(provider: Provider, rest: EnvValues = {}): SelectedModel {
  return selectModel(readerOf(withKey(provider, rest)));
}

/**
 * A selection whose model object carries the key as an enumerable value. `SelectedModel` never does that (the
 * key stays closed inside the model object), so this stand-in makes the leak check meaningful: a help line
 * built from the values of `selected` would show the key.
 */
function selectedCarryingKey(provider: Provider): SelectedModel {
  const selected = selectedFor(provider);
  return { ...selected, model: Object.assign(selected.model, { apiKey: FAKE_KEY }) };
}

/** The two output lines as arrays, in call order, and the deps that fill them. */
function fakeDeps(select: () => SelectedModel) {
  const out: string[] = [];
  const err: string[] = [];
  const deps = {
    select,
    out: (line: string) => {
      out.push(line);
    },
    err: (line: string) => {
      err.push(line);
    },
  };
  return { deps, out, err };
}

/** Hidden, symbol and getter values included: what `JSON.stringify` and a plain `includes` skip. */
function everythingIn(value: unknown): string {
  return inspect(value, { depth: null, showHidden: true, getters: true });
}

function firstAndLast(provider: Provider): string[] {
  const ids: readonly string[] = MODEL_ALLOWLIST[provider];
  return [...new Set([ids[0] ?? "", ids[ids.length - 1] ?? ""])];
}

describe("chooseModel when the settings are valid (4.5, 5.5)", { timeout: 1000 }, () => {
  it.each(
    PROVIDERS.flatMap((provider) =>
      firstAndLast(provider).map((modelId) => ({ provider, modelId })),
    ),
  )(
    "prints the provider, then the model ID, and returns the model ($provider, $modelId)",
    ({ provider, modelId }) => {
      const selected = selectedFor(provider, { AI_MODEL: modelId });
      const { deps, out, err } = fakeDeps(() => selected);

      const result = chooseModel(deps);

      expect(out, "the standard output lines, in order").toEqual([
        `provider: ${provider}`,
        `model: ${modelId}`,
      ]);
      expect(err, "the standard error lines").toEqual([]);
      expect(result, "the returned model choice").toBe(selected);
      expect(everythingIn({ out, err }), "the displayed lines").not.toContain(FAKE_KEY);
    },
  );
});

describe("chooseModel when the settings are invalid (3.4, 3.5, 7.5)", { timeout: 1000 }, () => {
  const INVALID: readonly {
    readonly name: string;
    readonly values: EnvValues;
    /** The variable that the message must name. */
    readonly named: ModelEnvName;
  }[] = [
    {
      name: "an unknown provider",
      values: { AI_PROVIDER: PROVIDER_MARKER, AI_MODEL: MODEL_MARKER, OPENAI_API_KEY: FAKE_KEY },
      named: "AI_PROVIDER",
    },
    {
      name: "a model that is not allowlisted",
      values: { AI_PROVIDER: "ollama", AI_MODEL: MODEL_MARKER },
      named: "AI_MODEL",
    },
    {
      name: "a model that is not allowlisted, with a key set",
      values: { AI_PROVIDER: "anthropic", AI_MODEL: MODEL_MARKER, ANTHROPIC_API_KEY: FAKE_KEY },
      named: "AI_MODEL",
    },
    { name: "a missing key", values: { AI_PROVIDER: "openai" }, named: "OPENAI_API_KEY" },
  ];

  it.each(INVALID)(
    "prints the message once, prints no choice and returns null: $name",
    ({ values, named }) => {
      const select = () => selectModel(readerOf(values));
      // The message that `selectModel` gives for these values; chooseModel must show exactly that.
      let expectedMessage = "";
      try {
        select();
      } catch (error) {
        expectedMessage = error instanceof Error ? error.message : "";
      }
      expect(expectedMessage, "the message of the settings error").not.toBe("");
      const { deps, out, err } = fakeDeps(select);

      const result = chooseModel(deps);

      expect(result, "the returned model choice").toBeNull();
      expect(err, "the standard error lines").toEqual([expectedMessage]);
      expect(out, "the standard output lines").toEqual([]);
      expect(err.join("\n"), "the displayed message").toContain(named);
    },
  );

  it.each(INVALID)("shows no value that was set and no key: $name", ({ values }) => {
    const { deps, out, err } = fakeDeps(() => selectModel(readerOf(values)));

    chooseModel(deps);

    const shown = everythingIn({ out, err });
    expect(shown, "the displayed lines").not.toContain(PROVIDER_MARKER);
    expect(shown, "the displayed lines").not.toContain(MODEL_MARKER);
    expect(shown, "the displayed lines").not.toContain(FAKE_KEY);
  });
});

describe("chooseModel when the selection fails for another reason", { timeout: 1000 }, () => {
  const lookalike = Object.assign(new Error("a lookalike"), { name: "ModelConfigError" });
  it.each([
    { name: "an Error", thrown: new Error("select failed") as unknown },
    { name: "a TypeError", thrown: new TypeError("not a settings problem") as unknown },
    { name: "an Error that only has the name ModelConfigError", thrown: lookalike as unknown },
    { name: "a thrown string", thrown: "select failed" as unknown },
  ])("throws it again, unchanged, and prints nothing: $name", ({ thrown }) => {
    const { deps, out, err } = fakeDeps(() => {
      throw thrown;
    });

    let caught: unknown = "nothing was thrown";
    try {
      chooseModel(deps);
    } catch (error) {
      caught = error;
    }

    expect(caught, "what chooseModel threw").toBe(thrown);
    expect({ out, err }, "the displayed lines").toEqual({ out: [], err: [] });
  });
});

/** The statuses that a failed call can carry, with `undefined` for "could not connect". */
const STATUSES: readonly (number | undefined)[] = [undefined, 400, 401, 403, 404, 429, 500, 503];

const OLLAMA_START = "Start it (open the Ollama app, or run `ollama serve`), then pull the model:";
const OLLAMA_MODEL_ID = MODEL_ALLOWLIST.ollama[0];
const PULL_LINE = `  ollama pull ${OLLAMA_MODEL_ID}`;

/** Five rows for a cloud provider: the lines for no status, 401, 403, 404 and 500. */
function cloudRows(provider: CloudProvider) {
  const refused = [
    `${provider} refused the API key. Check ${KEY_VARIABLE[provider]} in .env.local.`,
  ];
  return [
    { provider, status: undefined, lines: [`Could not connect to ${provider}.`] },
    { provider, status: 401, lines: refused },
    { provider, status: 403, lines: refused },
    { provider, status: 404, lines: [] },
    { provider, status: 500, lines: [] },
  ];
}

const HELP_ROWS: readonly {
  readonly provider: Provider;
  readonly status: number | undefined;
  readonly lines: readonly string[];
}[] = [
  {
    provider: "ollama",
    status: undefined,
    lines: ["Could not connect to Ollama.", OLLAMA_START, PULL_LINE],
  },
  { provider: "ollama", status: 401, lines: [] },
  { provider: "ollama", status: 403, lines: [] },
  {
    provider: "ollama",
    status: 404,
    lines: ["Ollama is running, but the model is not pulled yet. Pull it:", PULL_LINE],
  },
  { provider: "ollama", status: 500, lines: [] },
  ...cloudRows("openai"),
  ...cloudRows("anthropic"),
  ...cloudRows("google"),
];

describe("connectionHelp (4.6, 4.7)", { timeout: 1000 }, () => {
  it("covers all four providers (the table is not empty)", () => {
    expect([...new Set(HELP_ROWS.map((row) => row.provider))].sort()).toEqual(
      [...PROVIDERS].sort(),
    );
  });

  it.each(HELP_ROWS)(
    "gives the lines for $provider with status $status",
    ({ provider, status, lines }) => {
      expect(connectionHelp(selectedFor(provider), status)).toEqual(lines);
    },
  );

  it.each(PROVIDERS.filter((provider) => provider !== "ollama"))(
    "never mentions Ollama for %s, whatever the status (4.6)",
    (provider) => {
      const selected = selectedFor(provider);

      const lines = STATUSES.flatMap((status) => connectionHelp(selected, status));

      // The check is not vacuous: the cloud provider does give lines for some statuses.
      expect(lines.length, "the lines for all statuses").toBeGreaterThan(0);
      expect(lines.join("\n")).not.toMatch(/ollama/i);
    },
  );

  it.each(PROVIDERS)("shows no key value for %s, whatever the status (5.5)", (provider) => {
    const selected = selectedCarryingKey(provider);
    // Control: the key can be reached through the values of `selected`, so the check below can fail.
    expect(JSON.stringify(selected), "the stand-in selection").toContain(FAKE_KEY);

    const lines = STATUSES.map((status) => connectionHelp(selected, status));

    expect(everythingIn(lines), "the help lines").not.toContain(FAKE_KEY);
  });
});

/**
 * The message that `selectModel` gives for an unknown provider, written out from model.test.ts ("the error text",
 * 3.5): the fixed first and last lines around the one line that names the variable and what it accepts.
 */
const UNKNOWN_PROVIDER_MESSAGE = [
  "Invalid model settings (the values you set are not shown):",
  "- AI_PROVIDER: must be one of openai, anthropic, google, ollama",
  "See .env.example and docs/stages/6-provider-abstraction.md.",
].join("\n");

/** What the script prints once it has called the model, or when it explains a failed call (stages 2 and 6). */
const CALLED_THE_MODEL = [
  /^provider:/m,
  /^model:/m,
  /^reply:/m,
  /^inputTokens:/m,
  /Could not connect/,
  /ollama pull/,
  /ollama serve/,
  /The call failed/,
  /Unexpected error/,
];

// A child process starts the script, so this part uses the longer timeout of the tests that run tools (NFR).
describe("scripts/hello.ts with an invalid AI_PROVIDER, run as a child process (3.3, 3.4, 3.5, 7.7)", {
  timeout: 120_000,
}, () => {
  /** All five names are given, so that a `.env.local` or the shell cannot fill in a name that is left out. */
  const CHILD_ENV = {
    AI_PROVIDER: PROVIDER_MARKER,
    AI_MODEL: MODEL_MARKER,
    OPENAI_API_KEY: FAKE_KEY,
    ANTHROPIC_API_KEY: "",
    GOOGLE_GENERATIVE_AI_API_KEY: "",
  };

  /**
   * Runs the command of `mise run hello`, read from mise.toml, so that the child is what a learner starts, under
   * the child network guard: a child that tries any connection fails the test. `seconds`
   * covers reading the command too, so it is never less than the time of the child.
   */
  function runHello() {
    const env = { ...isolatedEnv(), ...CHILD_ENV };
    const started = performance.now();
    const result = runScriptTask("hello", { env, timeoutMs: 30_000 });
    return { result, seconds: (performance.now() - started) / 1000 };
  }

  it("is started by the command of the hello task, which reads .env.local first (4.4)", () => {
    expect(taskArgv("hello").slice(1), "the arguments that node gets from the task").toEqual([
      "--env-file-if-exists=.env.local",
      "--conditions=react-server",
      "scripts/hello.ts",
    ]);
  });

  it("ends with exit code 1 and the fixed message, without calling the model", () => {
    const { result } = runHello();

    expect(result.spawnError, "spawn error").toBeNull();
    expect(result.signal, "the script was not killed").toBeNull();
    expect(
      { status: result.status, stderr: result.stderr },
      "exit code and standard error",
    ).toEqual({
      status: 1,
      stderr: expect.stringContaining(UNKNOWN_PROVIDER_MESSAGE),
    });
    expect(result.stdout, "the standard output").toBe("");
    for (const pattern of CALLED_THE_MODEL) {
      expect(`${result.stdout}${result.stderr}`, `the output matches ${pattern}`).not.toMatch(
        pattern,
      );
    }
  });

  it("shows no value that was passed and no key", () => {
    const { result } = runHello();

    // The run really ended at the settings error, or the empty checks below would prove nothing.
    expect(result.status, "exit code").toBe(1);
    expect(result.stderr, "the standard error names the variable").toContain("AI_PROVIDER");
    const shown = `${result.stdout}\n${result.stderr}`;
    expect(shown, "standard output and standard error").not.toContain(PROVIDER_MARKER);
    expect(shown, "standard output and standard error").not.toContain(MODEL_MARKER);
    expect(shown, "standard output and standard error").not.toContain(FAKE_KEY);
  });

  it("ends within 5 seconds (NFR)", () => {
    const { result, seconds } = runHello();

    expect(result.status, "exit code").toBe(1);
    expect(seconds, "seconds from the start of the child to its end").toBeLessThan(5);
  });
});
