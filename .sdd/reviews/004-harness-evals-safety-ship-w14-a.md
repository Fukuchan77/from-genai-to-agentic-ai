HEAD: 93132fc

codex unavailable: provider error page (as reported by the coordinating session). This is the fallback review by a Claude subagent, so it is a same-family review.

Target: `git diff 71ea690..93132fc` (task 15.3: `packages/ai-core/src/safety/agent.ts`, `agent.test.ts`). Both files are inside the task's `_Boundary:_`, and no dependency was added.

## What was run

All in a scratch copy, `/private/tmp/claude-501/s/948466954907/scratchpad/review-15.3/c1`; the worktree is unchanged.

- `agent.test.ts`: 78 of 78 pass. `tsc --noEmit` for `ai-core` and `biome ci` for the two files are clean.
- 25 mutants (`mutate.py`, `mutate2.py`; output in `mut.log`, `mut2.log`): 23 fail tests, 2 survive (LOW 2 and LOW 6).
- 27 probe tests (`probe1.test.ts`, `probe2.test.ts`; output in `probe.log`, `probe2.log`).
- Read: the ledger, gate, policy, tool set, reply and issue tools, and the approval code of `ai` 7.1.16.
- Not run: `mise run gate`, a real provider, a real GitHub connection. Two of the six `_Prove:_` mutations (execute before resuming, end the run on a denial) were checked only by reading the assertions that would catch them.

## Risk trigger, answered

| Question | Answer |
|---|---|
| Can a destructive or tainted write run without a matching approval? | No path found. The ledger must match every request before anything is built, only `true` approves, and the SDK checks the signature again. |
| With a changed input? | No. Changed in `pending.approvals`: refused as `input-mismatch`, nothing spent. Changed in `pending.messages`, which is what actually runs: the signature check ends the run as `error`, nothing runs. |
| Twice, or after a denial? | No. A second resume gives `consumed`. A recorded denial cannot be flipped (`already-decided`). Two calls of one step with the same tool call ID never run more than the approved one. |
| Crafted `decisions`? | No. Forged, repeated, missing, `undefined` and `"false"` answers run nothing. |
| Crafted `pending`? | It cannot run an unapproved action. It can falsify the audit (LOW 3), lower the taint or the read-only mode, or drop a request, in which case the approved call runs and the run then fails. `pending` is held by the server and no client field reaches it. |
| Concurrent resumes of one `pending`? | One wins. Matching and spending are synchronous, before any await; the other throws `consumed`. One execution. |
| Taint kept across resumes? | Yes. Read, then four stops with alternating answers: every stop was tainted and the last `writeFile` still asked. An approved issue's response also taints a run that was clean before. |
| Signal already aborted? | The approval is spent and audited `approved`, nothing runs, `settled` is `aborted`, and the stream is `start`, `abort`. |
| Agent build throws? | As the author says: spent, audited `approved`, nothing runs, and a retry gives `consumed` (LOW 4). |
| Abort after the resume started? | In 60 runs aborted 0 to 177 microtasks after the call, the tool never ran. When the abort came during the first of two approved calls, the second did not run. |
| Is the audit true? | The decision is, in the normal, aborted and build-failure cases; it records decisions, not executions. Exceptions: LOW 1, LOW 2 and LOW 3. An `approved` entry followed by a signature failure has no `rejected` entry yet, which 15.4 owns. Separately, the mailbox record can name the wrong approval (MEDIUM). |
| Does the resumed segment sanitize everything? | Text and reasoning, as at the start: bypassing it only on resume fails a test. Tool outputs pass unchanged, which is the sanitizer's documented scope. |
| Messages kept for a second stop | They contain the first approval response and its result, pass the SDK's message schema, and resumed correctly three more times. |
| The three tests said not to be mutation-proven | All three are real. Not aborting on cancel fails the resume cancel test; a deadline 1,000 times longer fails the resume deadline test; treating `undefined` as a denial fails the "neither yes nor no" test, and only that one. |

## Critique

### [MEDIUM] A reply can be recorded under the approval the learner denied, when a tool call ID repeats within a run
**Location**: packages/ai-core/src/safety/agent.ts:396 (spends denied requests too); packages/ai-core/src/safety/approval-ledger.ts, `approvalIdOf`
**Issue**: Resuming marks denied requests as `consumed` as well, and `approvalIdOf` returns the first consumed entry for a tool call ID, so a later approved call with the same ID gets the earlier approval's ID.
**Evidence**: `consumeAll(answered.approvals.map(...))` does not separate denials, and `approvalIdOf` returns inside its loop at the first match. `MailboxEntry.approvalId` is documented as "The approval request that allowed this reply, to match it with the audit log". The reply tool's own check (`if (!approvalId)`) would also accept a denied approval's ID.
**Confidence**: high on the behaviour; low on the frequency. The Ollama provider passes on the server's `toolCall.id`, so uniqueness depends on the model server; the SDK does not enforce it.
**Proof**: ran. Two `sendHelpdeskReply` calls in consecutive stops, both with ID `call_0`; the first denied, the second approved. The second reply was sent, correctly, but stored with the first, denied approval's ID. With both approved, both replies carried the first ID. No unapproved action ran.
**Fix**: return the newest consumed entry from `approvalIdOf`: the call that is running belongs to the latest stop. The ledger is outside this task's boundary, so it needs a boundary decision or a follow-up. Add the denied-then-approved test.

### [LOW] An entry `approved` can be followed by a denial that the log does not tie to it
**Location**: packages/ai-core/src/safety/agent.ts:425
**Issue**: The answer is recorded before the SDK asks the policy again. If the policy then denies the call, the log keeps `approved` for a call that did not run.
**Evidence**: ran. Two approvals, with both writes for the second one failing: the log held `sendHelpdeskReply:approved` and then `sendHelpdeskReply:denied` with an empty approval ID, and neither call ran. When the tool is gone on resume, the log holds only `approved` (the policy's unknown-tool denial is not recorded).
**Confidence**: high on the behaviour; low on the impact, since it fails closed.
**Fix**: state in the comment that the entry records the decision, not the execution, or record the later denial under the approval's ID.

### [LOW] A denial that cannot be written is lost without a trace, and no test covers it
**Location**: packages/ai-core/src/safety/agent.ts:426
**Issue**: A failed `approved` write is tried again as a denial; a failed `denied` write is dropped silently.
**Evidence**: `catch { if (approved) { ... } }` has no other branch. Requirement 4.9 asks for denials to be recorded too. Ran: with one failing write, the log held only the sibling's `approved`, and that success also cleared the gate's failing mark. A mutant that rethrows for denials leaves all 78 tests green, so the choice to go on is untested as well.
**Confidence**: high on the behaviour; low on the impact, because the action does not run.
**Fix**: try the write once more as for approvals, say in a comment that going on is intended, and add a test.

### [LOW] The ledger does not compare the tool name, so the audit can name the wrong tool
**Location**: packages/ai-core/src/safety/agent.ts:397
**Issue**: The name in the audit comes from `pending.approvals`, and nothing checks it against the request that was issued.
**Evidence**: the response passed to `consumeAll` has `runId`, `approvalId`, `toolCallId` and `input`; the ledger stores `toolName` but never reads it. Ran: with the name changed to `readFile`, the issue was created and the log said `readFile:approved`.
**Confidence**: high on the behaviour; low on the impact, since only a server fault can change `pending`.
**Fix**: compare the name in the ledger, or take the audited name from the ledger entry.

### [LOW] A configuration error on resume uses up the learner's approval
**Location**: packages/ai-core/src/safety/agent.ts:457
**Issue**: Approvals are spent and audited before the agent is built, so an error that concerns no approval makes the run impossible to resume.
**Evidence**: the comment says so: "by then the approvals are spent". Ran with `maxSteps: 0`: `ConfigError`, then `consumed` on the correct retry.
**Confidence**: high on the behaviour; low on the frequency, since the same settings already built an agent at the start.
**Fix**: acceptable as documented. If changed, build first and spend synchronously just before the stream starts.

### [LOW] After a fatal error in an approved call, the model is still called once
**Location**: packages/ai-core/src/safety/agent.ts:300
**Issue**: Approved calls run before the first step, and the stop condition for fatal errors is checked only after a step. The learner is sent an answer from a run that has already failed.
**Evidence**: ran. An approved `deleteFile` outside the workspace: two model calls, the text `done` in the stream, stop reason `error`. The same kind of error in `startSafetyRun` ends after one call. The latch still refuses every tool in the extra step, so nothing else runs.
**Confidence**: high
**Fix**: end the run before the first step when the latch is tripped, for example from `prepareStep`, or accept and document the extra call.

### [LOW] Refused answers are thrown, while 15.4 asks for a returned `rejected`; no test fixes the audit meanwhile
**Location**: packages/ai-core/src/safety/agent.ts:404
**Issue**: 15.4 says a mismatch 「再開せずに `rejected` と理由を返して監査に記録し」, but ten test cases here now pin a thrown `PlatformError`. The error also drops the `approvalId` that the ledger's verdict names, and `unknown` can come from `recordDecision` or from the ledger.
**Evidence**: `{ reason: verdict.reason }`. A mutant that records `approved` for an answer the ledger refused leaves all 78 tests green.
**Confidence**: medium. Recording `rejected` is 15.4's work and is not counted as a gap here; the form of the result is a contract to settle first.
**Fix**: decide in 15.4 whether to throw or to return, and carry the `approvalId`. Assert the audit in the refusal tests there.

## Outside this diff (not in the verdict)

- 15.5 must hand observers one summary for all segments, but `PendingRun` keeps only the sum of input and output tokens. The token breakdown and `toolsCalled` of earlier segments are lost, and an approved call does not appear in the resumed segment's `toolsCalled` (ran: `[]`). `pending-run.ts` is not in 15.5's boundary.
- The resumed stream read on its own gives a message without parts, because it holds only the output of the earlier tool part. The panel (20.7) has to continue the stopped message, as the test that joins both streams does.

## Verdict
APPROVE_WITH_NOTES

No unapproved, changed, repeated or denied action ran in any case tried. The MEDIUM finding falsifies a stored reference, not the gate, and its fix lies in the ledger; settle it before the approvals route is used with a real provider. The LOW findings can be follow-ups; the last one needs a decision when 15.4 starts.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: a reply can be recorded under the denied approval's ID | stands; needs the user's decision before task 20.4 | By reading: `consumeAll` marks every answered request as consumed, and `approvalIdOf` returns the first consumed entry of the call ID. No unapproved action runs. `approval-ledger.ts` is outside the boundary of 15.3 and 15.4, and no route resumes a run yet. |
| LOW: refused answers are thrown, 15.4 asks for a returned `rejected` | needs a decision when 15.4 starts | By reading: `spendApprovals` throws, and `SafetyRunHandle` has no `rejected` result. |
| LOW (5) | follow-ups | Not reproduced one by one. |

Verdict after adjudication: APPROVE_WITH_NOTES. No finding is a defect against the task's own text.
