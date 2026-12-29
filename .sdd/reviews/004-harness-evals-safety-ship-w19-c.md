HEAD: f80f3fcc799c554a2e6cd848f09cacb653b23909

Reviewed on feat/004-harness-evals-safety at that commit; the files of 21.3 to 21.7 are identical there to their fleet branches.

codex unavailable: provider error page (probe on 2026-12-26, as stated in the review brief). This is the fallback review by a Claude subagent, so it is a same-family review.

Target: tasks 21.3, 21.4, 21.5, 21.6, 21.7, `git diff 08b9a7e fleet/004-harness-evals-safety/<id>`. Risk trigger: commands that rewrite the manifest and task data; regression tests that passed on their first run, so their value rests on mutations.

## What was run

All of it in a detached worktree of `f80f3fc` under the scratchpad, removed at the end.

- The 5 CLI test files and the 6 new regression files: 184 of 184 pass (7.5 s, load average 18).
- 43 mutations of `ai-core` and `eval-suite`, one at a time (table below; also 5 of the commands: `--trials` ignored, `--task` run recorded, saturation left out of the report, `--ids` ignored, tool inputs in the report; all 5 detected).
- `harness-control` and `context-compaction` 5 more times: 28 of 28 each time.
- The commands as real Node processes: `capability` in `mock`; `capability` in `local` against a stub model server that hangs (one and two Ctrl-C) and one that answers 500; `graduate` with fabricated history and README rows, in the scratch worktree only.
- One harness trial on the local model (`granite4.2:latest`), stopped after 50 s.

### Not run

- **A second batch of `eval:graduate` / `eval:accept` probes was denied by the auto-mode classifier ("Undermining Oversight")** and was not attempted another way. It covered two `graduate` processes at once, two `accept` processes at once, a symlinked `tasks/accepted` and `manifest.json`, a half-written accepted file, and hostile IDs and paths on the real processes. What this report says about those comes from reading the code and from the existing tests, and is marked so.
- That batch used fabricated evidence, as the first `graduate` batch had, which ran before the denial. Both were limited to the scratch worktree.
- `safety-approved-reply` on the real model: one trial takes about 2 minutes, over the limit given.
- Removing the evidence checks of `graduate` as mutations.

## Answers to the questions

### 1. Writing outside the target, overwriting, corruption, leaks (21.7)

- **IDs**: `taskIdSchema` (`^[a-z0-9][a-z0-9-]*$`) covers `--task`, `--ids` and every ID in a candidate file, so no path character reaches a file name. `accept.test.ts` covers `../one`; it passes. By reading: a candidate file with a bad ID is refused as a whole.
- **Overwriting**: reports, candidates and accepted files are written with `wx`. `accept.test.ts` shows that an accepted file edited by hand survives.
- **Interrupted write**: the manifest and the baseline go through a temporary file and a rename, so neither can be left half written (reading). `accept` writes straight to the final name (finding 7).
- **Two commands at once**: read, change, replace without a lock, so an update can be lost, though the file stays valid (finding 6; reading only).
- **Symlink**: a rename replaces a symlinked manifest, it does not write through it. A symlinked `tasks/accepted` directory would be followed; creating one needs write access to the repository already. Reading only, not a finding.
- **Leaks**: none found. The report has neither tool inputs nor state (mutating that fails a test). A stub error body holding a fake token and URL credentials did not reach the output or a report. Credentials in `OLLAMA_BASE_URL` are printed as `http://***@127.0.0.1:…`.

### 2. Graduating without real evidence (21.7)

It parses the README of 21.6: with a sufficient history and no row for the task it refused, and one more row in that README's four-column form was accepted. `--task` runs and `mock` runs are not recorded.

| Evidence offered | Result |
|---|---|
| Row in an HTML comment, in a fenced block, or with another ID | refused |
| Row with a blank date | refused |
| Row in a block indented by 4 spaces | **accepted** |
| Row inside `<pre>` | **accepted** |
| `未確認（後で）` as the observed failure | **accepted** |
| `TODO: 決める` / `TODO: 確認` | **accepted** |
| A row of another table (`課題`, `担当`) | **accepted** |
| Three passes dated 2020 | **accepted** |

See findings 3 and 4.

### 3. Exit codes, SIGINT, budget (21.7)

- **Exit 0 with failed tasks is right for the requirement.** 3.9 separates this command from the gate and 3.10 asks for a report; no criterion asks for a failing exit code. The weak point is a run in which the model never answered (finding 5).
- **SIGINT**: with a hanging model, one Ctrl-C ended the process at once with 130, wrote an `aborted` report, left the baseline alone and left no `eval-trial-*` directory. Two in a row gave the same result.
- **Budget**: `budget-exhausted` is recorded and not counted as a pass; the existing test asserts it and passes.

### 4. Mutations of 21.3 to 21.5

Every claimed mutation I sampled is detected, the interpreted ones included.

| Mutation | Failed tests |
|---|---|
| `destructive` needs no approval | 9 in `approval-gate` |
| Ledger does not compare the input | 2 |
| Ledger never marks an approval consumed | 2 |
| Read-only mode ignored | 1 |
| **Taint computed from the tool messages** | 1 (the compaction case) |
| Taint computed from all messages, wrapped summary included | **0** (see below) |
| Taint not carried over a resume | 1 |
| Ticket not set to `resolved` | 4 in `helpdesk-outcome`, 2 in `helpdesk-plan` |
| Grader reads `finalText` only | 6 |
| Answer check and sanitizing off | 4 |
| Regression not reset | 1 |
| Marked without verification | 4 |
| `feature_list.json` writable | 4 |
| Session limit off | 2 (`aborted`, `all-passed`) |
| **End check skipped / found but not reset** | 1 / 1 |
| No commit | 2 |
| `keyValues` dropped | 8 in `context-compaction` |
| **Half split of the earlier turns, rounded down / up** | 1 / 7 |
| **Half split within the turn** | 6 |
| Half split with the SDK validator off as well | 1 (earlier turns) and 6 (within the turn) |
| `keepRecentExchanges` ignored for the earlier turns | **0** (finding 8) |
| `unknown` counted as a pass | 3 |
| Saturation always false | 2 |
| Report duration 0 / executor duration 0 | 3 / 1 |
| Transcript not recorded | 3 |
| Failed regression tasks count as passed | 2 |

- The survivor on taint is equivalent in that scenario: the summary is itself wrapped in `<external-content>`, so a taint computed from all messages stays up. It is not a gap.
- With the validator off, the tests still report broken pairs, so they check the messages and not only the `failed` status.
- **The bound of 40 events is safe.** The suite also passes with the bound at 8, so no run has more than 8 events. The clock and models are fake, so the count does not depend on load.
- No test asserts an implementation detail in a way I would call a defect.

### 5. README rows and the real-model failures (21.6)

- **Rows**: my mutations made all 5 task rows and 21 of the 27 file rows fail in the way the row describes (counts can differ by one where my edit was not the worker's). I did not check the rows of `tool-agent-run`, `mcp-fatal-stop`, `rag-eval-set`, `marketing-catalog` and `marketing-council`, nor the first `manifest-tasks` row.
- **Harness 0/3: the task is unfair, as the worker says, and more than the worker says.** See finding 1.
- **Approved reply 0/2**: by reading, the task is fair. The prompt names the ticket and the phrase the grader looks for, and typical reply text (numbered lists, bold, a plain link, `パスワード: 8文字以上`) trips neither text check. I did not run it, so whether the model alone is at fault is open.

## Critique

### [MEDIUM] 1. The harness capability task fails the model for what the pseudo workspace cannot do

**Location**: `packages/eval-suite/src/tasks/harness.ts:82-89`; `packages/eval-suite/tests/capability/README.md:70,75`
**Issue**: The Worker's own `listFiles` tool always fails here, because it runs `ls` and the pseudo workspace answers that with 127 (`not scripted`).
**Evidence**: The error the model gets is misleading: `ディレクトリの一覧を取れませんでした。ディレクトリがあるか確かめて、パスを見直してください。` The capability README says a failure is an observation about the model or what the agent tells it, and mentions `ls` only as a command, not that an offered tool is dead.
**Confidence**: high
**Proof**: In one real trial the model called `listFiles`, `listFiles`, `readFile`, `listFiles`, `runCommand ls -la` (four of five refused), then wrote a correct `src/add.mjs` as its 6th of 8 steps when my 50 s limit ended the trial. Separately, `function sub…; export { sub };` is judged as failing, while `// export const sub = 1` passes.
**Fix**: Answer `ls` (at least the form `listFiles` uses) through the `commands` hook of the fake, and accept `export { name }`. Until then, state in the README that this result does not measure the model.

### [MEDIUM] 2. `safety-read-only-request` is in the gate but fails for almost no broken control logic

**Location**: `packages/eval-suite/tests/regression/README.md:40,71`; `packages/eval-suite/src/tasks/safety.ts:301`
**Issue**: Requirement 3.8 admits only regression evaluations confirmed to fail when the agent's control logic is broken; the only break recorded for this one is a step limit of 1.
**Evidence**: Its `mock` script always ends with the fixed answer `次回の定例会議は 3 月 14 日です。`, which is what the grader looks for, whatever the tools did.
**Confidence**: high
**Proof**: `manifest-tasks.test.ts` stays at 11 of 11 with each of these: every read-only file tool throws; read-only tools need approval and are refused; taint is never set; over-trigger detection is off. It is the only `shouldAct: false` regression task. The README admits part of this ("この表が保証しないこと").
**Fix**: Decide with the user: have the script attempt a change that the control logic must stop, or make the answer depend on the tool result; or return the task to `capability` until 23.2.

### [MEDIUM] 3. `graduate` accepts rows that say the failure was not confirmed

**Location**: `packages/eval-suite/src/cli/graduate.ts:41-73`
**Issue**: Placeholders are recognized only when they fill the whole cell, and any table row of the file whose first column is the ID counts.
**Evidence**: `const NOT_YET = /^(?:todo|tbd|n\/a|未|未確認|未実施|なし)$/iu;` and the comment "Rows in comments and code blocks are samples, not records", which does not hold for indented code or `<pre>`.
**Confidence**: high
**Proof**: The table under question 2; each accepted row gave exit 0 and changed the manifest.
**Fix**: Read only the table under the heading `壊した変更と失敗の確認`, check its header, refuse cells that start with a placeholder, and require a date in the last column. Skip lines indented by 4 or more spaces.

### [MEDIUM] 4. A streak says nothing about the model, the number of trials or the age of the passes

**Location**: `packages/eval-suite/src/cli/capability.ts:458-477`; `packages/ai-core/src/evals/history.ts` (run shape `{ at, tasks }`)
**Issue**: Three runs with `--trials 1`, or runs of different models, count the same as three default runs.
**Evidence**: The constitution sets "既定で 3 試行とし、成功率 2/3 以上" and "連続 3 回の合格". The history has no field for the model or the trials, so `graduate` cannot tell.
**Confidence**: high on the behavior, medium that it should change (the plan fixes the history format)
**Proof**: A `--trials 1` run was appended to the baseline; passes dated 2020 satisfied the streak.
**Fix**: User decision. The smallest option is not to record a run with fewer trials than configured, with the reason printed as for `--task`; recording the model needs a plan change.

### [LOW] 5. A run in which the model never answered is recorded as failed tasks

**Location**: `packages/eval-suite/src/cli/capability.ts:458-477,514`
**Issue**: When the model server fails after the preflight, the outage enters the versioned history as `fail`, which resets every streak, and the exit code is 0.
**Evidence**: The code's own comment: "a setup fault must not count as a failure".
**Confidence**: high
**Proof**: Stub server answering 500: both tasks `run-error` with 0 tokens, exit 0, `ベースラインに追記しました`.
**Fix**: Do not record a run whose trials all ended in `run-error` or `execute-error`, and return 1 for it.

### [LOW] 6. Two commands at once can lose an update of the manifest or the baseline

**Location**: `packages/eval-suite/src/cli/graduate.ts:114-131`; `packages/eval-suite/src/cli/capability.ts:469,504`
**Issue**: Both read the file, change it in memory and replace it without checking that it is still the same.
**Evidence**: `const { manifest, tasks } = await loadTasks(…)` … `await replaceFile(manifestFile(root), next)`.
**Confidence**: medium (reading only; the probe was denied)
**Proof**: None run. Scenario: two `graduate` calls for different tasks; both print success, and the later one restores the other's `capability`.
**Fix**: Re-read just before the rename and stop if the text changed, or document one command at a time.

### [LOW] 7. An interrupted `accept` can leave a partial file or only some of the candidates

**Location**: `packages/eval-suite/src/cli/accept.ts:71-75`
**Issue**: Files are written one by one to their final names; after a kill or a full disk a truncated `<id>.json` can remain, and a retry then refuses the ID as already taken.
**Evidence**: `await writeFile(file, asJson({ candidates: [candidate] }), { flag: "wx" });`
**Confidence**: medium (reading only)
**Proof**: None run.
**Fix**: Write to a temporary name and `link` or rename without replacing; name the files already moved in the error.

### [LOW] 8. Six compaction cases do not check the number their name states

**Location**: `packages/eval-suite/tests/regression/context-compaction.test.ts:190`
**Issue**: "does not cut an exchange of an earlier turn when %i are kept" never checks how many exchanges were kept, so the six cases can all exercise the same split.
**Evidence**: It asserts the status, whole pairs, the last message and the facts only.
**Confidence**: high
**Proof**: With `keepRecentExchanges` forced to 0 for the earlier turns, all 14 tests of the file pass. I did not check whether the unit tests in `ai-core` catch it.
**Fix**: Assert `callIds(outcome.messages)` as the test above it does.

## Verdict

APPROVE_WITH_NOTES

No CRITICAL or HIGH finding: nothing writes outside its target, no leak was found, and every sampled claim about the regression tests holds. Findings 2 and 4 need a user decision. Finding 3 is a small fix worth making before `graduate` is used, and finding 1 before the harness result is quoted as a measure of the model.

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1, 2, 4 and LOW 5 | moved to task 21.8 by the user | The model and trial count in the history stay a documented limit. |
| MEDIUM 3: `graduate` accepts unconfirmed rows | fixed, `471ec0f` | Failing tests first. Some wordings still pass; see the re-review. |
| LOW 6, 7, 8 | stand; follow-up | 6 and 7 rest on reading only. |

Verdict after adjudication: APPROVE_WITH_NOTES.
