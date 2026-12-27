HEAD: f7067e8

# Adversarial review: 004-harness-evals-safety, task 14.9

codex unavailable: its provider returns HTTP 525. This is a same-family review (Claude reviewing Claude), so shared blind spots are possible.

Diff: `git diff de0ae90 f7067e8` over the 14 files of the task (+1290/-261), all inside its boundary. No new dependency.

Risk trigger, "existing tests modified, and four shipped routes restructured": **explained away**.

- Modified tests: the changed signal assertion was made wrong by the new behaviour, and the guarantee is still tested (answer 5). The other edits to existing expectations add `safety.content.replayed: false` to exact-match attributes.
- Restructured routes: ignoring whitespace, the routes only gain the wrapper, the composed signal and the observer. With tracing off, 12 kinds of request gave the same status and body as `de0ae90`. One narrow difference remains (finding 1).

## What was run

All in the detached worktree at f7067e8. Every probe file and mutation was removed, and `git status` is clean.

- Tests: `agent/tools` 39, `mcp/chat` 25, `rag/agent` 26 and `mcp/compare` 18 passed. The three touched ai-core files: 266 passed. `tsc --noEmit` printed no errors for web and ai-core.
- 29 mutations: 28 killed. The survivor (`ran.add` after `run()` is called instead of before) is equivalent, because the output is converted only after the call settles.
- Probes on the real `POST` of `agent/tools`, with an in-memory exporter and OpenTelemetry's diagnostic log captured.
- The old route beside the new one, and the old `tool-set.ts` swapped in.

Not run: the full gate, the E2E suite, a real Next server. The probes ran on `agent/tools` only. The helper blocks of `mcp/chat` and `rag/agent` are the same text apart from the span name, and their own tests and mutations were run.

## Answers

### 1. Does the span close exactly once on every ending?

Yes. Each ending gave one exported run span, and no unhandled rejection.

| Ending | Stop reason on the span |
| --- | --- |
| completion; cancel after completion | `completed` |
| step limit (existing test) | `step-limit` |
| provider error; provider stream breaks (existing tests) | `error`, status ERROR |
| request abort; aborted before the start | `aborted` |
| cancel after one read; cancel of an unread response | `aborted` |
| client disconnect through Next's own `pipeToNodeResponse` | `aborted` |
| `tee`, one branch cancelled | `completed` (the other branch is still read) |
| failure before the stream exists | none, status ERROR (finding 2) |
| never read, model hangs, real clock, response dropped, forced GC | `timeout` at 1,509 to 1,524 ms with a 1,500 ms limit |
| never read, 5,000 deltas, same conditions | `timeout` at 1,500 to 1,502 ms |

- **Outliving the response**: a run nobody reads or cancels lasts until `maxDurationMs` (120 s by default), as before. After a failed setup, the agent's deadline listener also stays until then (finding 2).
- **Rejections**: `done` never rejects, and `.catch(reject)` handles the span promise in every case. After `resolve`, that `reject` does nothing.

### 2. Is the response unchanged with tracing off, and still returned at once?

Yes, except for finding 1.

- **Same status, headers and body as `de0ae90`**: completion, step limit, provider error, history with a detection, already aborted, bad tool part (400), unknown model (400), wrong content type (415), bad JSON (400).
- **Same status and body**: broken provider stream (the reader gets the same error), abort while a tool runs. A history that reuses the call ID with other content also matched, but that run used the new `tool-set.ts` on both sides.
- **Returned at once**: with a model that never answers, `POST` still returned 200.
- **Order of checks**: unchanged in all four routes. `guardRequest` is untouched and runs first. Model, embedding and database resolution, tool set, agent and history validation follow in the old order.

### 3. Can a caller influence the mark, hide a detection, or write to the span?

Not in any case tried.

| History sent (two real searches follow) | Events marked `true` / `false` |
| --- | --- |
| one result, its own ID | 1 / 2 |
| one result under the ID the model will reuse, other content | 1 / 2 |
| two results under that ID, different content | 2 / 2 |
| 150 results, same ID or own IDs | 126 / 2, 24 dropped |
| a forged approved call under that ID | no step ran, the stream ended in an error |

- The history is converted before any tool runs, so it is always marked as replayed.
- A span keeps 128 events and drops the oldest. A flood of history therefore evicts replays, not this turn's detections, which come last.
- A marker placed in the call IDs, a tool name, the output and the text reached no attribute, event or name of the run span. It reached only `gen_ai.input.messages` on the AI SDK's own spans, which held the messages before this task and is dropped when content recording is off.
- A malformed data URL puts caller text in the error status of the SDK's `invoke_agent` span, not the run span. The content setting drops status messages too.

### 4. Same ID and same content: taken in twice?

Yes. The second turn gave `warnings=2 events=[true,false]`; the old `tool-set.ts` gave one warning and one event. The event now says correctly that this turn made a detection of its own.

The screen still behaves: it groups equal warnings, so nothing is drawn twice. It now shows the second turn's warning, which the old code hid. From the third turn it hides them again (finding 1).

### 5. Was the old assertion wrong, or a guarantee dropped?

The change made it wrong. The agent's signal is now `AbortSignal.any([requestSignal, cancelled.signal])`, so it cannot be `request.signal` itself.

The new test aborts the first request's controller and expects `[true, false]`. That covers both halves of the old guarantee: the request's abort reaches its own agent, and not the other one. Dropping `requestSignal` from the composition fails 5 tests.

### 6. Is `cancel` really called by the pinned Node version?

Yes, on v26.15.1. It is called for `reader.cancel()`, for an aborted `pipeTo` behind a second transform, and when the source errors. It is not called after a normal close.

Through Next's `pipeToNodeResponse`, a response `close` while a tool was running aborted the run with `aborted`. The source-error case does not relabel a failed run, because the run is finalised as `error` first.

### 7. Do the three copies differ in a way that matters?

No. The helper blocks (`createRunDefence`, `inRunSpan`) differ only in `RUN_SPAN_NAME`. The routes differ in what they check before the span opens (finding 3) and in how many endings their tests cover (finding 4).

## Critique

### [LOW] A reused call ID adds a warning to the response, and the screen still misses later ones
**Location**: packages/ai-core/src/aci/tool-set.ts:327 (`entry.replayed !== replayed`); apps/web/components/agent/ToolAgentPanel.tsx, `newInjectionWarningsByMessage`
**Issue**: when a turn's call has the ID and content of a call in the history, the response carries two `data-injection-warning` parts instead of one, even with tracing off. The done-when says the response does not change then.
**Evidence**: new `[turn 2] warnings=2 events=[true,false]`, old `[turn 2] warnings=1 events=[false]`. Warnings shown over four identical turns: new `[1,1,0,0]`, old `[1,0,0,0]`. From turn 3, two history entries with one ID and content count as one, so the total stays at 2 and the new detection is hidden.
**Confidence**: high for the behaviour, low for reaching it. Mock scenarios build fixed IDs (`<scenario>-<turn>-tool-<index>`); live providers normally send unique ones.
**Proof**: ask the same question four times with a model that always answers with `call-1`.
**Fix**: undecided. The new behaviour is the better one, so the smallest fix is to state the exception in the task's notes. The hidden warnings from turn 3 are in the screen's counting, which this task does not own.

### [LOW] After a failed setup, the agent stays armed and writes to a closed span
**Location**: apps/web/app/api/agent/tools/route.ts, `inRunSpan` and the agent created before `validateUIMessages`; same in `mcp/chat` and `rag/agent`
**Issue**: when the history does not validate, the span closes but the agent is never finalised. Its deadline fires up to 120 s later and the tracing observer writes to the ended span. The span has no stop reason.
**Evidence**: `Cannot execute the operation on ended Span`, once per attribute, in OpenTelemetry's diagnostic log after advancing the clock by `maxDurationMs`.
**Confidence**: high for the behaviour, low for its effect. The writes are ignored, and nothing is printed unless a diagnostic logger is set. The leftover deadline existed before this task.
**Proof**: send the 400 history, then advance the fake clock by 120,000 ms.
**Fix**: optional. Abort the run's own controller when `start` throws, or validate the history before creating the agent.

### [LOW] Which setup failures leave a span differs by route
**Location**: apps/web/app/api/mcp/chat/route.ts (`checkRequestedAllow` and `registry.toolsFor` before `inRunSpan`); apps/web/app/api/mcp/compare/route.ts (`gateway.resolve` before `runApproach`)
**Issue**: a refused model leaves a failed run span in `agent/tools`, `mcp/chat` and `rag/agent`, but none in `mcp/compare`. A refused allow-list in `mcp/chat` leaves none either.
**Evidence**: `const mcpTools = registry.toolsFor(...)` comes before `return await inRunSpan(...)`; `const resolved = await platform.gateway.resolve(...)` comes before the first `runApproach`.
**Confidence**: high for the difference, low that it is a defect. The done-when asks that an open span closes, and no span is open here.
**Proof**: read from the code; not run.
**Fix**: none needed. If traces should show refused requests, decide it for all four routes together.

### [LOW] Two of the three copies are tested on fewer endings
**Location**: apps/web/app/api/mcp/chat/route.test.ts:677; apps/web/app/api/rag/agent/route.test.ts:719
**Issue**: the span tests of `mcp/chat` and `rag/agent` cover completion, cancel, abort and a failed setup. The step limit, provider error, broken stream and deadline are tested only in `agent/tools`.
**Evidence**: four span tests in each of the two files, against twelve cases in `agent/tools`.
**Confidence**: high for the gap, low for its effect. The copies are identical today and all seven mutations were killed in each route.
**Proof**: a later edit to one copy that breaks only the provider-error ending would pass that route's span tests.
**Fix**: optional. Move the helpers to one file in `lib/server` in a later task, or add the provider-error case to both.

## Verdict
APPROVE_WITH_NOTES

The done-when holds in every case I ran, apart from the narrow exception in finding 1, where the new behaviour is the more accurate one.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW: a reused call ID adds a warning | accepted | Recorded in the task notes as an exception to "the response does not change". |
| Other LOW findings | stand; follow-up | No effect on the result of a run. |

Verdict after adjudication: APPROVE_WITH_NOTES.
