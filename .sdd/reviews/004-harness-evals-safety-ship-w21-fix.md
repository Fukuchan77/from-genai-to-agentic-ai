HEAD: 1402334202035d24c863afe4b2de892aaed4746b (plus the uncommitted diff, shasum d4a19d517e8d9013e368e5f4416f26f41f4eaf35, equal to `w21-fix-all.patch`)

codex unavailable: its provider returns HTTP 525. This is a same-family review (a Claude subagent).

Target: the wave 21 fixes only (`SafetyPanel.tsx`, `check-repo-rules.mjs`, module documents 4-2 and 4-4, and their tests). "Panel" is `apps/web/components/safety/SafetyPanel.tsx`; "route" is `apps/web/app/api/safety/runs/[runId]/approvals/route.ts`.

## What was run

- `vitest run components/safety app/api/safety lib/server/safety.test.ts` in `apps/web`: 221 passed, 0 skipped.
- `vitest run scripts/check-repo-rules.test.mjs`: 444 passed, 0 skipped.
- `check-repo-rules.mjs`: 14 rules, no violation. `check-docs.mjs`: 17 documents, 309 references verified.
- A listing of the functions `ai` 7.1.16 exports, and a reading of the SDK types and of Radix's Escape handling.

Not run: mutations, new tests or probes (the assignment excludes them), a browser, the full gate. **Every finding below comes from reading the code; none was reproduced.** The mutation results are the coordinator's and were not checked here.

## Critique

### [MEDIUM] 1. No warning about an earlier approval when the last decision, a denial, is lost
**Location**: Panel:361, 378 (`approved || earlier`)
**Issue**: The warning looks only at the request being answered. The last decision resumes the whole run, so it also starts calls approved before it.
**Scenario**: Requests A and B. A is approved (202). B is denied; the server resumes the run and starts A, but the reply is lost. `approved` is false and `earlier` is undefined, so the screen shows no `MAY_HAVE_RUN`. The learner goes back and denies B again. The server answers 410 with 「失効したか、すでに処理中です。必要な場合は、依頼を送り直してください。」, and `earlier` is now `false`, so there is still no warning. Sending the request again can repeat a deletion, a help-desk reply or an issue. The same holds for three requests with the last one denied.
**Evidence**: `setFailure({ ...error, note: approved || earlier ? MAY_HAVE_RUN : undefined })`; route:254 resumes with all decisions; `resumeSafetyRun` starts the run before the response is returned.
**Confidence**: high on the missing note; medium on how often A has run. The window is between the resume and the arrival of the headers, and a disconnect the server notices aborts the run. On the 500 path the tested failure is thrown before any call runs.
**Proof**: by reading. The tests cover a lost denial only as the first of two decisions.
**Fix**: also show the note when `run.message` holds an `approval-responded` part with `approved: true` that has no result yet. Test: approve A (202), deny B (lost), then 410.

### [LOW] 2. `MAY_HAVE_RUN` is untrue while another request is unanswered
**Location**: Panel:58, 361, 378
**Issue**: The note says that if the approval arrived, the call may have run. With another request of the step undecided, the server only records the decision (202) and runs nothing.
**Evidence**: route:228-232. The tests at `approveAndLoseTheReply` assert the note with `writeFile` still unanswered.
**Confidence**: high. It errs on the safe side.
**Fix**: in that state say only that the approval may be recorded; keep the current text for the last undecided request. This fits in the same condition as finding 1.

### [LOW] 3. Reopening a doubtful request says 承認を待っています and hides the warning
**Location**: Panel:250-251, 526-529
**Issue**: 承認の判断に戻る clears the failure and its note, and the status returns to a claim that the run waits, although it may have run or be gone. The dialog says nothing about the earlier decision. The warning comes back if the next answer fails.
**Confidence**: high on the behavior; low on its effect, since the learner has just seen the warning.
**Fix**: while `unconfirmed` has the asked ID, use a status that does not claim to know.

### [LOW] 4. A resume that fails with a named error code still shows "the run waits"
**Location**: Panel:374, 393
**Issue**: Only `unexpected` counts as doubt. `resumeSafetyRun` can throw a configuration error after the approvals are spent; if that is a `PlatformError`, its code is sent (for example 400 `invalid-request`), the run is gone, and the screen says この実行は承認を待ったままです。
**Evidence**: `agent.ts`: "A configuration error is thrown as at the start, but by then the approvals are spent"; route:252-254, 282.
**Confidence**: low that it is reachable: the same configuration had to work when the run started. No call runs in this case, and the next answer gets 410.
**Fix**: none needed now, or treat every code except those known to leave the run waiting as doubt.

### [LOW] 5. Repeating the same decision also forces the run to end
**Location**: Panel:386-391
**Issue**: Approve A, the reply is lost, approve A again: 409, and the run can only be ended, though the server holds what the learner wants. The same goes for a denial sent twice. It is safe and matches the assignment, but it is the most likely retry and it discards the run.
**Confidence**: high
**Fix**: optional. If every decision sent for that ID was the same, mark it as decided and go on.

### [LOW] 6. A second quick press of Enter can still deny the next request unread
**Location**: Panel:263-266
**Issue**: The listener ignores held keys (`repeat`). A second, separate press after approving A lands on the focused deny button of B. Double clicks are handled (`detail > 1`); double presses are not. It never approves.
**Confidence**: medium, not run in a browser.
**Fix**: ignore these keys for a short time after a dialog follows a decision, or accept it as a known limit.

### [LOW] 7. New false positives of the rule that the comment does not state
**Location**: `scripts/check-repo-rules.mjs`, `modelCallNames`, `opaqueModelCalls`
**Issue**: (a) `{ generateText: ask }` as an object value still makes `ask` an alias, because `,` or `}` follows it; `ask(question)` is then reported as a model call with hidden options. Finding 6 of part B is closed for functions written in place, not for a named one. (b) A declaration or signature with a rest parameter, `generateText(...args: Args): Result`, is reported: the token after `...` is `args`, not `:`.
**Confidence**: high by reading. Neither form is in the repository (0 violations).
**Fix**: state both in the comment, or skip a rest parameter followed by `:`.

### [LOW] 8. Misses the comment does not state, and one inexact comment
**Location**: `scripts/check-repo-rules.mjs:688`, 1546-1552
**Issue**: (a) A model call passed as a value is not detected: `retry(generateText, options)`, `requests.map(generateText)`, `wrap(generateText)(options)`. (b) "Every function of `ai` that calls a model and takes `tools`" is not exact: `experimental_streamLanguageModelCall` takes `tools`, and `experimental_startBatch` takes them in each request. From the types and source, the first only emits tool calls and does not run them, so approval is not bypassed; `startBatch` was checked in the types only.
**Confidence**: high for (a) and for the exports; medium that neither runs a tool.
**Fix**: add (a) to the comment, and write "that calls a model and runs its `tools`".

### [LOW] 9. The broken-signature row of 4-4 does not hold when every answer is a denial
**Location**: `docs/modules/4-4-safety-and-observability.md:98`
**Issue**: The row says a broken conversation or signature ends the run with `error`. The SDK checks the signatures of approved calls only, so a run whose requests were all denied goes on.
**Evidence**: `agent.ts`: "The SDK checks the signatures of approved calls only".
**Confidence**: high from the code comment, not run. No denied call runs. The older text had the same gap.
**Fix**: add "承認した呼び出しの" before the signature.

## Answers to the questions

1. **Are the findings closed?**
   - Part A: M1, L1, L3 and L5 are closed. M2 is closed except for findings 1, 3 and 4 above.
   - Part B: 1 and 2 are closed. 6 is closed for the reported form (see finding 7). 3 and 4 are stated in the comment.
   - Part C: 1 to 6 are closed (finding 9 is a remaining detail).
2. **M1, every order.** With one, two and three requests, no path was found where a call runs after the learner's last answer on it was a denial without a warning:
   - Requests are asked in order, and a doubtful one is asked again before the next, so it cannot be skipped.
   - Approval recorded, then a denial: 409, and only ending the run is offered. This also holds after several lost replies, and after a 500, 503 or 429 in between.
   - Approval not recorded, then a denial: 202 or 200, and the denial counts. An approval that arrives late gets 409.
   - Run gone: 410 with the warning.
   - Finding 1 is a different case: the call that may have run was approved, but nothing warns about it.
3. **Can the learner get stuck?** No. Every `held` state offers ending the run, and a new request can be sent; a new run clears both new states.
4. **Is every new sentence true?** 判断が届いたかどうかを確かめられません。 and the 409 sentence are, within their "may". `MAY_HAVE_RUN` is not in the state of finding 2.
5. **The held-key listener.**
   - It blocks nothing that assistive technology needs: only repeated `keydown` events of three keys, so the first press and synthetic clicks work.
   - The text box is outside the modal dialog's focus trap, and the dialog has no text input. Nothing in the dialog opens the arguments; they are always shown in a scrollable area. There, a held Space no longer keeps scrolling, while arrow and page keys do.
   - No moment without it was found: the layout effect runs in the same commit that shows the dialog, and the window capture listener runs before Radix's on the document, which respects `defaultPrevented`.
6. **The rule.** See findings 7 and 8. The new code is linear by reading: one pass for the parentheses, one for the type arguments, and map lookups. The hostile-input test passes with its new line.
7. **The documents.** Checked against the ledger, the three routes, the audit log and the referenced test: the 409 row, the sweep triggers, the symbolic-link limit, the refusal advice, the host warning and the new checklist reference are right. The exception is finding 9.

Risk trigger (a sensitive path, approval of destructive calls): no way to run an unapproved call was found. The remaining risk is a missing warning (finding 1).

## Verdict

REQUEST_CHANGES (finding 1 only; the others can be follow-ups)

## Hallucination Signal

forced: false

## Second re-review

Target: the uncommitted changes in the main checkout since the review above (HEAD 1402334), found by comparing it with the worktree reviewed before. Same-family review, by reading; no mutations. Run: `SafetyPanel.test.tsx`, 68 passed, 0 skipped. The RED run and the three mutations are the coordinator's and were not repeated.

**Is finding 1 closed on every path?** Yes. A is approved (202), then the denial of B, the last request:

| First answer on B | Second answer on B | Screen | Correct |
|---|---|---|---|
| lost, or an unexplained 500 | none yet | warning (`doubt`, `approvedBefore`) | yes |
| lost or 500 | 410 | warning (`earlier === false && approvedBefore`) | yes |
| lost or 500 | 409 | the "earlier decision may stand" text; only ending the run is offered | yes: a 409 puts the run back, so nothing has run |
| lost or 500 | 503, 429 or another named code | warning, and B can be answered again | yes, cautious for a 503 |
| lost or 500 | lost or 500 again | warning; `earlier` stays `false`, so a later 410 warns too | yes |
| 410 at once | - | no warning | yes: the run was gone before the last decision, so nothing ran |

The same conditions cover three requests. An approval from an earlier step does not trigger the warning, because its part has a result by then and is no longer `approval-responded`. The loss, the 410 after a loss and the immediate 410 have tests with an earlier approval. The 500, 409 and 503 rows were checked by reading only; the 500 uses the same `doubt` function.

**Is new text untrue anywhere?**

- `MAY_HAVE_RUN`: true for the last request of a step. While another request of the step is unanswered nothing can have run, which is finding 2. The fix widens that state slightly (A approved, the denial of B lost, C unanswered) and drops the condition 届いていれば. It stays a cautious "may", so finding 2 stays LOW.
- The comments on `hasApprovedCall` and `approvedBefore`: true.
- The rule comments: they match the code. "Runs the `tools` it is given" fits the three names; that `experimental_startBatch` runs no tool was read from its types only.
- The 4-4 table cell: matches the comment in `agent.ts`.

Findings 1, 7, 8 and 9 are closed. Findings 2 to 6 remain as the recorded follow-ups. No new finding.

### Verdict (second re-review)

APPROVE_WITH_NOTES

### Hallucination Signal (second re-review)

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1: no warning after a lost last denial | fixed, `d56adef` | 2 new tests failed first; 3 mutations are detected; closed in the second re-review. |
| LOW 7, 8 | stated in the rule's comment, `fa97211` | No rule logic changed. |
| LOW 9 | fixed, `1a84413` | One table cell. |
| LOW 2 to 6 | stand; follow-up | Listed in `do.md`. Each errs on the safe side or was not shown to be reachable. |

Verdict after adjudication: APPROVE_WITH_NOTES.
