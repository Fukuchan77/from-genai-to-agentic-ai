// Stage 7: score the model that AI_PROVIDER / AI_MODEL choose (Ollama by default) on the committed eval set and
// print each case and the pass rate.
// Run it with `mise run eval`. With the default provider, Ollama must be running. It is not part of `mise run verify`.
//
// Read it in this order: eval-session.ts (what is printed and the exit code), then src/lib/ai/eval-run.ts,
// eval-score.ts and eval-cases.ts (the cases, the rules and the pass rate). This file only wires the real
// dependencies to the session. Only erasable syntax, because Node runs this file with its type stripping.
import { runEval } from "../src/lib/ai/eval-run.ts";
import { selectModelFromEnv } from "../src/lib/ai/model.ts";
import { runEvalSession } from "./eval-session.ts";

process.exitCode = await runEvalSession({
  select: selectModelFromEnv,
  evaluate: (model) => runEval(model),
  out: console.log,
  err: console.error,
});
