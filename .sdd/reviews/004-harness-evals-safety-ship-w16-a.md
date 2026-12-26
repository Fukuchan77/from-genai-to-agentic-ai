HEAD: b4251a7

codex unavailable: its provider returns 525 SSL handshake failed, exit 1 (as reported by the coordinating session). This is the fallback review by a Claude subagent, so it is a same-family review.

Target: `git diff abd47c7 61aa952`, task 15.5 (`packages/ai-core/src/safety/agent.ts`, `pending-run.ts`, their tests, and `plan.md` C12 and data model). The merge b4251a7 changes nothing further under `safety/`. No dependency was added.

## What was run

All in scratch copies under `/private/tmp/claude-501/s/969811371189/scratchpad/review-15.5` (`repo` for mutants, `p` for probes). The repository was only read, apart from this report.

- `agent.test.ts` and `pending-run.test.ts`: 155 of 155 pass. `tsc --noEmit` for `ai-core` exits 0.
- 27 mutants (`mutate.py`, output in `mutate.log`): 25 fail tests, 2 survive (LOW 3 and LOW 4).
- 22 probe tests (output in `probe.out`), including the SDK's own chat client (`AbstractChat`) fed with the stopped and the resumed stream, and 60 scripted runs with 0 to 3 stops and varying limits.
- Read: the approval ledger, guarded agent, stop conditions, span helper, and the UI stream code of `ai` 7.1.16.
- Not run: `mise run gate` (running elsewhere), `biome` (the copy's configuration did not load), a real provider, a real Langfuse.

## Risk triggers, answered

- **Existing tests modified**: explained, no hidden defect. Four expectations in `agent.test.ts` moved from a token sum to the breakdown with the same total (110 became 100 + 10, 220 became 200 + 20), and two of them gained `toolsCalled`. The edits in `pending-run.test.ts` only change the shape of the inputs; the expected remainders are the same. No assertion was removed.
- **Boundary**: `pending-run.ts`, `pending-run.test.ts` and `plan.md` are outside the `_Boundary:_` that `tasks.md` still shows for 15.5. The coordinating session reports the user's approval of today; this review did not verify it separately. The `plan.md` edits describe the change. The record in `tasks.md` is still open (LOW 5).
- **Security-sensitive path**: in no case tried did an unapproved, denied or already spent call run.

## Answers

**1. Can a cumulative limit be exceeded, is the wait counted, and what of odd counters?**

- Limits: no, beyond the one step that crosses the token budget, which is how the budget is defined. In the 60 scripted runs, with 1,000 seconds of waiting at each stop, steps never passed `maxSteps`, tokens passed the budget by less than one step, and time by less than one clock advance.
- The wait is never counted.
- Fractional counters are rounded down to whole remainders and the run works. `NaN` or infinite counters in steps, input, output or time end the run at once and run nothing.
- Negative counters count as zero for the budget, but the merged summary adds them as they are, and a `NaN` counter appears in the summary as `NaN`. Only a server fault could produce either, since the counters come from the run itself. Not a finding.

**2. With a limit exhausted?**

- Every approval is spent (a retry gives `consumed`), no agent is built, and nothing runs.
- The audit log is truthful: approved answers are `expired` with the reason, denied ones `denied`, one entry each.
- The stream closes and the chat client reads it without an error, ending in `ready` with no automatic resend. The missing tool part is not a problem: the client continues the stopped message, as it must for an ordinary resume. For an approved call, though, the resulting part is not a valid one and reads as a rejection (MEDIUM).
- Abort precedence holds: an aborted caller gives `aborted`, as in `deriveStopReason`. Among limits the order is also the same.

**3. Is the merged summary exact and given once?** Yes. Checked for completion, model failure, caller abort, reader cancel, deadline (also while the approved tool was running), a cut-off step, a ledger that refuses or throws, an abort after the model was done, and an exhausted limit. An approved call is named once. By reading, `finished` runs once per run, but no test would notice a second call (LOW 4).

**4. Does each segment continue the first span's trace?** Yes. The second and third segments have the first span as parent, and so does the exhausted ending. With no provider the saved value stays `undefined`; when the provider is gone only for the resume, the first value is kept. A saved value that cannot be read is kept as well, so each later segment then starts its own trace; only a server fault could cause that.

**5. Do the 15.4 contracts hold?** Yes. The refusal and expiry tests are unchanged and pass. The checks come before the budget, so a forged or incomplete answer to an exhausted run is still `rejected` or thrown, spends nothing, and the right answers resume afterwards. One small difference: a damaged signature on an exhausted run ends with the limit's reason and `expired`, not `error` and `rejected`, because the SDK never checks it. Nothing runs.

**6. Are the tests honest?** Yes, apart from LOW 3 and LOW 4.

| Mutant | Failing tests |
|---|---|
| Limits not reduced, all / steps / tokens / time | 4 / 1 / 1 / 2 |
| Exhausted check removed | 10 |
| Exhausted: approved logged as `approved` / denied as `expired` | 5 / 1 |
| Exhausted: no abort precedence / no trace parent / no observer | 1 / 1 / 1 |
| Exhausted: no `tool-output-denied` / no `finish` / audit failure escapes | 5 / 3 / 1 |
| Resume without the trace parent / parents chained | 2 / 1 |
| Summary not merged / observer told per segment / observer given the segment only | 15 / 3 / 2 |
| Approved call named twice | 12 |
| Time, cache or reasoning not added up | 7 / 2 / 2 |
| Cached tokens counted twice / no rounding / different limit order | 1 / 1 / 1 |
| Tool time limit cut to 1 second on resume | **0** |
| Observer called twice at the end | **0** |

## Critique

### [MEDIUM] An approved call that a limit stopped is shown to the learner as rejected, in a part the SDK considers invalid
**Location**: packages/ai-core/src/safety/agent.ts:606
**Issue**: The exhausted ending sends `tool-output-denied` for approved calls too, so the client holds a part with state `output-denied` and `approval.approved: true`, and nothing in the stream says that a limit was the cause.
**Evidence**: ran with the SDK's chat client: `{"s":"output-denied","a":{"approved":true}}`, and `validateUIMessages` refuses the message (`"path":[1,"parts",1,"approval","approved"]`, `Invalid input: expected false`). The same run with both calls denied is valid. `ToolPartView.tsx:42` labels this state 「拒否されました」. The planned `data-safety-run` event carries only `finished`, no stop reason. This needs no fault: it happens whenever the approval is asked for in the last allowed step or the step that uses up the tokens.
**Confidence**: high on the behaviour; medium that it must change, because `plan.md` C12 prescribes exactly this stream. The impact is limited to the display: no planned route accepts the client's messages.
**Fix**: a plan decision, best made before 20.4 generates its fixtures. Sending `tool-output-error` with a fixed sentence for approved calls, and `tool-output-denied` only for denied ones, gave a valid part with the text and no resend in the same probe. The alternative is to keep the stream and have 20.4 and 20.7 show the stop reason.

### [LOW] 1. The learner is asked to approve an action that can no longer run
**Location**: packages/ai-core/src/safety/agent.ts:393
**Issue**: When the step that asks also uses up the steps or tokens, the run still stops for approval, although resuming with the same limits can only end it.
**Evidence**: ran with `maxSteps: 1`: one approval is asked for, and either answer ends as `step-limit`. Requirement 4.3 says a matching approval runs the tool and resumes the agent, and names no exception; `tasks.md` 15.5 and `plan.md` C12 define this ending.
**Confidence**: high on the behaviour; low that it should change.
**Fix**: undecided between code and spec. Either end the run at the stop when nothing is left, or note the exception to 4.3 in the spec's Q/A.

### [LOW] 2. An invalid limit on resume no longer raises a configuration error
**Location**: packages/ai-core/src/safety/agent.ts:663
**Issue**: The remainder is computed before any limit is checked, so a wrong setting looks like a used-up budget or is rounded away.
**Evidence**: ran. `maxSteps` of 0 or `NaN`, `maxTotalTokens` of `NaN` and `maxDurationMs` of -1 end as `step-limit`, `token-budget` or `timeout` with the approval logged as `expired`; `maxSteps: 8.5` is accepted and the run completes. The start refuses all of them. The comment on `resumeSafetyRun` says "A configuration error is thrown as at the start".
**Confidence**: high on the behaviour; low on the frequency, because the same limits already started the run.
**Fix**: check `run.limits` before the approvals are spent, or narrow the comment.

### [LOW] 3. The test for the tool time limit does not notice a shorter one
**Location**: packages/ai-core/src/safety/agent.test.ts:2141
**Issue**: "keeps the full time limit of each tool call" advances the clock by the whole limit and checks that the call has ended, which is also true if the limit was cut.
**Evidence**: a mutant that caps `toolTimeoutMs` at 1,000 ms on resume leaves all 155 tests green.
**Confidence**: high
**Fix**: advance to one millisecond before the limit and check that the model has not been called again, then advance the last one, as the deadline test above it does.

### [LOW] 4. No test notices the observer being told twice at the end
**Location**: packages/ai-core/src/safety/agent.ts:352
**Issue**: The task asks for one summary, once, but the tests read only span attributes, which a second identical call does not change.
**Evidence**: a mutant that calls `tracing.onRunEnd(summary)` twice in `finished` leaves all 155 tests green. Telling the observer once per segment is caught (3 failures), which is the mutation `_Prove:_` names.
**Confidence**: high on the gap; low on the impact, since the tracing observer is the only one and repeating it is harmless.
**Fix**: count the `onRunEnd` calls in one resume test, or accept.

### [LOW] 5. The task's records are not up to date
**Location**: specs/004-harness-evals-safety/tasks.md:709; specs/004-harness-evals-safety/pdca/do.md
**Issue**: The boundary of 15.5 still lists two files, and `do.md` has no RED or PROVE entry for 15.5.
**Evidence**: `_Boundary:_ ai-core/safety/agent.ts, ai-core/safety/agent.test.ts`; a search for 15.5 in `do.md` finds only notes handed over from earlier tasks. The five `_Prove:_` mutations hold: four were run here, and "resume at the first decision" was checked only by reading the tests for unanswered requests.
**Confidence**: high
**Fix**: record the approved boundary and the PROVE results when the wave is closed, as already planned.

## Prior findings

- w14-a, outside its diff (token breakdown and `toolsCalled` lost between segments): resolved by this task.
- w14-a, a configuration error on resume spends the approval (prior: acceptable as documented): still so for `toolTimeoutMs: 0` and an infinite limit. LOW 2 is a new effect next to it.
- w15, a repeated tool call ID within one step (prior: follow-up): unchanged.

## Verdict
APPROVE_WITH_NOTES

Budgets, audit, summary and trace do what the task asks, and nothing ran that should not have. The MEDIUM finding follows the plan's own text, so it needs a decision rather than a correction against the spec; settle it before 20.4 fixes the stream in its fixtures.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: an approved call stopped by a limit is shown as denied | stands; the user decided, fixed in `3ed6b60` | The label in `ToolPartView.tsx`, then six failing tests, two of them on the parts a client holds. See `-w16-a-fix.md`. |
| LOW 1: approval asked for an action that can no longer run | behaviour kept by the user's decision | The exception is written in the Q/A of `spec.md`. |
| LOW 3: tool time limit test | fixed in `3ed6b60` | A limit cut to 1,000 ms now fails one test. |
| LOW 2, LOW 4 | follow-ups | Not reproduced by the coordinator. |
| LOW 5: records | done with this report | `tasks.md` and `pdca/do.md`. |

Verdict after adjudication: APPROVE_WITH_NOTES.
