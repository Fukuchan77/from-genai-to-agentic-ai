HEAD: 2cb30d7a3aa137a86881dd688ffb8f0c281f501a

codex unavailable: provider HTTP 525. This is the fallback review by a Claude subagent, so it is a same-family review.

Target: commit `fe328e8` (task 22.1), `scripts/context/compact-log.ts` and `compact-log.test.ts`. The commit stays inside its `_Boundary:_`, adds no dependency, and does not import `zod` or `ai` from `scripts/`. Probes and mutations ran on a copy of the commit under the session scratchpad. No Docker service and no real model was used; Ollama and the OTLP collector were loopback stand-ins.

**Side effect of this review on the checkout.** The first test run used `pnpm exec` in the scratch copy, whose `node_modules` linked to the checkout's. pnpm started an install by itself and followed the links. It rewrote git-ignored files in the checkout: `node_modules/.modules.yaml`, `node_modules/.pnpm/lock.yaml`, the `.bin` shims (root, `ai-core`, `eval-suite`, `web`, `.pnpm/node_modules/.bin`) and 227 hoisted links in `.pnpm/node_modules`. The shims and those links now point into `scratchpad/review-22.1/tree`. Another 227 hoisted links point into `scratchpad/review-15.2`, which this review did not create. No tracked file changed, and `tsc`, `vitest` and `biome` still start. They will break when the scratchpad is cleared. Run `pnpm install --frozen-lockfile` (`mise run setup`) in the checkout once no other work is running, check that no link or shim contains `scratchpad`, and keep both scratch folders until then. It was not repaired here, because other work was using the same `node_modules`.

## Risk trigger

| Question | Result |
|---|---|
| Arguments and log validated by the ai-core schemas | Yes. 13 invalid cases as a real process: each gives a reason, exit code 1 and an empty stdout. |
| Log content in messages | None found. Unknown root keys, a wrong role, unpaired tool IDs, a system message, a web URL, 5,000 levels of nesting and non-JSON text were not quoted. Issue paths hold only `messages` and an index: elements go through one `z.unknown().transform`, and the custom messages are fixed sentences. |
| Database password | Not printed with Postgres down (`POSTGRES_PORT=1`): start guidance, exit code 1. |
| Credentials in `OLLAMA_BASE_URL` | Masked in the usual form only. See the LOW finding. |
| Plain Node run, `mock`, all three memories, `--ratio 0.001` | Exit code 0 in about 1 s, 11 records, 5 of them compactions, empty stderr. The process ends by itself. |
| Cleanup on failure | Database and tracing are closed; removing either call fails tests. With an unreachable collector the run ends with exit code 0 after 8 s and prints only `trace-export-failed`. |
| `mock` replies | The order scenario, cassette, error is kept, and the output says that replies are fixed. Placement: see the LOW finding. |
| `num_ctx` | Correct in effect: the loopback Ollama received `num_ctx: 32768` for the agent's call, and a test covers the summarizer's. Layer: see the MEDIUM finding. |
| Fixed memory scope | One log's content reaches another log's run. See the MEDIUM finding. |
| Ctrl-C | Does not matter much. Node's default handling ends the process at once (exit code 130 in a run that was waiting for the model). Each note or memory is a single statement, so none is half-written. Records so far and buffered spans are lost. Task 22.1 does not ask for more; 22.2 does, for its own command. |
| `_Prove:_` claims | All nine mutations were run and killed. |

## Critique

### [MEDIUM] In `local` / `live`, notes from one log reach the run of another and are printed as that log's facts

**Location**: scripts/context/compact-log.ts:50 (`MEMORY_SCOPE`), :333
**Issue**: Every run shares the scope `context-compact` in a persistent database, so a run reads what earlier logs stored, and the same command on the same log can give different records.
**Evidence**: `const MEMORY_SCOPE = "context-compact";` and `memory: { scope: MEMORY_SCOPE, kinds: args.memory }`. The output warns about the database only in `mock` (it goes away); in `local` / `live` nothing says that notes stay, and there is no way to clear them. `runConversation` treats `readNotes` / `recall` results as the agent's own memory, not as external content, so text that came from an untrusted log without tool results is read back in the next run without tainting it. Requirement 1.7 and plan C4 do not forbid this: long-term memory is meant to outlive a run, and the scope is the caller's setting. The plan does not say what this command's scope should be, so who must change is undecided. The table's heading 「保持された内容」 presents the values as those of the given log, and the constitution counts reproducible results as part of quality.
**Confidence**: high for the behavior, medium for the severity
**Proof**: Run. Two calls of `main` in `local` mode with a fake provider and one shared PGlite database. Log A's agent stored `ALPHA-FROM-LOG-A` with `writeNote`. Log B does not contain it, yet its `readNotes` returned it and the table for B printed `| 7 | 重要な値 | code: ALPHA-FROM-LOG-A |`.
**Fix**: Ask the learner. Either use a scope per run or per log (for example from a hash of the log's content, or a random ID), or keep the shared scope on purpose, say so in the output of `local` / `live`, and document how to clear it. Add a test with two logs on one database.

### [MEDIUM] No automated check starts the command as a process, and removing its start-up code leaves the tests green

**Location**: scripts/context/compact-log.ts:396-426; scripts/context/compact-log.test.ts (all tests call `main`)
**Issue**: The resolve hook, `process.exitCode` and the `import.meta.main` block have no test, although 「終了コード 1 で終わる」 is a `_Done when:_` clause and the hook is what lets the command start at all.
**Evidence**: Tests import `main` through Vitest, which resolves extensionless imports itself. An ai-core source that Node cannot strip (an `enum`, a parameter property) or import would also pass the gate and break the command. `scripts/seed-samples.ts` has the same gap, so this follows existing practice.
**Confidence**: high
**Proof**: Run. Two mutations survived all 51 tests: dropping `resolveExtensionlessImports()` and dropping the assignment to `process.exitCode`. In plain Node, the first makes every call fail with 「予期しないエラーが起きました（Error）。」. As shipped, the path works.
**Fix**: Add one test that spawns `process.execPath` with the script in `mock` mode, once for a valid short log (exit code 0) and once for an invalid argument (exit code 1). Each takes about 1 s and needs no network. The recorded manual run in 22.3 shows it only once.

### [MEDIUM] The summarizer's context length is fixed in the script instead of in ai-core

**Location**: scripts/context/compact-log.ts:179-203 (`withRuntimeOptions`), :336
**Issue**: The behavior is right, but the workaround for a gap in `createModelSummarizer` sits in a CLI, so the next caller has the same silent truncation.
**Evidence**: Plan C20: 「Owns: 引数の検証と、ai-core / eval-suite の関数の呼び出しだけ」 and 「Does NOT own: ロジック（すべて ai-core / eval-suite）」. The script's comment names the gap: "The summarizer takes no request options, so the context length is added to its model here." `createModelSummarizer(model)` passes no `providerOptions` to `generateValidated`, which accepts them. `safety/agent.ts` also takes a summarizer from its caller and would need the same wrapper. The merge is shallow too: it would replace any other `ollama` option in the call; none is sent today.
**Confidence**: high for the layer, medium for the severity
**Proof**: Read; the mutation that removes the wrapper is killed by the test of `num_ctx`.
**Fix**: Let `createModelSummarizer` take the catalog entry or `providerOptions` and pass `ollamaRuntimeOptions(entry)` on, then delete the wrapper. This needs `context/compaction.ts` in the boundary and a line in plan C2, so it is a separate task.

### [LOW] Some forms of `OLLAMA_BASE_URL` still print their credentials

**Location**: scripts/context/compact-log.ts:119-122 (`withoutUrlCredentials`)
**Issue**: The mask covers only `//…@` without a space or slash, but the configuration accepts other URLs that carry a secret.
**Evidence**: `text.replace(/\/\/[^/\s]*@/gu, "//***@")`; the env schema is `z.string().url()`, and `OllamaUnavailableError` puts the raw URL in its message.
**Confidence**: high
**Proof**: Run in `local` mode against a closed port, with fake values. Printed in full: `http://admin:changeme one@127.0.0.1:1` (a space in the password), `http://127.0.0.1:1/?token=changeme-tok` and `http:admin:changeme-d@127.0.0.1:1`. The usual form and a password with `@` were masked. The text goes only to the terminal of the person who set the variable, and these forms are rare.
**Fix**: Build the message in `ollamaMessage` from the parsed URL's `origin`, which drops user, password and query for every caller, including the web app. Until then, the script's mask can stay as a second layer.

### [LOW] The `mock` replies are inline in the script, not in `fixtures/scenarios/`

**Location**: scripts/context/compact-log.ts:67-91 (`MOCK_SCENARIOS`)
**Issue**: This departs from the steering rule on where `mock` replies live.
**Evidence**: `structure.md`, "Where Things Go": 「`mock` の応答 → `packages/ai-core/fixtures/`（`scenarios/`、…）」. The task's boundary lists only the two script files, so the worker could not follow it. The replies never call a tool, so `--memory state` or `semantic` in `mock` opens the database and registers the tools but does not use them; the output says that replies are fixed, not this.
**Confidence**: high
**Proof**: Read; the `mock` run listed `short-term, semantic, state` and retained only the fixed values.
**Fix**: Move them to `fixtures/scenarios/m4-1.ts` in a follow-up, or record the exception in `structure.md`.

### [LOW] A traced run is split into unrelated traces without a stop reason

**Location**: scripts/context/compact-log.ts:331-347, 370-375
**Issue**: `startTracing` is called, but nothing groups the turns and compactions of one command, and no span carries the stop reason, steps or run ID.
**Evidence**: The script does not use `withRunSpan`, and `runConversation` accepts no observer. Requirement 5.3 wants one agent run in one trace. Each turn is its own agent run and has its own trace, so the requirement is arguably met, and task 22.1 asks only for `startTracing`.
**Confidence**: high for the behavior, low that it must change
**Proof**: Run with a loopback OTLP receiver: one command with 6 turns gave 33 spans in 11 traces, with no `langfuse.session.id` and no `agent.run.*` attribute.
**Fix**: Wrap the `runConversation` call in `withRunSpan("context.compact", { runId }, …)`. A stop reason per turn would need an observer option in `runConversation`.

### [LOW] An error while closing the database hides the real cause

**Location**: scripts/context/compact-log.ts:359-361
**Issue**: `close()` in `finally` replaces the error of the run when it throws too.
**Evidence**: `} finally { await database?.close(); }`. `scripts/seed-samples.ts` has the same shape.
**Confidence**: high
**Proof**: Run. The turn failed with the provider's error and `close` threw a `RangeError`; stderr showed only 「予期しないエラーが起きました（RangeError）。」 instead of 「会話の 1 ターン目の実行に失敗しました。」. The exit code was still 1.
**Fix**: When the run has already failed, keep its error and ignore the one from `close`.

### [LOW] Four behaviors of the script have no test that fails without them

**Location**: scripts/context/compact-log.ts:318, 323, 343, 379
**Issue**: Beyond the `_Prove:_` list, which is fully covered, some lines can be broken with the tests green.
**Evidence**: Surviving mutations: requiring no `tools` capability, requiring no `structuredOutput` capability, replacing the configured `maxDurationMs` and `maxTotalTokens` with 1e9, and dropping `printable` on stderr. The limits matter most: the constitution makes them mandatory. `AGENT_MAX_STEPS` is covered by the step-limit test.
**Confidence**: high
**Proof**: Run. 21 mutations: 14 killed, 7 survived (these four, the two of the start-up finding, and a renamed scope, which is harmless by itself).
**Fix**: Add a test in which `AGENT_MAX_TOTAL_TOKENS` ends a turn with `token-budget`, and one for a model without the `tools` capability. No message was found that brings a control character to stderr, so `printable` there is a second layer and needs no test.

## Test integrity

No false-green pattern was found: no skipped or empty test, no swallowed exception, no empty table. Expected ratios are computed from the printed token counts and the definition in the plan, not copied from output. The refusal cases also check that stdout is empty and that the database was not opened. All 51 tests passed on the copy of the commit.

## Verdict

APPROVE_WITH_NOTES

The command does what task 22.1 asks, and nothing found blocks it. The shared memory scope needs the learner's decision before the command is used for hands-on work in `local`, and the process-level test is best added before or with 22.3, which wires the command into mise.

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: notes from one log reach the run of another | stands; needs the user's decision | `MEMORY_SCOPE` is a constant passed to every run (read). The reviewer reproduced the effect. |
| MEDIUM: no automated check starts the command as a process | stands; follow-up | The proposed test is refused by the `no-dynamic-eval` rule (`node:child_process`), so it needs another place. The worker checked real processes by hand. |
| MEDIUM: the summarizer's context length is set in the script | stands; follow-up | `withRuntimeOptions` in the script; the home is `createModelSummarizer`, outside the boundary. |
| LOW (5) | follow-ups | Not reproduced one by one. |

Verdict after adjudication: APPROVE_WITH_NOTES.

Later the same day the user decided that notes are kept per conversation log. The scope now comes from a hash of the conversation, and a test runs two logs on one database.

Later the same day the user asked for the two remaining MEDIUM findings to be fixed (the process check and the summarizer's context length). Both are resolved; see `-f-fix.md`.
