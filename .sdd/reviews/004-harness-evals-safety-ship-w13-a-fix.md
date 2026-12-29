HEAD: b6d8e1f0206377f261af4bb9209812f7034b98ca (plus the uncommitted fix)
codex unavailable: provider HTTP 525 earlier in this session. This is the fallback review by a Claude subagent, so it is a same-family review.

Re-review, round 1 of at most 2. Target: the uncommitted diff of `packages/ai-core/src/safety/agent.ts`, `packages/ai-core/src/safety/agent.test.ts` and two lines of `specs/004-harness-evals-safety/plan.md`. Earlier report: `004-harness-evals-safety-ship-w13-a.md`.

## Earlier findings

| Finding | State | Evidence |
|---|---|---|
| MEDIUM: a step ended with `length` waits for an approval that cannot be resumed | closed | `length`, `content-filter` and `other` now settle as `finished` / `error`, and the ledger answers `unknown` for the streamed ID. Removing the check, or allowing one of the reasons, fails tests. |
| MEDIUM: an abort just before the issue is ignored | closed | In the window sweep, all 10 stops before the issue settle as `aborted`, for the caller's abort and for the reader's cancel. With the old `agent.ts` the first caller abort already ends as `awaiting-approval`. Removing the check, moving it before an await, or adding an await after it fails tests. |
| LOW: a run cancelled in that window is reported as `completed` | closed | The same sweep: 10 of 10 `aborted`, also on the `safety-run` span. The old code gave `completed` 3 times. Restoring the old early return fails the new test. |

## What was run

All in isolated copies under `/private/tmp/claude-501/s/871088491880/scratchpad/prove-15.2-rev*`.

- `agent.test.ts`: 48 of 48 pass, 8 runs in a row. `tsc --noEmit` for `ai-core` and `biome ci` for `src/safety` are clean.
- The author's 13 mutants, run again: all fail. Of my 9 further mutants, 6 fail; the 3 survivors are listed below.
- A probe file, run against the fixed and the old `agent.ts`: single-call cut-off steps, chunk order, the deadline, and 12 stop sweeps of 260 runs each over the whole run (abort, cancel, `reader.cancel()`; four kinds of run).
- Not run: the whole gate, a real provider, the web routes (they do not exist yet).

## Design choices, answered

| Question | Answer |
|---|---|
| Can `settled` hang, reject or give a wrong reason after a cancel, now that three results are awaited? | No. The awaits are reached only when the summary is not `aborted`, `timeout` or `error`. Then `onEnd` made the summary, and the SDK resolves `_steps` and `_finishReason` before it calls `onEnd`, and `_initialResponseMessages` before the first step. In the sweeps: no hang (limit 1.5 s), no rejection, no unhandled rejection, no approval issued after the caller's abort. |
| Can the span stay open? | No. 22 runs of the window sweep gave 22 ended `safety-run` spans: 20 with `aborted`, 2 without a stop reason, which are the waiting ones. |
| The finish reason decides, even for a single destructive call | Safe, but stricter than needed, and the stated reason is wrong for that case (LOW 1). |
| A stopped run without approval requests keeps `completed` | Acceptable: nothing was left to do. This is unchanged from before the fix. |
| An abort after the issue is left to the caller | Acceptable. Check and issue are in one synchronous block, so there is no gap. No task records the caller's half of the duty (separate list). |
| The request chunk was already streamed | True for every path that ends without an issue. The `error` path sends an error chunk after it; the `aborted` path sends nothing (LOW 2). |
| Is the microtask test vacuous or flaky? | No. With its hook disabled, or with the sanitizer bypassed, both sweep tests fail instead of passing. The window it counts (10 microtasks) comes mostly from the awaits in `agent.ts`. If it shrank to 3 or fewer, the test would fail, not pass. |
| Does the mock weaken other tests? | No. It calls the real sanitizer and only wraps `read()`. Bypassing the sanitizer still fails "removes scripts and executable links from the answer". |
| Do the comments and the plan match SDK 7.1.16? | The finish-reason rule, "runs none" and "still asks for approval" are right (`executeToolsFromStream`, `model-call-end`). The conclusion drawn from them is too general (LOW 1). |

Surviving mutants, none a gap that matters: checking the finish reason before the abort; using the signal that includes the deadline; reporting `aborted` for a stopped run without requests. On the second: a deadline that passes inside the window still issues the approval. The model was done in time and waiting is not counted, so this is acceptable.

## Critique

### [LOW] A cut-off step whose only open call is the destructive one could be resumed, but now ends as `error`; the comment and the plan say otherwise
**Location**: packages/ai-core/src/safety/agent.ts:97 and :293; specs/004-harness-evals-safety/plan.md:715
**Issue**: The rule also rejects steps in which no call lacks a result, so the reason given for it is false there, and a destructive call that requirement 4.2 wants to pause on ends the run instead.
**Evidence**: comment: "such a step has calls without a result, and no model takes its messages again". Plan: 「結果のない呼び出しが残り、run を再開できない」. Requirement 4.2 names no exception for cut-off steps.
**Confidence**: high on the behaviour; low on the impact. It fails closed, the earlier review offered this rule as one of two fixes, and the installed Ollama provider reports `tool-calls` for any streamed step with a tool call (`correctedFinishReason`, by reading), so `local` should not reach it.
**Proof**: ran. With the old `agent.ts`, one `deleteFile` in a step ended by `length`, `other` or `content-filter` settled as `awaiting-approval`, and resuming it with an approval ended as `completed`, without an error and with the file deleted. With the fix all three end as `error`.
**Fix**: keep the simple rule and correct the wording in both places, for example: such a step can have calls without a result, so a cut-off step is never resumed, not even one that asks for a single approval. Alternatively, reject only when a call has neither a result nor a pending request.

### [LOW] A caller abort in the window ends the stream like a normal finish, with an approval request still open
**Location**: packages/ai-core/src/safety/agent.ts:292
**Issue**: Other caller aborts end the stream with an `abort` chunk, and the two neighbouring failure paths send an `error` chunk. This path sends nothing, so a reader that is still attached sees a request that can never be answered and no sign that the run ended.
**Evidence**: `if (signal.aborted) return finished(aborted(summary));` has no `send`. The existing test "ends when the caller aborts" expects `chunks.at(-1)?.type` to be `"abort"`.
**Confidence**: high on the behaviour; low on the impact. The window is a few microtasks, and an aborted request usually has no reader left.
**Proof**: ran. Chunks: `start, start-step, tool-input-available, tool-approval-request, finish-step, finish`; `settled` was `aborted`.
**Fix**: `send({ type: "abort" })` before returning (it does nothing after a cancel), or leave it to the route, which has `settled`.

### [LOW] The comment on `settled` covers only the caller's abort, not a cancel
**Location**: packages/ai-core/src/safety/agent.ts:80
**Issue**: A cancel also prevents the issue, and a cancel just after the issue also leaves `awaiting-approval` for the caller to expire. The comment names only `signal`, while the comment on `stream` says that cancelling aborts the run.
**Evidence**: "No approval is issued once `signal` has aborted; from then on, expiring what was issued is the caller's." The plan line names both: 「中断または cancel された」.
**Confidence**: high on the text; low on the impact.
**Proof**: ran. The last round of the cancel sweep settles as `awaiting-approval` although the reader cancelled.
**Fix**: "once `signal` has aborted or the stream was cancelled".

## Outside this diff (not in the verdict)

- The plan now makes the holder of the run (C19) expire approvals when the run is stopped after the issue, but the `_Done when:_` lines of tasks 20.2 to 20.5 do not ask the start route to check `request.signal` before it stores the `PendingRun`. Without that, such a run stays until the idle limit. Worth adding to 20.3.
- The other LOW findings of the earlier report are unchanged, as agreed.

## Verdict
APPROVE_WITH_NOTES

Both MEDIUM findings and the first LOW are closed, and no defect above LOW was introduced. The notes are wording and one optional chunk; none needs another review round.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW: the stated reason is too general | stands, fixed | The comment and the plan now say why a step with only the destructive call is treated the same. Behavior unchanged. |
| LOW: an abort in the window sends no `abort` chunk | stands; follow-up for the start route | By reading: the return for a stopped run sends nothing. The route knows its own signal and sends the run's status. |
| LOW: the comment on `settled` names only `signal` | stands, fixed | The comment now names abort and cancel. |

Verdict after adjudication: APPROVE_WITH_NOTES.
