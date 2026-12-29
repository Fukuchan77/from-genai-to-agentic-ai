HEAD: 368e853094e53573bf33f573ee22a6a0d7c71f30 (plus the uncommitted fix)
codex unavailable: provider error. This is the fallback review by a Claude subagent, so it is a same-family review.

Scope: the uncommitted diff only (`git diff HEAD`, identical to the saved `w13-f.patch`). It answers two MEDIUM findings of `004-harness-evals-safety-ship-w13-d.md`. Experiments ran on a copy in the session scratchpad with its own cloned `node_modules`; no tracked file of the checkout changed.

What was run:

- `mise run check:cli-start` in the checkout: exit code 0. The same script text under `sh -e`, `dash -e`, `bash -e`, `dash` without `-e`, and `LC_ALL=C dash -e`: all pass.
- 13 mutations of the command and of the package sources against the script, plus an unchanged control; 15 runs with different environment variables.
- `compaction.test.ts` and `context/index.test.ts` (74 passed), `compact-log.test.ts` (52 passed), `tsc` for the root and for `ai-core` (clean).
- 2 mutations of `createModelSummarizer`, and the old `compaction.test.ts` against the new source.

Not run: the full gate (the author's result is taken as given), a real Linux runner, a real Ollama.

## Earlier findings

| Finding | Closed? | Evidence |
|---------|---------|----------|
| 1. MEDIUM: no automated check starts the command as a process | **Closed** | `check:cli-start` is a stage of `gate`, which CI runs. It goes red when the resolve hook is removed, when `/index.ts` is dropped from it, when the `process.exitCode` assignment is removed or forced to 0, when the `import.meta.main` block does not run, when `argv` or `env` is passed wrongly, and when Node cannot strip a package source (an `enum` in five different ai-core files). |
| 2. MEDIUM: the summarizer's context length is set in the script | **Closed** | `createModelSummarizer(model, entry)` spreads `ollamaRuntimeOptions(entry)` into `generateValidated`, which passes `providerOptions` to every attempt. `entry` is required, so a caller cannot forget it. The wrapper is gone, and the unchanged script test for `num_ctx` still passes. Dropping the spread fails one test in each of the two files; sending `num_ctx` for every provider fails the new negative test. |

## The other questions

| Question | Answer |
|----------|--------|
| Can `check:cli-start` pass without running anything? | No way was found. The first run needs exit code 0 and the resolved model ID in the output; a command that does nothing exits with 0 but is refused for the missing text. The second needs exit code 1 and the reason, so a crash does not count. |
| Shell differences, macOS and Linux | None found. Only POSIX constructs, and `dash` (the `sh` of the Ubuntu runner) passes. The Japanese pattern matches under `LC_ALL=C`. |
| Temporary files | Removed after success and after failure. A `TMPDIR` with a space works. |
| `.env.local` | Not loaded: the task starts `node` without `--env-file`, unlike `context:compact` for the learner. |
| Shell variables | Inherited, and some break the check. See the first finding. |
| Do the edits to existing tests only adapt the signature? | Yes. Six existing calls gained `MOCK_ENTRY`; no expectation changed. The two other additions are new tests. The expected value comes from the catalog's `contextWindow`, not from observed output. |
| Is a caller of `createModelSummarizer` missed? | No. `compact-log.ts` is the only caller outside tests, and both type checks are clean. `safety/agent.ts` and `agent-memory.ts` take a ready `CompactionSummarizer` and do not build one. |
| Boundary and dependencies | Every changed file is in the declared boundary. No dependency was added. No added line outside `specs/` points at a spec. |

## Critique

### [LOW] A model chosen in the shell for `local` turns the gate red
**Location**: mise.toml:236 (`env` of `check:cli-start`)
**Issue**: The task fixes `AI_RUN_MODE` and `TRACE_ENABLED` but inherits every other variable that the command reads, so a valid setting for `local` use fails the check on an unchanged commit.
**Evidence**: `env = { AI_RUN_MODE = "mock", TRACE_ENABLED = "false" }`. The Vitest suites pass their own environment to `main`. The constitution asks for a deterministic gate in `mock` mode (principle 3).
**Confidence**: high for the behavior. LOW because the failure is loud, names the cause, does not reach CI, and needs an exported variable (`.env.local` is not read).
**Proof**: Run in the checkout. `AI_MODEL_CHAT=granite4.2:latest mise run check:cli-start` fails with 「モデル granite4.2:latest は実行モード mock では使えません」, and `AI_RECORD=1` fails with 「mock モードでは録画を有効にできません」. Malformed values of `AGENT_MAX_STEPS`, `CONTEXT_COMPACTION_RATIO`, `OLLAMA_BASE_URL` and `TRACE_EXPORTER_URL` fail too. With that `AI_MODEL_CHAT` alone, `lib/server` of `web` passes; with both variables, `compact-log.test.ts` and `src/config`, `src/models`, `src/context` of ai-core pass. The gate was not fully independent of the shell before: one existing `web` test (`platform.test.ts`, "does not keep a client when the platform could not be built") fails when Vitest is started directly with `AI_RECORD=1`, though `turbo.json` does not list that variable.
**Fix**: Start both runs with a clean environment: `env -i PATH="$PATH" HOME="$HOME" AI_RUN_MODE=mock TRACE_ENABLED=false node …`. Tried on the copy: it passes with both variables set.

### [LOW] The check does not notice when the reason moves from stderr to stdout
**Location**: mise.toml:243, :251 (`> "$work_dir/output" 2>&1`)
**Issue**: Both streams go to one file, so the wiring of `stderr` in the start-up block is still untested.
**Evidence**: The start-up block is `stderr: (line) => console.error(line)`. The Vitest tests replace both functions, so they cannot see it either.
**Confidence**: high
**Proof**: Run. Changing it to `console.log(line)` was the only one of 13 mutations that survived.
**Fix**: Write stderr of the refused run to its own file, search the reason there, and print both files on failure.

### [LOW] The other command with the same start-up code is still unchecked
**Location**: mise.toml:234, scripts/seed-samples.ts:15, :100
**Issue**: `seed-samples.ts` has its own copy of the resolve hook and sets `process.exitCode`, but `check:cli-start` starts only `context:compact`, while the README describes the stage in general terms.
**Evidence**: README: 「`check:cli-start`（CLIの起動検査）」. AGENTS.md and module 1-1 do name `context:compact`. The earlier finding mentioned the script as existing practice and did not ask for it, so this does not reopen it.
**Confidence**: high for the gap, low that it must change now
**Proof**: Read; `grep` for `registerHooks` lists the two scripts.
**Fix**: Add a run of `seed-samples.ts` in `mock` mode when the next command is added to the check (`harness:run` will need the same), or name `context:compact` in the README.

### [LOW] The follow-up list still shows both findings as open
**Location**: specs/004-harness-evals-safety/pdca/do.md:62, :152
**Issue**: The record contradicts the code after this change.
**Evidence**: Line 62: 「コマンドをプロセスとして起動する自動テストがない（…）。要約の `num_ctx` を `createModelSummarizer` でなく CLI が渡している。」 Line 152: 「`createModelSummarizer` は `num_ctx` を送らないので、…」. The items above line 62 that were fixed the same day are marked as fixed.
**Confidence**: high
**Proof**: Read.
**Fix**: Mark the item as fixed when the change is committed. `do.md` is a log, so line 152 can stay as history.

## Outside this diff

### [LOW] Module 1-1 gives an old number of repository rules
**Location**: docs/modules/1-1-dev-environment.md:31
**Issue**: The table that gained the new row says 「11 規則」, while AGENTS.md and `tech.md` say thirteen.
**Evidence**: 「リポジトリの規則（11 規則。例: …）」
**Confidence**: medium (the documents were compared; the rules were not counted)
**Proof**: Read.
**Fix**: Correct the number, or drop it.

## Verdict

APPROVE_WITH_NOTES

Both findings are closed, and the tests and the new stage fail when the fixed behavior is removed. Nothing found blocks the commit. The clean environment for `check:cli-start` is a one-line change and is worth making with it.

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW: a model chosen in the shell turns the gate red | stands, fixed | Reproduced with `AI_RECORD=1`. Both runs now start with `env -i`; the check passes with `AI_RECORD=1` and `AI_MODEL_CHAT` set. |
| LOW: the reason may move from stderr to stdout unnoticed | stands, fixed | The reason is searched in stderr only. Changing `console.error` to `console.log` now fails the check. |
| LOW: `seed-samples.ts` is still unchecked | follow-up | Outside the finding. The README now names `context:compact`. |
| LOW: the follow-up list shows both findings as open | stands, fixed | `pdca/do.md` marks the item as fixed. |
| LOW (outside): module 1-1 says 11 repository rules | follow-up | Older than this diff; `mise.toml` lists 13. |

The three edits after the review were not reviewed again; the gate passed with them (exit code 0).

Verdict after adjudication: APPROVE_WITH_NOTES. Both MEDIUM findings of `-d.md` are closed.
