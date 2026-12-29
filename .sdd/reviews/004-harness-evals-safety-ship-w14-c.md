HEAD: 5959179

codex unavailable: provider error page. This is the fallback review by a Claude subagent, so it is a same-family review.

Target: `git diff 71ea690..5959179` (task 22.2): `scripts/harness/run.ts`, `run.test.ts`, `packages/ai-core/src/sandbox/docker/local.ts`, `local.test.ts`. No other file changed and no dependency was added.

## What was run

- On an unmodified scratch copy: `run.test.ts` (54 passed), `src/sandbox` and `src/harness` of ai-core (1,024 passed), `tsc` for the root and for ai-core (clean), and the rules `sandbox-import-scope`, `no-dynamic-eval` and `no-sensitive-logging` (no violation).
- The CLI as a real process in bare Node 26.15.1, 37 runs, against a Docker Engine stand-in on a unix socket and a loopback Ollama stand-in. The engine kept files in memory and gave canned answers to `git`, `sha256sum` and `node --test`; it ran no command.
- 25 mutations, applied in memory by a Vite plugin. One did not apply and one hit a coverage-directory lock, so 23 count.

Limits of this evidence:

- A first version of the engine stand-in, which would have run the scripted commands on the host and used `rm -r -f`, was refused by the permission check and was not run. The in-memory version replaced it.
- The reviewer hook refused to write probe files, so all probes were inline Node programs. No file was edited, in the copy or in the worktree.
- Not run: real Docker, a real model, the full gate, and the command through `mise run` in a terminal. The task does not exist yet.

## Risk trigger, answered

| Question | Answer |
|---|---|
| Boundary widened | The two extra files hold only the new factory, the shared check and their tests. |
| One-shot provider unchanged? | Yes. Same condition, same error code, same sentence, refused before an engine is built, same parameters passed on. The sentence itself has no test (last LOW). |
| Exit codes against spec and plan | Nothing contradicts them. 130 for `aborted` matches the shell, 1 for `unrecorded` is right because the export cannot be trusted. `max-sessions` = 0 is defensible but undecided (LOW). |
| Secrets, provider text, requirement text | Not printed. A provider error (HTTP 400) and a broken body, both with marker text, gave only `AI_APICallError`. Neither the model's text nor the requirements appeared in any run. Exception: rare forms of `OLLAMA_BASE_URL` (LOW, prior). |
| Terminal escape sequences | None reached stdout or stderr. Tried: model text, provider errors, keys and IDs of the feature list, `AI_MODEL_CHAT`. |
| Ctrl-C | See the next table. |
| Containers always removed? | On success, failure and one Ctrl-C, yes, both containers. Not after SIGTERM, SIGHUP, or a second signal that comes too early (LOW). A failed removal is reported with its ID. |
| Listener always removed? | Yes. Dropping the removal fails 3 tests. |
| Full module graph in bare Node | Loads. A full run (Initializer, two sessions, check container, export) ended with code 0 in 0.6 s and the process ended by itself. |
| Model purpose and limits | `chat` with `tools`, as in the other agent routes. `config.agent`, `maxSessions` and `verifyTimeoutMs` are passed on; `num_ctx: 32768` reached every request. |
| `_Prove:_` claims | All eight are killed. |

| Ctrl-C at | Result |
|---|---|
| Docker probe, model resolution (no listener yet) | Ends by SIGINT, nothing created |
| Container creation | 130, container removed |
| Model call | 130, removed |
| Check in the second container | 130, both removed, nothing exported |
| After the export | 0, `all-passed`, but says it is stopping (LOW) |
| Tracing shutdown with a collector that never answers | Shutdown takes about 10 s; a Ctrl-C ends it at once, containers already gone |
| Twice at the same moment | Delivered once: 130, removed |
| Twice, 1 ms apart | Ends by SIGINT, container left |
| Twice, 3 ms or more apart, during a model call | Container removed |
| Output pipes closed first (as with `\| tee`) | 130, removed |

## Critique

### [MEDIUM] With `AI_RECORD=1` the run writes files into the platform's repository
**Location**: scripts/harness/run.ts:289
**Issue**: The gateway gets the configuration unchanged, so with recording on, every model answer of the harness is written to `packages/ai-core/fixtures/cassettes/llm/`, outside the export directory.
**Evidence**: `const gateway = createModelGateway({ config, ... })`. `withRecording` in `models/gateway.ts` wraps the model when `config.recording` is set. Requirement 2.9: 「ハーネスがコンテナ外に書き込む先を、学習者が指定したエクスポート先ディレクトリだけに限定し」. Plan C14: 「ホストへの書き込み: エクスポート先の 1 ファイルだけ（2.9）」. `AI_RECORD` is in `.env.example`, and the command's header loads `.env.local`. The files are not git-ignored.
**Confidence**: high. MEDIUM because the learner has to have set the variable, and the location is fixed.
**Proof**: ran. One run of two sessions with `AI_RECORD=1` ended with code 0 and left 6 new files there, containing the model's text and tool calls.
**Fix**: The code must change; the spec stands. Refuse the run with a sentence when `config.recording` is true, before Docker is probed, or pass the gateway a configuration with recording off. Add a test for it.

### [MEDIUM] No automated check starts this command as a process
**Location**: scripts/harness/run.ts:399-407; `check:cli-start` in mise.toml
**Issue**: The start-up block has no test, and the stage added for the sibling command starts only `context:compact`.
**Evidence**: All tests call `main` through Vitest, which resolves the imports itself. (prior: the same finding on 22.1 was MEDIUM and was fixed with `check:cli-start`; its re-review said `harness:run` will need the same.) The `_Done when:_` of 22.3, which owns `mise.toml`, does not mention it, so it can get lost.
**Confidence**: high. The path works today.
**Proof**: ran. Removing the call of `resolveExtensionlessImports()` leaves all 54 tests green, although no import would then resolve in bare Node.
**Fix**: In 22.3, add two runs to `check:cli-start`: an invalid argument (code 1 and its reason), and valid arguments with no Docker (code 1 and the guidance). `DOCKER_HOST` alone does not guarantee the second, because the probe also tries the default sockets. Neither run loads `models/` or `docker/local.ts`; importing those two as well would cover the rest.

### [LOW] A second signal that comes too early leaves the container
**Location**: scripts/harness/run.ts:316
**Issue**: After the first Ctrl-C no listener is left, so a second one ends the process even if the removal has not been requested yet.
**Evidence**: `interrupts.once("SIGINT", interrupt);`. The comment and the printed text describe this as the way out, and name `sandbox:clean`.
**Confidence**: high on the behaviour; low on how often it happens. It matters if a wrapper forwards SIGINT that the terminal has already sent to the whole process group. Whether `mise run` does so was not checked.
**Proof**: ran. 1 ms apart during a model call: 1 container left. 100 ms apart while Docker was still creating the container: 1 left. 3, 10, 30 and 100 ms apart during a model call: none left.
**Fix**: Ignore further signals for a short time (about 500 ms) after the first. In 22.3, press Ctrl-C once in a real terminal under `mise run harness:run` and record the result.

### [LOW] Closing the terminal or a `kill` leaves the container running
**Location**: scripts/harness/run.ts:316
**Issue**: Only SIGINT is handled. SIGHUP and SIGTERM end the process with the container still there, and nothing is printed. The container's time limit is kept by the host process, so it does not end by itself.
**Evidence**: the workspace runs `sleep infinity`, and its lifetime is `clock.timeoutSignal(...)` in the host process.
**Confidence**: high on the behaviour; low that it must change, since the task asks only for Ctrl-C.
**Proof**: ran. One container was left after each of the two signals.
**Fix**: Connect SIGTERM and SIGHUP to the same abort, or name `sandbox:clean` for this case in module 4-2.

### [LOW] Ctrl-C after the export says the run is stopping, but it ends as `all-passed` with code 0
**Location**: scripts/harness/run.ts:311-315
**Issue**: Between the export and the removal of the container the listener is still active, so the learner reads 「中断しています」 and then a normal result.
**Evidence**: `runHarness` checks the signal for the last time before `writeExport`.
**Confidence**: high. The result itself is true: the bundle is complete.
**Proof**: ran, with a slow container removal.
**Fix**: After the `exported` event, print that the export is done and only the cleanup remains, or accept it.

### [LOW] The exit codes are not written down, and 0 also means "features are still open"
**Location**: scripts/harness/run.ts:103-110
**Issue**: `harness:run ... && next-step` goes on when the session limit ended the run with nothing passing. Neither the header, the usage text nor the plan's CLI table lists the codes. With `unrecorded`, the output says 「すべての機能が合格しました（all-passed）」 and the code is 1, without saying that the two belong together.
**Evidence**: `"max-sessions": 0`. Requirement 2.8 treats both ends as normal, so 0 does not contradict it. The user story of Requirement 2 is about not declaring unfinished work done.
**Confidence**: high on the behaviour; undecided who must change.
**Proof**: ran. 0 of 2 features passed: code 0. An export without the host's `feature_list.json`: `all-passed`, code 1.
**Fix**: Ask the learner whether `max-sessions` gets its own code (for example 2). Either way list the codes in the header and in the plan's table, and say on the `unrecorded` line that the export cannot be trusted.

### [LOW] In `mock` mode the command creates a container and then fails without telling what to do
**Location**: scripts/harness/run.ts:287-295
**Issue**: No `mock` replies exist for the harness, but this shows only after Docker has been probed and a container created.
**Evidence**: stderr was 「harness:run に失敗しました。モック応答が見つかりませんでした。」. The sibling command brings its own replies. Task 22.3 records a `mock` run of each command.
**Confidence**: high
**Proof**: ran. One container created and removed, code 1.
**Fix**: Refuse `mock` before the probe, with a sentence that names `AI_RUN_MODE=local` or `live`. The tests of `main` use `mock` by default and would need `local`.

### [LOW] Some failures give no usable hint
**Location**: scripts/harness/run.ts:363-375
**Issue**: Every model failure in a run is 「予期しないエラーが起きました（AI_APICallError）」, also a refused key or a stopped Ollama. Other harness errors are printed in English although the comment says only the export refusals are.
**Evidence**: `VerificationScriptError` is a `PlatformError` with the message "The verification test could not be restored in the workspace.", and `describe` prints `error.message`. The guarded agent already classifies an `APICallError` as `provider-unavailable`.
**Confidence**: high for the first part (ran); high for the second (read, not run).
**Proof**: see above.
**Fix**: Give `AI_APICallError` a fixed sentence (check the provider, its key and its logs), and map `VerificationScriptError` to a Japanese one.

### [LOW] Two Docker messages send the learner to the wrong task
**Location**: scripts/harness/run.ts:278-285; packages/ai-core/src/sandbox/docker/engine.ts (`createContainer`)
**Issue**: A malformed `HARNESS_IMAGE` is reported as a missing image to be built. If the image disappears between the probe and the creation, the engine's text names `mise run sandbox:build`, which builds the other image.
**Evidence**: the probe turns the name error into `false` with `.catch(() => false)`; the 404 text is 「サンドボックスの画像が見つかりません。`mise run sandbox:build` で作成してください。」.
**Confidence**: high. Both texts are older than this diff, which is the first command to show them for the harness image.
**Proof**: ran for `HARNESS_IMAGE="bad name"`; read for the 404.
**Fix**: Follow-up in `engine.ts` and `probe.ts`, outside this boundary.

### [LOW] Some forms of `OLLAMA_BASE_URL` still print their credentials (prior: follow-up)
**Location**: scripts/harness/run.ts:138-140
**Issue**: The mask copied from `compact-log.ts` has the gap already reported for 22.1.
**Evidence**: `text.replace(/\/\/[^/\s]*@/gu, "//***@")`
**Confidence**: high
**Proof**: ran, with fake values. A password with a space, `?token=...` and `http:user:pass@host` were printed in full; the usual form was masked.
**Fix**: As before: build the text in `ollamaMessage` from the URL's `origin`, which fixes both commands.

### [LOW] Several settings can be broken with the tests green
**Location**: scripts/harness/run.test.ts; packages/ai-core/src/sandbox/docker/local.test.ts:67
**Issue**: Beyond the `_Prove:_` list, these mutations survived.
**Evidence**: replacing `maxTotalTokens` and `maxDurationMs` with 1e9; handing the provider another environment than the probed one (a real run would then always be refused); purpose `structured` instead of `chat`; no `tools` requirement; no clock for the provider; no `printable` on events, warnings or errors; the one-shot provider's sentence naming the harness image. The limits matter most, because the constitution makes them mandatory; the same gap was reported for 22.1.
**Confidence**: high
**Proof**: ran.
**Fix**: Compare `params.limits.session` with all four configured limits, assert the `environment` given to `createProvider`, and assert the sentence of the one-shot provider. The `printable` calls are a second layer: no input was found that needs them there. Dropping the file size check also survived, but the text length check gives the same answer.

## Test integrity

No skipped, empty or tautological test was found. The one conditional skip (a file root cannot be refused) has a true reason. The end-to-end tests run the real `runHarness` on the fake workspace, and the refusal tests also check that neither the probe nor the harness ran. The edits to the existing `local.test.ts` only move its table of cases into a constant; no expectation changed.

## Verdict
REQUEST_CHANGES

The command does what task 22.2 asks, and the interrupt handling held wherever a person can press Ctrl-C once. The recording finding breaks requirement 2.9, which this task lists, and is a few lines to fix. The start-up check belongs to 22.3 and should be written into that task now. The LOW findings can be follow-ups; the exit code for `max-sessions` needs the learner's decision.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: with `AI_RECORD=1` the run writes into this repository | stands, fixed | By reading, then a failing test. The run is refused in `95238e5`; see `-c-fix.md`. |
| MEDIUM: no automated check starts this command as a process | stands; handed to task 22.3 | `check:cli-start` starts only `context:compact`, and `mise.toml` belongs to 22.3. |
| LOW: the exit code of `max-sessions` | needs the user's decision | Neither spec nor plan defines it. |
| LOW: settings that can be broken with the tests green | partly fixed | The token and time limits are asserted now. |
| LOW (7) | follow-ups | Not reproduced one by one. |

Verdict after adjudication: closed by the re-review, see `-c-fix.md`.
