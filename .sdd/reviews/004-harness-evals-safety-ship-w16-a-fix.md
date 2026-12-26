HEAD: b4251a7 (working-tree diff)

codex unavailable: its provider returns 525 SSL handshake failed, exit 1 (as reported by the coordinating session). This is the fallback re-review by a Claude subagent, the one that wrote `-ship-w16-a.md`, so it is a same-family review.

Target: only the fix for the MEDIUM finding of `-ship-w16-a.md` and the test tightened for its LOW 3: the uncommitted diff of `packages/ai-core/src/safety/agent.ts`, `agent.test.ts`, `plan.md` and `spec.md`. The user's two decisions (an error part for approved calls; LOW 1 kept and written into the spec) are taken as reported by the coordinating session.

## What was run

All in `/private/tmp/claude-501/s/969811371189/scratchpad/review-15.5`. The repository was only read, apart from this report.

- `agent.test.ts`: 121 of 121 pass. `tsc --noEmit` for `ai-core` exits 0.
- 15 probes with the SDK's chat client (`AbstractChat`, output in `probe2.out`): two waiting calls answered yes/yes, no/no, yes/no and no/yes, each with steps, tokens and time used up, plus two runs whose caller had aborted; and a comparison of the hand-written answer with the client's own.
- 3 probes of a run that uses up its time in the step that asks.
- 8 mutants (`m2.py`, output in `mutate2.log`): all fail tests.
- Not run: `mise run gate`, `biome`, a browser.

## Answers

**1. Is the MEDIUM closed?** Yes. In all 14 cases every approved call ended as `output-error` with the Japanese sentence naming the right cause, every denied one as `output-denied`, the client reported no error and ended in `ready`, and `validateUIMessages` accepted the messages.

**2. Does the error part trigger a resend or another side effect?** Not with `lastAssistantMessageIsCompleteWithApprovalResponses`: the client sent exactly two requests in all 14 cases. With the SDK's other helper, `lastAssistantMessageIsCompleteWithToolCalls`, it does resend when every waiting call was approved (LOW 1). Nothing in `apps` or `packages` uses either helper today.

**3. Are the tests honest and non-vacuous?** Yes.

| Mutant | Failing tests |
|---|---|
| Every call closed as denied | 6 |
| Every call closed as an error | 2 |
| Wrong sentence for `aborted` / for `timeout` | 1 / 1 |
| The audit's English reason sent to the learner | 4 |
| Tool time limit 1,000 ms / 1 ms shorter / 1 ms longer | 1 / 1 / 1 |

- The hand-written answer matches the real client: for yes and for no, the parts were identical in JSON to those `addToolApprovalResponse` produces. The only difference is a `reason: undefined` key the client adds, which has no effect.
- The new form is closer to real use than the old one, which joined the two streams and never put the learner's answer on the part. That is why the old test missed the defect.
- The survivor behind LOW 3 of the first review is now caught. The 20 ms real wait in that test can only hide a defect on a slow machine, not cause a false failure.

**4. Do the texts match the code?** `plan.md` does. `spec.md` does, except for the word on run time (LOW 2).

## Critique

### [LOW] 1. One of the SDK's two resend helpers now sends again after an approved, exhausted run
**Location**: packages/ai-core/src/safety/agent.ts:618
**Issue**: `lastAssistantMessageIsCompleteWithToolCalls` counts `output-error` as a finished tool call but not `output-denied`, so a client using it sends another request after this stream.
**Evidence**: ran. With that helper and both calls approved, the client made a third request in all 4 such cases, and none when any call was denied. With the approval helper there was none. A search of `apps` and `packages` finds no use of either.
**Confidence**: high on the behaviour; low on the impact, because the planned panel sends each decision itself.
**Fix**: no change here. Tell 20.7 not to use that helper on the safety panel.

### [LOW] 2. The spec's exception names run time, but a run that uses up its time in the asking step never asks
**Location**: specs/004-harness-evals-safety/spec.md, Session 2026-12-26
**Issue**: The answer says that when the asking step uses up the steps, tokens or run time, the approval is spent and logged as `expired`. For run time that does not happen: the run ends as `timeout` without asking.
**Evidence**: ran with a limit of 1,500 ms. At 1,499 ms the run waits for approval; at 1,500 and 1,501 ms it is finished as `timeout`. `CUT_OFF` in `agent.ts` contains `timeout`. Only a resume with a lower time limit than the start reaches the `timeout` sentence.
**Confidence**: high
**Fix**: limit that sentence to steps and tokens, or add that used-up time ends the run before it asks. The code needs no change.

## State of the first review's findings

| Finding | State |
|---|---|
| MEDIUM: approved call shown as rejected, invalid part | closed in `ai-core`; the sentence reaches the screen only once 20.4 maps it, as already handed over |
| LOW 1: asked to approve what cannot run | behaviour kept by the user's decision, exception written in the spec (see LOW 2 above) |
| LOW 3: tool time limit test | closed |
| LOW 2, 4, 5 | not part of this diff |

## Verdict
APPROVE_WITH_NOTES

The MEDIUM finding is closed for every case tried and the tests hold it in place. The two LOW findings are a note for 20.7 and one word in the spec; neither needs another review round.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW 1: another SDK helper would resend | handed over to 20.7 | Not reproduced by the coordinator. |
| LOW 2: run time in the spec's exception | fixed in `3ed6b60` | By reading: a run cut off by its time limit is finished before any approval is issued. |

Verdict after adjudication: APPROVE_WITH_NOTES.
