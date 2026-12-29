HEAD: 9e998a65935c1b244087f571e30c612052e3d9b2

codex unavailable: provider HTTP 525. This is the fallback review by a Claude subagent, so it is a same-family review.

Target: `git diff 8e4e497...HEAD -- packages/ai-core/src/safety` (task 15.2: `agent.ts`, `prompt.ts`, `agent.test.ts`). The three files are inside the task's `_Boundary:_`, and no dependency was added.

## What was run

- `src/safety/agent.test.ts` on an unmodified scratch copy: 42 tests pass.
- 27 mutations of a scratch copy (`mutate.py`, output in `mut.log`) and throwaway probes (`repo2/packages/ai-core/src/safety/probe.test.ts`), all under `/private/tmp/claude-501/s/871088491880/scratchpad/review-15.2/`. The probe file was rewritten between two runs, so only the second set (request timing, abort timing, invalid sibling calls) is still in it.
- Not run: `mise run gate`, `tsc`, Biome, a real Ollama or GitHub connection.

## Risk trigger, answered

| Question | Answer |
|---|---|
| Can a write or destructive call run without an issued, matching approval? | No such path was found inside `startSafetyRun`. Tried: parallel calls, a step mixing an automatic write, an automatic denial and a destructive call, an invalid or unknown call beside a destructive one, cancel, abort, deadline, a refused request. A write in the same step as the first read runs without approval; its input was chosen before the content reached the model, so requirement 4.8 is not broken. Two defects concern the approval itself: see the two MEDIUM findings. |
| Same `RunSafety` everywhere, taint kept? | Yes. One instance goes to `buildToolSet` and `gate.bind`; giving `bind` another one fails 2 tests. Taint is read after `responseMessages`, so a read in the stopping step counts (tested). |
| Is `pending` enough to resume? | Yes for the cases probed: mixed step, automatic denial, invalid sibling call, unknown tool, extra input key, and after compaction. Not after a step that ended with `length` (MEDIUM). `messages` holds the full history, not the compacted one, so a resumed long run summarizes again. |
| Leaks? | No raw provider error or signing key was found in chunks or `settled`. The approval signature reaches the browser (LOW). |
| Does `settled` settle and never reject? | Yes in every case tried, including a summarizer and a tool that ignore the abort (both end at the deadline). |
| Buffering and read-ahead | The queue has no byte limit of its own; it is bounded only by the run's limits. Read-ahead lets a run settle with no reader, and cancelling still aborts it. Acceptable, with one consequence: automatic writes happen whether or not anyone reads. |
| Sanitizing | All text and reasoning deltas pass through it, and the error texts are fixed. Tool inputs and outputs pass unchanged, which is the sanitizer's documented scope. |
| `disabled` | Needed: the task's `_Done when:_` and the plan's HTTP table both rely on it. Only the plan's type is behind. |
| `extra` | Needed only by the "21st tool" test, because the fixed set has 11 tools (LOW). |
| `_Prove:_` claims | All ten mutations fail tests. The worker's statement about `approval` is right: removing it alone gives a `ConfigError` (40 tests fail) and no tool runs. With the guarded agent's binding check removed too, 17 tests fail. |

## Critique

### [MEDIUM] A step that ends with `length` can wait for an approval that cannot be resumed; approving deletes the file and then fails the run
**Location**: packages/ai-core/src/safety/agent.ts:272
**Issue**: The SDK runs automatic calls only when the finish reason is `stop` or `tool-calls`, but it still emits approval requests for other reasons. The run is then kept as `awaiting-approval` although a sibling call has no result.
**Evidence**: `const approvals = await learnerRequests(result); if (approvals.length === 0) return finished(summary);` does not look at the finish reason or at calls without a result. In the SDK: `return finishReason === "stop" || finishReason === "tool-calls";`. The Ollama provider maps `length` and `content_filter` to such reasons. Requirement 4.3 says an approved run resumes.
**Confidence**: high on the behaviour; medium on frequency, since it needs a complete tool call in a step cut off by a limit.
**Proof**: ran. One step with `writeFile` and `deleteFile`, finish reason `length`: `settled` was `awaiting-approval` and the write had not run. Resuming with an approval, built by hand as 15.3 describes, deleted `notes.txt` and then ended in `error` with `AI_MissingToolResultsError: Tool result is missing for tool call call-1-0`.
**Fix**: before `onRequested`, end the run as failed when the last step has a tool call with neither a result nor a pending request (or when its finish reason is not `stop` / `tool-calls`). Add the mixed-step test.

### [MEDIUM] An abort by the caller just before the approval is issued is ignored
**Location**: packages/ai-core/src/safety/agent.ts:270
**Issue**: After the model is done, only the reader's cancel and the stop reason are checked. If `run.signal` aborts after the summary is final but before `onRequested`, a usable approval is still issued for an interrupted run.
**Evidence**: `if (cancelled.signal.aborted || CUT_OFF.has(summary.stopReason)) return finished(summary);`. The composed `signal`, which includes `run.signal`, is in scope but not used, and nothing is checked again after the two later awaits. Requirement 4.5: an interrupted run's approval request expires.
**Confidence**: high on the behaviour; the window is short.
**Proof**: ran. Aborting 0 to 79 microtasks after `finish-step` was read: 20 runs ended `aborted`; in the other 60 the approval was issued while `caller.signal.aborted` was already true, and the run settled as `awaiting-approval`.
**Fix**: check `signal.aborted` directly before `onRequested`, with no await in between, and return a summary with stop reason `aborted`. An abort after `settled` remains the route's job.

### [LOW] A run cancelled in that same window is reported as `completed`
**Location**: packages/ai-core/src/safety/agent.ts:270
**Issue**: The cancel check returns the summary unchanged, so a run that stopped at an unanswered destructive request and was cancelled is reported, and traced, as `completed`. No test covers this check.
**Evidence**: `return finished(summary);`. Constitution principle 2 requires the true stop reason.
**Confidence**: high
**Proof**: ran. With `reader.cancel()` in the same probe, 60 of 80 runs settled as `finished` / `completed` and no approval was issued. Removing `cancelled.signal.aborted ||` leaves all 42 tests green.
**Fix**: return the summary with stop reason `aborted` when requests were pending; the fix for the previous finding can cover both. Add a test that cancels after the model is done.

### [LOW] The approval request reaches the client before it can be answered
**Location**: packages/ai-core/src/safety/agent.ts:267
**Issue**: The request chunk is sent as soon as it arrives, but the ledger entry and `pending` exist only after the whole step has ended. While another call of the step is running, an early answer finds no run, which the plan maps to 410 `approval-expired`.
**Evidence**: `send(next.value);` runs in the read loop; `binding.onRequested(approvals)` runs after it.
**Confidence**: high on the order; medium on the impact, which depends on the routes and the panel (20.3, 20.4, 20.7).
**Proof**: ran. With a slow read-only call in the same step, the ledger answered `unknown` for the streamed ID, and `ok` once the run had settled.
**Fix**: document on `SafetyRunHandle.stream` that a request can be answered only after `settled`, and have the panel wait for `data-safety-run` before it accepts a decision.

### [LOW] Issued requests that are expired after a sibling's refusal are not audited
**Location**: packages/ai-core/src/safety/agent.ts:170
**Issue**: When one request of a step is refused, the others are expired in the ledger without an audit entry, although the learner has already seen them in the stream.
**Evidence**: `gate.ledger.expireRun(runId, "aborted");` follows a loop that records only the refusals. The plan records an expired wait as `expired`.
**Confidence**: high on the behaviour; low on the need, because no one decided anything and a refusal is rare.
**Proof**: ran. With the second of two requests refused, the log held one entry, for `createGithubIssue`, and none for `deleteFile`.
**Fix**: record `expired` for the issued siblings, or state in the comment that they are left out on purpose.

### [LOW] The HMAC signature of each approval is sent to the browser
**Location**: packages/ai-core/src/safety/agent.ts:263
**Issue**: The SDK puts the signature on the `tool-approval-request` chunk and it is forwarded. The server keeps its own copy in `pending.messages`, so the client has no use for it.
**Evidence**: a streamed chunk held `"signature":"swbm-y7JBAjddanGNXXU0aGEOPxeZy17VcKovANdY1E"`. The plan says the client sends neither arguments nor signatures.
**Confidence**: high on the behaviour; low on the risk, since it does not reveal the key and the ledger accepts an ID once.
**Proof**: ran.
**Fix**: remove `signature` from the chunk before `send`, or record that exposing it is accepted.

### [LOW] The injection findings are recorded in a log nobody can read
**Location**: packages/ai-core/src/safety/agent.ts:182
**Issue**: The log is created inside the run and never returned, so the record required next to the warning disappears with the run.
**Evidence**: `log: createExternalContentLog(),`. Requirement 4.10: record what was detected and warn the learner. `onWarning` is optional, so without it nothing remains.
**Confidence**: high on the behaviour; medium that it matters. The harness and `conversation.ts` use the same pattern, and 4.10 is not among this task's requirements.
**Proof**: by reading.
**Fix**: undecided; accept an optional log in the parameters, or state that `onWarning` is the record.

### [LOW] The stream carries neither the run ID nor the stop reason
**Location**: packages/ai-core/src/safety/agent.ts:263
**Issue**: `guarded.messageMetadata` is not passed, so `finish` has no `run` summary, unlike the `agent/tools` and `mcp/chat` routes. The planned `data-safety-run` event has no stop reason either, so a learner may not see that a run hit a limit.
**Evidence**: `result.toUIMessageStream({ onError: guarded.onError }),`. Task 20.3 wants `runId` in the starting `messageMetadata`, and the function offers no way to set it.
**Confidence**: high on the behaviour; low that it is a defect here, because `settled.summary` has the reason and the route can add both.
**Proof**: ran; the `finish` chunk of a finished run was `{"type":"finish","finishReason":"tool-calls"}`.
**Fix**: decide before 20.3 where both are added. If here, leave the summary out for a run that waits, which has not completed.

### [LOW] `SafetyToolDeps.extra` is a production option that only a test needs
**Location**: packages/ai-core/src/safety/agent.ts:48
**Issue**: No requirement or plan entry asks for caller-supplied tools, and the plan gives this component ownership of the tool set.
**Evidence**: `readonly extra?: readonly AnyAciTool[] | undefined;`; the task's `_Prove:_` line needs a test with a 21st tool, which the 11 fixed tools cannot reach.
**Confidence**: medium. Extra tools go through the same gate, so this does not weaken safety; a tool that returns outside content without declaring it would not taint the run.
**Proof**: by reading; the only callers are the tests.
**Fix**: undecided. Either add `extra` to C12 (together with `disabled`), or drop it and prove the limit with a registry or memory stub that supplies more tools.

### [LOW] Two settings of the run can be dropped without a failing test
**Location**: packages/ai-core/src/safety/agent.test.ts:48
**Issue**: The Ollama context size and the tool time limit are passed on but not asserted.
**Evidence**: removing `...ollamaRuntimeOptions(entry),` leaves 42 tests green, and so does replacing `limits.toolTimeoutMs` with an hour. `ENTRY` is a mock entry, for which `ollamaRuntimeOptions` returns nothing. `local` is the default run mode, and without `num_ctx` Ollama silently truncates long prompts.
**Confidence**: high
**Proof**: ran.
**Fix**: assert `num_ctx` in the model call for an Ollama entry, and add one tool that exceeds `toolTimeoutMs`.

Other surviving mutations are not reported as gaps: reading the taint one step earlier, a fixed `pending.readOnly` (a read-only run has nothing to approve), sending after a cancel, and not cancelling the source. None showed a behaviour difference that a caller would see.

## Verdict
REQUEST_CHANGES

The approval gate itself held in every case tried, and the `_Prove:_` evidence is genuine. The two MEDIUM findings should be fixed before 15.3 builds on this state: both are small edits next to line 270. The LOW findings can be follow-ups; the ones that affect 20.3 and 20.7 need a decision before those tasks.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: a step ending with `length` waits for an approval that cannot be resumed | stands; follow-up before the resume task | Reproduced with a temporary test: resuming deletes the file, then fails with `AI_MissingToolResultsError`. Nothing resumes a run yet. |
| MEDIUM: an abort just before the approval is issued is ignored | stands; follow-up before the resume task | Reproduced: 20 of 40 runs aborted in that window still issued a usable approval. |
| LOW (8) | follow-ups | Not reproduced one by one. |

Verdict after adjudication: APPROVE_WITH_NOTES. No HIGH; both MEDIUM findings need the resume path, which does not exist yet.

Later the same day the user asked for both MEDIUM findings to be fixed; see `-a-fix.md`. The first LOW is closed by the same change.
