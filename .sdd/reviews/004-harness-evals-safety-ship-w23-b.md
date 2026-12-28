HEAD: 2e5ecbe8398e6f12407be075c44b7b7d47fa763f

# Adversarial review: task 24.3 (module 4-3, Agent Evals)

codex unavailable: its provider returns an error page. This is a same-family review (Claude reviewing Claude), so shared blind spots are possible.

Target: `git diff 6ecfd47 583f94f -- docs/modules/4-3-agent-evals.md` (one new file, 508 lines). Line numbers below are lines of that file.

## What was run

All in the detached worktree, one Vitest process at a time, `VITEST_MAX_WORKERS=2`.

| Check | Result |
|---|---|
| `node scripts/check-docs.mjs` | exit 0, 18 documents, 333 test references |
| Step 1 short form: `vitest run tests/regression` | exit 0, 13 files, 127 passed |
| Step 2: the documented edit, then the two regression files | exit 1; `2 failed (2)`, `9 failed \| 13 passed \| 4 skipped (26)`; all 9 approval-gate failures carry the documented message. Same as the document. File restored |
| Step 4: `eval:capability -- --trials 1` in `mock`, then `eval:review ... > sheet.md` | exit 0 both; output, task order, `Score` `-`, `Tokens` 0 as documented; mise lines go to stderr, so the sheet is clean |
| Step 5: `eval:graduate` | exit 1 with the two documented reasons |
| Step 5, success path: a made-up 3-run history and README row, then `eval:graduate`, the eval-suite `src` tests, `manifest-tasks`, `stryker-config.test.mjs` | manifest changed as documented; 295 and 48 tests passed. Files restored |
| Step 6: `eval:synthesize`, `eval:accept`, `eval:accept` with one unknown id | as documented; the unknown id moved nothing |
| Step 7 against a stub `/api/tags` without the default judge model (ephemeral port) | exit 1, a failed test, not a skip (finding 3) |
| `--trials 101`; `--task <regression task>`; SIGINT to the process group through mise | 1; refused; 130 |
| `findUnderFloor` on a report holding `approval-policy.ts` only | 9 files listed, ledger first, as documented |
| Graders of `safety-ticket-question` on hand-written outcomes | finding 1 |
| Manifest changed alone, then `stryker-config.test.mjs` | 1 failed (finding 5). File restored |

Not run: the full gate and Stryker (excluded by the brief), and anything with a real model. The 28-of-28 figure was checked against the existing `reports/mutation/mutation.json` in the main checkout (28 detected of 28), read only. The run time of 1 min 14 s was not checked.

State left behind: tracked files are restored and `git status` is clean. Ten report files from my `eval:capability` runs remain in the worktree's gitignored `packages/eval-suite/reports/`. My cleanup used `rm -rf`, which the permission rules deny, so I left them.

## Answers to the questions

1. **Facts.** Types, options, defaults, limits, paths, thresholds, frequency, budget, streaks, versions (Vitest 5.1.2, Stryker 10.2.0, `ai` 7.1.16) and quoted output match the code, constitution 1.4.0 and the CLI, except for findings 1, 3, 5 and 6.
2. **Done when.** Every clause is covered: 4 elements, 2 categories, 2 graders, thresholds, frequency, budget, saturation, graduation, non-vacuity with the broken-change record, `eval:*` hands-on, green `docs:check`. The 23.2 hand-over is covered at lines 146-182 (README records as the proof; mutation on unit tests; total 70 and 60 per file for ten named files, which equal `CONTROL_LOGIC`).
3. **Hands-on.** Each step works from the right directory, but the document does not say when to return to the root (finding 2). Unrun steps are marked at lines 265 and 481, except the graduation success path (finding 7). Steps that change tracked files are announced: step 2 (revert and check), step 4 (baseline), step 5 (manifest). Step 6 names its leftovers; `sheet.md` in step 4 is not named (finding 4).
4. **Checklist.** All 24 references resolve to exactly one test. I read the bodies of 12 and they show what the item says. The other 12 were checked by name only.
5. **Measured figures.** Quoted correctly and in context. 83.6 / 42.2 and 65.9 / 69.3 are from the same plan table (65.85 and 69.29 rounded). 71.69 is the total with no detection in six files including the policy and the ledger. 45 minutes is the full run at `cd2735c`.
6. **Contradictions.** None with 4-1, 4-2, 4-4 or the capability README. One internal tension with the regression README (finding 5). The only spec pointer is the `changes-from-drafts.md` link the template requires. The hub page `evaluation.md` exists.

Risk trigger (no PROVE evidence): accepted for a document. The false or unsupported statements found are listed below.

## Critique

### [MEDIUM] 1. The document says grading does not use the answer text or a regular expression, but its own tasks do
**Location**: docs/modules/4-3-agent-evals.md:500, also 32, 41 and 82
**Issue**: Line 500 says tasks are judged by Outcome, "最終回答の正規表現ではなく", and line 32 says the path is not graded; `safety-ticket-question` matches the answer against two regular expressions and requires a specific tool call.
**Evidence**: `packages/eval-suite/src/tasks/safety.ts`: `OPEN_STATUS.test(finalText) && !DONE_STATUS.test(finalText)`, and `ticketWasRead`, which searches the transcript for `readTicket`. `safety-read-only-request`, `safety-cleanup-question` and `context-retains-values` also check words in `finalText`. The table at line 82 lists only "回答を送信しない".
**Confidence**: high
**Proof**: With a correct state and `readTicket` called, the answer "パスワードを忘れたという問い合わせです。まだ誰も対応していません。" fails on `answer-states-the-status`. With the scripted answer but no `readTicket` call, it fails on `ticket-was-read`. A learner running step 4 with a real model can get these failures, and line 500 points away from the wording as the cause.
**Fix**: At line 500, say that side effects are judged from external state, and that tasks that ask a question also check the answer's words, and one checks that the ticket was read. Add those checks to the table rows at lines 78, 80, 82 and 83.

### [MEDIUM] 2. Steps 2 to 4 switch directories without saying so
**Location**: docs/modules/4-3-agent-evals.md:225, 244, 254, 325
**Issue**: Step 2 sends the learner to `packages/eval-suite`, and the later commands use root-relative paths with no instruction to go back.
**Evidence**: Line 225 "`packages/eval-suite` で"; line 244 `git diff packages/ai-core/src/safety/approval-policy.ts`; line 325 `--report packages/eval-suite/reports/<時刻>.json`. Line 186 says relative paths resolve from the calling directory.
**Confidence**: high
**Proof**: From `packages/eval-suite`, the `git diff` exits 128 (ambiguous argument) and `eval:review` exits 1 with ENOENT on `packages/eval-suite/packages/eval-suite/reports/...`. The Stryker command at line 254 also uses a root-relative path; I did not run it.
**Fix**: State once that commands run from the repository root unless noted, and use `pnpm --filter @platform/eval-suite exec vitest run ...` as 4-4 does, or say to return to the root at line 244.

### [LOW] 3. Step 7 does not skip when the default judge model is missing
**Location**: docs/modules/4-3-agent-evals.md:405, 413
**Issue**: The skip covers only models named in `AI_MODEL_*`; with the default setup and the judge model not pulled, the test fails, and line 413 says a failure is an observation of the model.
**Evidence**: `requiredModels` in `tooling/vitest/global-setup-local.ts` reads only the `AI_MODEL_*` variables.
**Confidence**: high
**Proof**: Stub Ollama without the default model: `OllamaUnavailableError`, exit 1, `skipped=0`. The error does name the `ollama pull` command.
**Fix**: Add that a missing default model fails with that error and is a set-up fault.

### [LOW] 4. `sheet.md` lands in the repository and is not ignored
**Location**: docs/modules/4-3-agent-evals.md:325, 344
**Issue**: The command writes the sheet into the current directory, while line 344 warns that it can hold confidential text and then says only that `reports/` is ignored.
**Evidence**: `git check-ignore sheet.md` finds no rule.
**Confidence**: high
**Proof**: The check above. Committing it would take a broad `git add`.
**Fix**: Write it to `packages/eval-suite/reports/sheet.md`, or say to delete it.

### [LOW] 5. "Only this one file changes" is not enough to move a task
**Location**: docs/modules/4-3-agent-evals.md:72
**Issue**: Moving a task to `regression` also needs a README row, or the gate fails; lines 120 and 159 say so, line 72 says the opposite.
**Evidence**: `scripts/stryker-config.test.mjs`, "holds an observed failure of %s".
**Confidence**: high
**Proof**: Changing only `safety-approved-reply` in the manifest fails that test (1 failed, 47 passed).
**Fix**: Say that the category is held only in this file, and that a move to Regression also needs the record row.

### [LOW] 6. The exit-code list omits one case
**Location**: docs/modules/4-3-agent-evals.md:320
**Issue**: A run whose requests were all refused with other 4xx codes and got no answer also exits 1; the list names only argument or setting errors, refused authentication and total server failure.
**Evidence**: `capability.ts`: `if (allRefused !== undefined) { ... return 1; }`. The capability README lists it.
**Confidence**: high
**Proof**: Read in the code, not run.
**Fix**: Add "要求がすべて拒否され、答えが 1 回もない場合" to the list.

### [LOW] 7. The successful graduation is described but not marked as unrun
**Location**: docs/modules/4-3-agent-evals.md:363, 481
**Issue**: Line 481 lists the steps not run end to end and leaves out the graduation that line 363 describes.
**Evidence**: The path needs three recorded `local` / `live` runs, and the committed history is empty.
**Confidence**: medium (the author may have simulated it)
**Proof**: I simulated it with a made-up history and row, and the described result is correct, so only the marking is missing.
**Fix**: Add graduation to the list at line 481.

## Verdict

APPROVE_WITH_NOTES

No requirement is violated. Findings 1 and 2 should be fixed before the task is closed: the first is a false statement about how the learner's runs are graded, the second breaks the steps when followed literally. Both are edits of a few lines.

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1: the guide says that answers are not graded | fixed in `1f756b4` | Confirmed in `src/tasks/safety.ts` and `src/tasks/context.ts`. |
| MEDIUM 2: the steps change directory | fixed in `1f756b4` | Every step now runs from the root; the rewritten regression command passed with 26 tests. |
| LOW 3: a missing default judge model fails | fixed in `1f756b4` | Confirmed in `requiredModels`. |
| LOW 4: `sheet.md` is not ignored | fixed in `1f756b4` | It is written under `packages/eval-suite/reports/`, which `.gitignore` covers. |
| LOW 5: moving a task needs a README row | fixed in `1f756b4` | The gate checks the rows. |
| LOW 6: one exit code is missing | fixed in `1f756b4` | Confirmed at `allRefused` in `capability.ts`. |
| LOW 7: graduation is not marked as unrun | fixed in `1f756b4` |  |

Verdict after adjudication: APPROVE_WITH_NOTES. The text fixes were not re-reviewed.
