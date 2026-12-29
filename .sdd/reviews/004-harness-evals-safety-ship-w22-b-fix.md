HEAD: cd2735c18150a7e568edd7bbe67e7cdbb39b9450

codex unavailable: its provider returns an error page. This is a same-family review (a Claude subagent).

Target: re-review, round 1, of the diff of commit cd2735c only, plus the uncommitted edits to `specs/004-harness-evals-safety/plan.md` that answer findings 3 and 5 of `004-harness-evals-safety-ship-w22-b.md`.

## What was run

The worktree was not edited and is clean. Altered files were copies in the scratchpad.

- `scripts/check-mutation-floor.test.mjs` and `scripts/stryker-config.test.mjs`: 58 passed.
- `external-content.test.ts`: 95 passed, 3 of 3 runs without coverage and 1 of 1 with coverage and its thresholds set to 0. With the default coverage thresholds a run of this one file exits 1 on the global coverage limit, which is expected for a single file.
- Biome on the four changed script and configuration files: clean.
- The floor script on the real report `final-unit.json`: exit 0. Its scores were compared with `mutation-testing-metrics`, the library Stryker uses.
- The mise task with a fake `pnpm`, under `sh`, `dash`, `bash`, `zsh` and through `mise run`.
- 31 altered copies of the configuration, the mise task, the workflow and the README, plus 3 added eval files, each against `stryker-config.test.mjs`.
- The turbo cache inputs of the root test task.

Not run: Stryker, the full gate, `mutation.yml` in CI. No Stryker run exists yet with this commit's reporter setting, floor check and timing test; only the parts were checked.

## Risk trigger

- **Existing test modified** (`external-content.test.ts`, `stryker-config.test.mjs`): explained away. The timing limit became stricter. The three checks removed from the configuration test (`mutator`, `ignoreStatic`, `ignorers`) are covered by the comparison of all option names.

## Answers to the questions

**1. The findings of the first report**

| Finding | State | Evidence |
|---|---|---|
| 1 configuration test | mostly resolved | `dryRunOnly`, timeouts, `incremental`, `testFiles`, a second configuration file, a commented step and `\|\| true` now fail. Some ways remain (new finding 1) |
| 2 floor per file | resolved | question 2 |
| 3 outdated bullet in plan.md | resolved, uncommitted | the bullet now says that the check was replaced and that no full run followed |
| 4 timing floor | resolved | 300 ms. The mildest variant, 848 ms, is now 2.8 times the floor, and unchanged code used 47 ms |
| 5 84.28 | resolved, uncommitted | 84.30 at plan.md:919 |
| 6 a row for each eval | resolved | removing a row or adding an eval file fails. The parser has gaps (new finding 2) |
| 7 `manifest-tasks` rows | resolved | all three rows name the eval's own runner part |
| 8 header of `mutation.yml` | resolved | "took 33-45 minutes then" |

The 71.69 added to plan.md is correct (recomputed: 71.694).

**2. The floor script**

| Report | Result |
|---|---|
| file at 59.99, missing file, no mutants, only runtime errors | fails |
| missing, not JSON, `null`, array, `mutants` not a list, `null` as a mutant | fails |
| 1 killed and 99 `RuntimeError`, `Ignored`, `Pending` or unknown status | **passes** (new finding 3) |
| an old report given by hand | passes; the script does not check the age. The mise task deletes the old report first |

The formula agrees with Stryker's. All 10 scores equal the library's on the real report, apart from the last floating-point digit. The lowest are `context/compaction.ts` at 65.85 and `context/disclosure.ts` at 69.29.

**3. The mise task.** Failures are passed on, and an old report cannot be read.

| Case, with a passing old report in place | Exit |
|---|---|
| Stryker passes, good report | 0 |
| Stryker fails | 1, the floor check does not run |
| one file at 0 | 1, the file is named |
| no report written (`--dryRunOnly`) | 1, `ENOENT` |

The result was the same in all four shells and through `mise run`. Arguments reach Stryker, including one with a space (checked in the four shells).

**4. The configuration test.** It still passes under some loosenings (finding 1), and a few harmless edits fail it with an unclear message (findings 2 and 4).

**5. New defects.** None that affects today's behaviour. The README check uses a second parser that disagrees with the one in `graduate.ts` (finding 2). The new test reads files of another package, but turbo counts them as inputs of the root test, so a cached result does not hide a change.

## Critique

### [LOW] 1. Some loosenings of the mise task and the workflow still pass the test
**Location**: `scripts/stryker-config.test.mjs:85-110`
**Issue**: The test looks for certain lines in the right order, so added lines and keys are not noticed.
**Evidence**: 47 of 47 tests pass with each of these changes:

| Change | Effect |
|---|---|
| `sources` and `outputs` added to the task | After a run that failed the floor, the next `mise run` printed `sources up-to-date, skipping` and exited 0 |
| `set +e` inside the function | Stryker's failure on the total was lost, exit 0 |
| `[ -n "$SKIP…" ] && return 0` before Stryker | skips both steps when set (by reading) |
| `- if: false` as the first key of the workflow step | the step never runs (by reading). The pattern `^\s+if:` does not match `- if:` |
| the `schedule` trigger removed | no weekly run, although the test's comment says "Weekly" |

The first is the most plausible, because caching is an obvious wish for a 42-minute task.

The values of `checkers`, `coverageAnalysis`, `testRunner` and `plugins` are not compared either. I did not find a value that raises the score unnoticed.
**Confidence**: high
**Proof**: altered copies; the first two were also run through `mise` with a fake `pnpm`.
**Fix**: compare the whole task block with the expected text, and compare the workflow's `on:` block and the step's lines in the same way. That is shorter than the present checks.

### [LOW] 2. The README check and `eval:graduate` read the same table differently
**Location**: `scripts/stryker-config.test.mjs:112-137`, `packages/eval-suite/src/cli/graduate.ts:43-75`
**Issue**: The new check splits rows on every `|` and accepts any text, while `graduate.ts` handles escaped pipes, backticks, comments and placeholders.
**Evidence**:
- Passes the gate although nothing was observed: `| mcp-fatal-stop | TODO | 未確認 | - |`, and a row inside an HTML comment.
- Fails the gate although the row is valid: a cell with `\|`, or the ID in backticks. The message is `expected [ 'ID', '---', …(17) ] to include 'mcp-fatal-stop'` while the row is plainly there.
**Confidence**: high
**Proof**: four altered copies of the README. The behaviour of `graduate.ts` is by reading.
**Fix**: strip backticks from the ID, split on unescaped pipes, and reject placeholders with the same pattern. Alternatively, put the check in the eval-suite package and reuse its function.

### [LOW] 3. A file counts as tested when only one mutant was judged
**Location**: `scripts/check-mutation-floor.mjs:33-41`
**Issue**: Mutants with a runtime error, an ignored, pending or unknown status are left out without a message, so one killed mutant out of 100 scores 100.
**Evidence**: `1 Killed + 99 RuntimeError -> 0 problems`. This agrees with Stryker's formula. In the real report only 1 of 5,325 mutants is a runtime error, options that ignore mutants are blocked by the configuration test, and I found no way for Stryker 10.2.0 to write `Pending` in a final report.
**Confidence**: high on the behaviour, low that it happens
**Proof**: calls of `findUnderFloor` with made-up reports.
**Fix**: optional. Also fail when fewer than, say, 90% of a file's mutants were judged.

### [LOW] 4. The workflow check rejects harmless steps
**Location**: `scripts/stryker-config.test.mjs:104-109`
**Issue**: Any second `if:` in the file fails the test, and so does the word `continue-on-error` in a comment.
**Evidence**: Adding a step that uploads the report with `if: always()` gives `expected [ …(2) ] to have a length of 1 but got 2`. Such a step is a likely next edit, because the floor check now depends on a report that CI does not keep.
**Confidence**: high
**Proof**: altered copies of the workflow.
**Fix**: check only the job's `if:` and the lines of the `Run mutation tests` step. This goes together with finding 1.

### [LOW] 5. The project documentation does not mention the floor
**Location**: `AGENTS.md:18`; `specs/004-harness-evals-safety/plan.md:699`
**Issue**: AGENTS.md still describes the task as "Stryker, threshold 70", and the plan's row for `mise.toml` does not list the change to `test:mutation`.
**Evidence**: No file under `docs/`, `.sdd/steering/` or `.sdd/memory/`, nor AGENTS.md or README.md, names the floor or its script. A maintainer finds it only in the code comments.
**Confidence**: high
**Fix**: add "and at least 60 for each of 10 control-logic files" to AGENTS.md, and `test:mutation` to the plan's row.

## Verdict
APPROVE_WITH_NOTES

The floor works as the user decided: a file below 60, an untested file, a missing report and a failure of Stryker all stop the task. The findings concern future edits, not today's behaviour. One full `mise run test:mutation` is still needed to confirm the whole chain.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW 1: some loosenings still pass | stands; follow-up | Confirmed by reading: the steps are looked up by order, so added lines are not noticed. |
| LOW 2: the README check is looser than `eval:graduate` | stands; follow-up | Confirmed by reading: the split ignores escaped pipes, and any text counts. Every row has an observed failure today. |
| LOW 3: one judged mutant is enough | stands; follow-up | Follows Stryker's formula; one runtime error in 5,325 mutants. |
| LOW 4: harmless workflow edits fail | stands; follow-up | It fails closed. |
| LOW 5: the floor is not in the project docs | plan row fixed; `AGENTS.md` and the 4-3 document go to their own tasks | Noted in `tasks.md`. |

Verdict after adjudication: APPROVE_WITH_NOTES. No code changed after this review.
