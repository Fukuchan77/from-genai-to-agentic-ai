HEAD: 1b4e951

# Adversarial review: 004-harness-evals-safety, task 14.8

codex unavailable: provider error page. This is a same-family review (Claude reviewing Claude), so shared blind spots are possible.

Diff: `git diff 08b9a7e fleet/004-harness-evals-safety/14.8` (6 files, +368/-9, all inside the task's boundary). No new dependency.

Risk trigger, "outside text next to exported telemetry": **explained away for the excerpt and the body** (neither reaches the exporter in any probe). It is **confirmed in a small form for the origin name**, which can hold model-written free text (finding 3).

## What was run

All in a detached scratch worktree at 1b4e951, now removed.

- The three touched test files: 166 passed. `tsc --noEmit` for ai-core printed no errors; `check:repo-rules`, `biome ci` on the two directories and `check:cli-start` passed.
- Six mutations, all killed: record removed (4 tests fail), excerpt added to an attribute (5), written with no findings (2), exception let through (3), recorded a second time after the log (3), over-long origin cut instead of omitted (3).
- Export probe: `startTracing` with an in-memory exporter, 10 hostile origins and a flood, content recording on and off.
- Span probes on the real `POST` of `agent/tools` and `mcp/compare`, called directly and inside Next 16.5.3's own tracer (`next/dist/server/lib/trace/tracer.js`), nested as Next nests them.
- Scratch variants of both routes with `withRunSpan`, over 10 endings. A nested-agent probe for the research shape. An import-graph walk.

Not run: the full gate, the E2E suite, a real Next server, `mcp/chat` and `rag/agent` (read only; they have the same stream structure as `agent/tools`). The Next results use its real tracer but a hand-written nesting, copied from `app-route/module.js` (`tracer.trace(AppRouteRouteHandlersSpan.runHandler, ...)`).

## Answers

### 1. Can the excerpt, the body or a secret reach the exporter?

Excerpt and body: no, with recording on or off. The body and excerpt markers were in no span name, attribute, event, link or status.

| Origin | Exported `safety.content.source` (same for on and off) |
| --- | --- |
| configured secret, with a quote and a backslash | `helpdesk-task:[REDACTED]` |
| `sk-` shape | `helpdesk-task:[REDACTED]` |
| 128 units ending in an `sk-` shape | `aaa...:[REDACTED]` |
| 128 units ending in a configured secret | `xxx...[REDACTED]` |
| 129 units | `[omitted: too long]` |
| `task_sk-A1b2...` (shape after a word character) | **unchanged** (finding 4) |
| 40 characters of personal data as a task ID | **unchanged** (finding 3) |

### 2. Can the record stop `ingest`, the log or the warning, or change their order?

No. It is synchronous, `findings` is a frozen array made by `ingest`, and the span calls are inside the `try`. A span whose `isRecording` or `addEvent` throws changes nothing. The order is taint, detect, span, log, warning. If the log then rejects the record, the span keeps an event for content that was never handed on, which is right for a detection record.

One limit, not a finding: a span keeps 128 events and drops the oldest. 200 detections on one span kept `s72` onward. I found no run that comes near this.

### 3. Is there really no live span, and what is the right design?

**Only when `POST` is called directly. Inside Next's tracer the claim is wrong** (finding 1).

| Route and content | Called directly | Inside Next's spans |
| --- | --- | --- |
| `agent/tools`, tool result of this turn | not recorded | not recorded (the handler span has ended) |
| `agent/tools`, history sent back next turn | not recorded | **recorded on Next's handler span** |
| `mcp/compare`, both runs | not recorded | **both recorded on Next's handler span** |

The research sub-agents do have a live span: in a nested-agent probe the event landed on the outer `execute_tool searchPapers` span.

A held `withRunSpan` works. With it the event landed on the run span for tool results and history, read by `text()`, by `pipeTo` and by a slow reader outside the span's context. Binding `ingest` to the run's context was not needed.

End signals for the streaming route:

| Ending | `agent.done` alone | `agent.done`, and stream cancel aborts the run |
| --- | --- | --- |
| completion | closed | closed, `completed` |
| step limit | not run | closed, `step-limit`, event kept |
| provider error | closed, ERROR | closed, ERROR, event kept |
| request abort | closed, `aborted` | closed, `aborted` |
| cancel without abort | **still open after 1 s** | closed, `aborted` |
| invalid history (400) | closed, ERROR | closed, ERROR |
| response never read | still open after 1 s | still open after 1 s |

The two open cases should end at `maxDurationMs`, by the documented contract of `done`; the probe used a fake clock, so I did not see that happen. Next aborts `request.signal` when the client disconnects, so cancel without abort needs another caller.

Smallest correct design:

- **Streaming routes (`agent/tools`, `mcp/chat`, `rag/agent`)**: run everything from model resolution on inside `withRunSpan(<fixed name>, { runId: <server-made id> }, ...)`. Hand the `Response` out through a promise as soon as the stream exists, then `await agent.done` before the callback returns. If the setup throws, let it reject both, so the span ends and the route still answers with `toErrorResponse`. Give the span promise a rejection handler.
- **Cancel**: pass `AbortSignal.any([request.signal, cancelled.signal])` to the agent and abort `cancelled` from a `cancel()` hook on the `TransformStream` in `defend`. Do not use "stream closed" as the only signal: an unread stream never closes.
- **Compare**: wrap each `runApproach` call in its own `withRunSpan`. Both are awaited, so no extra end signal is needed. Verified: two traces, one event each, `completed`, and `aborted` on abort.
- Make `createTracingObserver()` inside the span and pass it in `observers`, so the stop reason is recorded too.

### 4. Is the repeated record of history misleading?

Yes. The event for replayed history is identical to a new detection, so N later turns look like N more detections. Before run spans exist it is worse: under Next the replay is the only one recorded (finding 1). The client also sends the history, so a made-up tool result yields a real-looking event.

What would distinguish it is whether the tool ran in this run. `withModelOutput` in `aci/tool-set.ts` receives `toolCallId` and could remember the calls it executed, then pass a boolean such as `safety.content.replayed`. Prefer that to exporting the call ID: in history the ID is client-supplied text.

### 5. Import cycle, or OpenTelemetry in the client bundle?

Neither. `span.ts` has one runtime import, `@opentelemetry/api`; its imports from `agents` and `safety` are type-only and `verbatimModuleSyntax` is on. A module whose only runtime dependency is an external package cannot close a cycle. From the 25 `"use client"` files, 79 modules are reachable, and none is OpenTelemetry, `observability` or `safety/external-content`. This is a source-graph result; I did not build the bundle.

## Critique

### [MEDIUM] Under Next, the streaming routes lose the real detection and record its replay
**Location**: packages/ai-core/src/observability/span.ts:121 (`trace.getActiveSpan()`), reached from apps/web/app/api/agent/tools/route.ts, `mcp/compare/route.ts`, and by the same structure `mcp/chat` and `rag/agent`
**Issue**: the premise put to the user, that nothing is recorded in the four routes yet, does not hold inside Next's tracer: the turn that took the content in records nothing, the next turn records the replay on Next's `executing api route` span, and compare records both runs there.
**Evidence**: `[as merged|next|tool]` all spans `events=[]`; `[as merged|next|history]` `next handler ... events=[safety.injection_detected]`; `[compare|as merged|next]` `next handler` with two events.
**Confidence**: high for the tracer behaviour, medium for a deployed server (no real Next server was started)
**Proof**: a request that searches a poisoned page, then a follow-up. The first trace shows no detection and the second shows one, so a reader looks at the wrong request.
**Fix**: tell the user this before they decide, since it favours adding the run spans. Then apply the design in answer 3, with a route test that asserts the event is on the run's span. No change to the 14.8 files is needed.

### [LOW] A replayed detection cannot be told from a new one
**Location**: packages/ai-core/src/safety/external-content.ts:193; packages/ai-core/src/aci/tool-set.ts (`withModelOutput`)
**Issue**: every later turn that carries the same history records an identical event.
**Evidence**: the follow-up request, whose model called no tool, produced the same event name as the original call; `ingest` receives no call identity.
**Confidence**: high
**Proof**: `[held on done|text()|direct|history]` shows `probe.run ... events=[safety.injection_detected]` with no `execute_tool` span.
**Fix**: a server-derived `safety.content.replayed` boolean, as in answer 4. It needs `aci/tool-set.ts`, outside this boundary, so it belongs with the route decision.

### [LOW] A model-written task ID is exported even when content recording is off
**Location**: packages/ai-core/src/observability/span.ts:126; source built at packages/ai-core/src/helpdesk/replanner.ts:109
**Issue**: a task ID is any 1 to 40 characters (`plan-schema.ts:7`), so text from the inquiry can reach the collector with `recordContent: false`.
**Evidence**: an origin holding a name, a phone number and an address was exported unchanged with recording off. The existing help-desk spans use `workflow.step.index`, not the ID.
**Confidence**: medium (needs the model to write such an ID and the summary to match a pattern)
**Proof**: the `freeText40` row in answer 1. The task accepts model-written IDs with a length limit and redaction, so this is a residual risk, not a deviation.
**Fix**: undecided, for the user: accept and document it, or restrict task IDs to a short identifier pattern in the plan schema.

### [LOW] A key shape directly after a word character is not redacted (existing gap)
**Location**: packages/ai-core/src/helpdesk/credentials.ts, `KEY_SHAPES` (`/\bsk-.../`)
**Issue**: `\b` does not match between `_` and `s`, so `task_sk-...` is exported whole. Configured secret values are not affected.
**Evidence**: the `task_sk-A1b2...` row in answer 1.
**Confidence**: high for the behaviour, low for reaching it in practice
**Proof**: as above, with recording on and off.
**Fix**: not in this task. If taken up, replace the leading `\b` with a lookbehind that allows `_`, and check for false positives.

## Verdict
APPROVE_WITH_NOTES

The task's own code meets its done-when in every case I ran. The MEDIUM is about the routes outside its boundary and corrects a premise of the pending user decision.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: real detections are lost in the four routes, replays are recorded | moved to task 14.9 by the user | The user was told that the earlier statement was wrong before deciding. |
| LOW: a replay looks like a new detection | moved to task 14.9 | Same task. |
| LOW: task ID exported, `task_sk-` not redacted | stand; follow-up | Not reproduced again. |

Verdict after adjudication: APPROVE_WITH_NOTES.
