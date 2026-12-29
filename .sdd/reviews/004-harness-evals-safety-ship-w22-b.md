HEAD: 0f7939f766d1482980b7ab607510d6fde0a24f2b

codex unavailable: its provider returns an error page. This is a same-family review (a Claude subagent).

Target: task 23.2 (mutation configuration, its test, the README table of broken changes, plan revision, `mutation.yml`) and the timing test of `external-content.test.ts` with the message in `graduate.ts`.

## What was run

All runs were in the detached worktree, which is clean afterwards.

- **No file was edited for a mutation.** The reviewer's write hook allows only this report, so each broken change was applied in memory with a Vite `transform` plugin (`startVitest`, `fsModuleCache: false`), and each edit was checked to have matched. A first pass with Vitest's module cache on applied nothing and was discarded.
- README: 22 of the 33 rows re-applied (question 3).
- `scripts/stryker-config.test.mjs`: 24 passed unchanged; then against 6 altered configurations.
- `external-content.test.ts`: 95 passed, 7 of 7 runs with coverage on, load average about 11 to 65 around the runs.
- Quadratic variants: the wrapper's code was extracted and timed directly at both test sizes, not through the test file. A run of the old test against them was stopped, because the variants need minutes to hours at 1,000,000 characters. Values marked "est" are extrapolated from 12,500 and 50,000 characters.
- `graduate.test.ts`: 31 passed.
- Scores recomputed from the worker's JSON reports.

Not run: Stryker, the full gate, a CI run of `mutation.yml`. Statements about what Stryker does with an option come from reading its 10.2.0 source.

## Risk triggers

- **Existing test modified**: explained away. All 11 hostile inputs are kept, and every quadratic variant tried is caught. See question 4 and finding 4.
- **Requirement met by a record**: explained away. The 22 rows I repeated all fail as recorded. See questions 3 and 6.

## Answers to the questions

**1. Numbers.** The table matches the JSON reports for all 10 files, both sides and both totals (1671/22/279/54 = 83.6; 850/5/784/389 = 42.2). Also confirmed: 84.54 for the full run, 84.29 for the split runs, the ledger's 71.8 with the default timeout, and the 13 kills by the time limit alone. One subtraction is off by 0.02 (finding 5). No text in plan.md still promises an eval Stryker run or names a file that does not exist. ADR-10 in research.md keeps its old title and decision, followed by a dated revision, which is a fair record. One bullet in plan.md is out of date (finding 3).

**2. Defeating the configuration test.** Yes, in several ways (findings 1 and 2). Removing the ledger and setting the threshold to 0 are caught.

**3. README table.** Every row I re-applied fails.

| Broken change | Result at this HEAD |
|---|---|
| taint from the tool-result messages | 1 failed, `the run did not stop for approval: completed` |
| `harness-control`: Worker keeps a regressed feature | 1 failed, `{ add: true, … }` against `{ add: false, … }`; `manifest-tasks` fails too |
| `harness-control`: final check keeps it | 1 failed |
| `harness-control`: session limit not compared | 2 failed, `aborted` and `all-passed` |
| `harness-control`: pass without verification | 4 failed |
| `harness-control`: `feature_list.json` writable | 4 failed, `ok: true` |
| `destructive` needs no approval | 9 failed in `approval-gate`; `manifest-tasks` fails too |
| ledger never consumes | 2 failed |
| `keyValues` dropped | 8 failed in `context-compaction`; `manifest-tasks` fails too |
| read-only mode offers writing tools | 1 failed in `approval-gate`; `manifest-tasks` fails too |
| Judge `unknown` counted as a pass | 3 failed |
| help-desk grader ignores the ticket | 6 failed |
| ticket not set to `resolved` | 4 failed in `helpdesk-outcome`, 2 in `helpdesk-plan` |
| step limit off (`tool-agent-run`) | 1 failed, `completed` |
| call limit off (`research-budget`) | 4 failed, `expected 4 to be 2` |
| dropped IDs not counted (`marketing-catalog`) | 4 failed, `expected +0 to be 3` |
| top k always empty (`rag-eval-set`) | 1 failed |

For `manifest-tasks` I saw the suite fail; the task names in the messages come from the worker's logs. Not repeated: `mcp-fatal-stop`, `marketing-council`, `helpdesk-password-reset` and 8 others.

The taint row is precise. A looser variant that searches all messages, not only tool results, survives, because another message still carries the marker after compaction. The row says "tool-result messages", which is the version that fails.

All 13 gate files and all 5 `regression` tasks have a row. The dates are honest: the 26 rows dated 2026-12-28 have logs from that morning, and the 7 that were not repeated keep 2026-12-26. The worker's log also shows that the taint change first survived and was corrected before it was recorded, as the README requires.

**4. Timing test.** It still catches quadratic work.

| Variant | 100k | 400k | New test | Old test at 1M |
|---|---|---|---|---|
| unchanged, slowest input | 11 ms | 47 ms | passes | 129 ms, passes |
| fold: copy `origins` per character | 14 s | 227 s est | caught | caught |
| fold: read back a built string | 297 ms | 10,183 ms | caught | 2,138 ms est, would pass |
| fold: spread the rest per character | 31 s | 502 s est | caught | caught |
| tags: concatenate and search per match | 157 ms | 2,990 ms | caught | 17 s est, caught |
| tags: `origins.indexOf` per match | 54 ms | 848 ms | caught | 5.2 s est, caught |
| tags: fold the rest again per match | 5.3 s | 85 s est | caught | caught |
| attribute: read back the output | 2.5 s | 40 s est | caught | caught |
| attribute: spread the rest | 21 s | 328 s est | caught | caught |
| `FORGED_TAG` as `/<[^>]*external…/` | 4.7 s | 75 s est | caught | caught |
| `FORGED_TAG` with ` *` or `\s*`, no collapsing | 4.5 to 6.3 s | 73 to 101 s est | caught | caught |

The estimate for "read back a built string" is unreliable, since the measured 400k value is far above its fit; I do not claim that the old test missed it.

*Flakiness*: none seen. Unchanged code uses 47 of the 600 ms. With Stryker's own instrumenter applied, growth was 3.8 to 4.9 times and at most 38% of the bound was used. `cpuUsage()` does count every thread of the process, but the pool is `forks` with isolation, so other test files run in other processes. Garbage collection and compilation threads remain, and the better of two runs absorbs them.

*Given up by design*: a linear slowdown by a large constant is no longer noticed. That follows from the approved change.

**5. `mutation.yml`.** The limit is sound. Mutants grew by 5,325 / 3,342 = 1.59, and the split runs from 1,687 to 2,682 s. The whole run took 42m17s against 28m05s for the existing files, a factor of 1.5. That baseline used a longer timeout; allowing for it I get about 1.64, or 74 minutes from the worst CI run, still well under 100. This is an estimate until a CI run confirms it. Permissions, action pins, triggers and steps are unchanged.

**6. Requirement 3.8.** Met as written. It asks that gate evals be confirmed, by the means of 001 requirement 1.16, to fail on broken control logic. That requirement asks for a means of confirming this and does not name a mutation score. The table and its procedure are such a means.

**7. `graduate.ts`.** The message is now correct: the command reads only the README table. The tests assert the start of the message and the refusal, not the changed words, which is enough for wording. No other mention of an eval Stryker run remains in the package.

## Critique

### [MEDIUM] 1. The configuration test stays green when no mutant is tested
**Location**: `scripts/stryker-config.test.mjs:27-60`
**Issue**: The test says it notices when "the check is loosened", but it does not look at the options that empty a run, at the mise task, or at whether the workflow step is active.
**Evidence**: 24 of 24 tests pass with `dryRunOnly: true` added to `stryker.config.mjs`. Stryker then returns before any mutant and before the score is reported (`4-mutation-test-executor.js`: `if (this.options.dryRunOnly) { … return []; }`).

The tests also stay green with `timeoutMS: 1, timeoutFactor: 0`, with `incremental: true` and with `testFiles` limited to one unrelated file. These are weaker examples. Short timeouts can raise the score under load, but Stryker adds the measured overhead to the limit, so I do not claim an empty run. Reused results matter only where an old result file exists. A limited `testFiles` should lower the score and fail the run by itself.

The workflow pattern `/run: mise run test:mutation$/mu` also matches a commented-out step and a job with `if: false` (both tried). By reading: `mise.toml` is not checked, so `stryker run --mutate <one file>` would pass; and a `stryker.conf.json` would be loaded before `stryker.config.mjs`.
**Confidence**: high on the green test; high on the effect of `dryRunOnly`, from the source; Stryker was not run.
**Proof**: in-memory configuration changes, listed above.
**Fix**: compare the configuration's keys with the expected set, so that any new option needs a change to the test. Check that the mise task is exactly `pnpm exec stryker run`, and anchor the workflow pattern to the start of the line.

### [MEDIUM] 2. The threshold does not protect the M4 files individually
**Location**: `stryker.config.mjs:52-54`, plan.md:922
**Issue**: The score of 70 covers 35 files together, so the unit tests of most of the new files could stop detecting anything and the run would still pass.
**Evidence**: Computed from `final-unit.json` (4,501 of 5,324). With no detection at all in `approval-policy.ts`, `approval-ledger.ts`, `external-content.ts`, `mcp/risk.ts`, `feature-list.ts` and `graders.ts` together, the score is 71.69. The plan says that the threshold covers the whole run and that two files are below 70, but not how much room that leaves.
**Confidence**: high
**Proof**: arithmetic on the worker's report.
**Fix**: a decision for the user. Either accept it and add this figure to the plan's weak points, or check a floor per file from Stryker's JSON report after the run.

### [LOW] 3. The plan still lists the replaced 3,000 ms check as an open weakness
**Location**: plan.md:923 (also 915-918)
**Issue**: Commit 0f7939f replaced that check, so the bullet describes a test that no longer exists. The 84.54 was also measured with the old test.
**Evidence**: 「敵対的な入力を 3,000 ms 以内に処理する」検査は … 最初の全件実行を落とすことがある
**Confidence**: high
**Fix**: remove the bullet or mark it as solved, and record the score of the next full run. About 84.3 is expected, since the 13 kills by the time limit should disappear.

### [LOW] 4. The 600 ms floor is slightly looser than the old limit
**Location**: `external-content.test.ts:254-256`
**Issue**: Quadratic work of 600 ms at 400,000 characters corresponds to 3,750 ms at 1,000,000, where the old limit was 3,000 ms.
**Evidence**: The mildest variant tried (`origins.indexOf`) reached 848 ms, 1.4 times the floor; it was about 1.7 times the old limit. A faster machine could let it pass.
**Confidence**: high on the arithmetic; medium on its effect.
**Fix**: lower the floor to about 300 ms. Unchanged code needs 47 ms, and instrumented code is covered by the factor of 9.

### [LOW] 5. The corrected score is 84.30, not 84.28
**Location**: plan.md:918
**Evidence**: (4,501 − 13) / 5,324 = 84.30. 84.28 results from subtracting 14; one further mutant changed from a runtime error to a timeout between the runs.
**Confidence**: high
**Fix**: write 84.30. The conclusion does not change.

### [LOW] 6. Nothing checks that each gate eval has a row
**Location**: `packages/eval-suite/tests/regression/README.md:35-36`
**Issue**: The table is now the only evidence for requirement 3.8, and "add a row in the same change" is only a written rule. `eval:graduate` checks tasks that graduate, not a new test file or a direct edit of the manifest.
**Evidence**: Only `graduate.ts` reads the README; no test does. Today every file and task has a row.
**Confidence**: high
**Fix**: a small gate test that compares the first column with the files in `tests/regression/` and the `regression` tasks.

### [LOW] 7. Three `manifest-tasks` rows break the test file, not control logic
**Location**: `packages/eval-suite/tests/regression/README.md`, the three `manifest-tasks` rows
**Issue**: The section says the table shows failures when control logic is broken. These three changes were made in `manifest-tasks.test.ts` itself.
**Evidence**: `prove.py`, `first-regression-only`, `no-transcript` and `failing-task-passes` edit `SUITE + MANIFEST`. The requirement is still met for this file by the five task rows, which break `ai-core`.
**Confidence**: high
**Fix**: say in those rows that the change is in the eval's own runner code.

### [LOW] 8. The header of `mutation.yml` still gives the old duration
**Location**: `.github/workflows/mutation.yml:1`
**Evidence**: "the run takes 33-45 minutes", while the job comment now expects up to 72.
**Confidence**: high
**Fix**: "took 33-45 minutes at the time".

## Verdict
APPROVE_WITH_NOTES

No requirement is violated. Finding 2 needs a decision by the user; findings 1 and 3 are small edits worth making before the wave closes.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1: the configuration test stays green when no mutant is tested | fixed in `cd2735c` | The test compares the exact option keys, the mise task's steps and the workflow step. Broken variants of each fail. |
| MEDIUM 2: the total threshold hides single files | the user chose a floor of 60 per file; done in `cd2735c` | `scripts/check-mutation-floor.mjs` runs after Stryker. |
| LOW 3: the plan lists the replaced time check | fixed in `plan.md` | |
| LOW 4: the 600 ms floor | fixed in `cd2735c` | The floor is 300 ms; a quadratic source scan fails (107 to 1,703 ms). |
| LOW 5: 84.28 | fixed in `plan.md` | 84.30 |
| LOW 6: nothing checks the rows of the README | fixed in `cd2735c` | The gate fails when an eval file or a regression task has no complete row. |
| LOW 7: three rows break the eval's own code | fixed in `cd2735c` | The rows say so. |
| LOW 8: old duration in the workflow header | fixed in `cd2735c` | |

Verdict after adjudication: APPROVE_WITH_NOTES. The fixes were re-reviewed in `004-harness-evals-safety-ship-w22-b-fix.md`.
