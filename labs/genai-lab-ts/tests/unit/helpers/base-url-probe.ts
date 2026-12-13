// Child process of tests/unit/model.test.ts (task 2.2). Run it with
// `node --conditions=react-server tests/unit/helpers/base-url-probe.ts '"openai"'`: the one argument is a
// cloud provider as JSON. It builds that provider's model through `selectModel`, calls the model once with a
// fake `fetch` that answers 401 at once, and prints the URLs of the requests it caught as JSON on stdout.
//
// It never reads the process environment: what the package itself reads (OPENAI_BASE_URL and the like) is
// exactly what the parent test puts in this process's environment and wants to see ignored. Node runs this
// file directly, so only erasable syntax, `import type` for types, and `.ts` extensions in relative imports.
import { generateText } from "ai";
import { z } from "zod";
import { API_KEY_VARIABLES, type ModelEnvName, selectModel } from "../../../src/lib/ai/model.ts";

const FAKE_KEY = "changeme";

const provider = z
  .enum(["openai", "anthropic", "google"])
  .parse(JSON.parse(process.argv[2] ?? "null"));

const urls: string[] = [];

// The packages look `fetch` up when they send, so replacing it here catches every request of this process.
globalThis.fetch = async (input) => {
  urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  return new Response(JSON.stringify({ error: { message: "refused by the probe" } }), {
    status: 401,
    headers: { "content-type": "application/json" },
  });
};

const values: Partial<Record<ModelEnvName, string>> = {
  AI_PROVIDER: provider,
  [API_KEY_VARIABLES[provider]]: FAKE_KEY,
};
const { model } = selectModel((name) => values[name]);

try {
  await generateText({ model, prompt: "hi", maxRetries: 0 });
} catch {
  // The fake answers 401, so the call fails by design: the caught URLs are the result.
}

process.stdout.write(`${JSON.stringify({ urls })}\n`);
