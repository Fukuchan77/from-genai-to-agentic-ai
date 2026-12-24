HEAD: 9a298dd1bcc293f634768aaf0d06dfdcd120748e

codex unavailable: provider HTTP 525. This is the fallback review by a Claude subagent in a fresh context, so it is a same-family review and may share the author's blind spots.

Target: the uncommitted working-tree diff (`git diff HEAD`) for task 14.4. Risk trigger: none (ship review).

## What was run

- `src/observability`: 149 tests pass (span 22, index 6, redact 84, tracing 37). `tsc --noEmit` for `ai-core` exits 0. `biome ci` on the directory is clean.
- Mutations replayed on scratch copies of `span.ts` and `span.test.ts` (control: 22 pass). Failure counts match `pdca/do.md` for the 12 replayed: no context 6, swallow 7, no record 6, no session ID 3, ignore `traceParent` 2, `fn(undefined)` 4, no stop reason 3, observer on the active span 3, forget `madeIn` 1, only `madeIn` 1, join the caller's trace 1, no `end` 18.
- Probes against the real modules, kept in `/private/tmp/claude-501/s/667313391891/scratchpad/14.4-review/` (`a.probe.ts`, `b.probe.ts`). IDs P1-P10, Q1 and Q2 below refer to them.
- Not run: `mise run gate`; `spec-refs.sh` (the file is not executable here; a grep of the added code for spec paths, IDs and TODO/FIXME found nothing); any real collector.

Behaviour that held up:

- Three concurrent runs sharing one outside observer each got their own attributes (P6).
- Nested runs each got their own summary (P9).
- A real abort from another context was recorded when the observer was made inside the run (P7).
- A stream read from `ROOT_CONTEXT` kept its spans under the run while `fn` waited for `done` (P7).
- No provider, stopped provider and malformed `traceParent` behave as documented (existing tests; P10 stops the provider mid-run).

The changed code files are inside the task's `_Boundary:_`, and no dependency was added.

## Critique

### [MEDIUM] `withSpan` attributes can export body text with `recordContent: false`, and the doc comment warns only about the name
**Location**: packages/ai-core/src/observability/span.ts:26
**Issue**: Caller-chosen attribute keys are not in the redactor's body list, so a prompt or output passed as an attribute is exported even when content recording is off; the comment implies only the name is unsafe.
**Evidence**: "The name must be fixed text. Free text (a prompt, a tool argument) in a name is not removed before export." `isBodyAttribute` in `redact.ts` matches only fixed `gen_ai.*`, `ai.*` and error keys. Requirement 5.4 makes recording of prompt, argument and output bodies switchable.
**Confidence**: high on the behaviour; medium on the impact, since no production caller exists yet. Task 14.5 adds the first ones.
**Proof**: ran (P2). `withSpan("step", { question: "PRIVATE PROMPT" }, ...)` with `recordContent: false` exported `question: "PRIVATE PROMPT"`.
**Fix**: before 14.5, say in the comment that attribute values must not hold body text unless the key is one the redactor drops. No redactor change is needed for this task.

### [LOW] The observer prefers an ended run span over the live one
**Location**: packages/ai-core/src/observability/span.ts:80
**Issue**: An observer made in a segment that stopped for approval, then used when the resumed segment ends, writes to the ended span; the attributes are lost silently although a live run span is active.
**Evidence**: `(madeIn ?? runSpanOf(context.active()))?.setAttributes({`
**Confidence**: high on the behaviour; low that a caller will do this. Plan C12 reports one merged summary at the end of a resumed run, but nothing says the observer is carried over.
**Proof**: ran (P1). Neither the `start` nor the `resume` span has any `agent.run.*` attribute.
**Fix**: use `madeIn` only while `madeIn.isRecording()`, otherwise the active run span; or have 15.5 make the observer inside each segment, and say so in the comment.

### [LOW] The code does not say that `fn` must stay pending until the stream is read
**Location**: packages/ai-core/src/observability/span.ts:48
**Issue**: A caller that returns a stream from `fn` ends the run span early and loses the outcome. This is recorded only in `pdca/do.md`, which is archived with the spec.
**Evidence**: the comment covers the trace, the traceparent, naming and exceptions, not the span's lifetime. AGENTS.md asks that facts a maintainer needs go into the code or docs.
**Confidence**: high
**Proof**: ran (P8). The `early` span has only `langfuse.session.id`; its AI SDK children are still exported in the same trace.
**Fix**: add one sentence to the comments of `withRunSpan` and `withSpan`.

### [LOW] Aborts and timeouts are recorded as exception type "20" and "23"
**Location**: packages/ai-core/src/observability/span.ts:115
**Issue**: OpenTelemetry uses `error.code` as the type when it is set, and `DOMException` has legacy numeric codes, so with `recordContent: false` the only thing left to identify an abort is "20".
**Evidence**: `span.recordException(error);`. The AI SDK integration passes `name: error.name` instead, so the same error is typed differently on sibling spans. A string `code` is also exported as it is (prior: free text in `Error.name` was lowered to LOW).
**Confidence**: high
**Proof**: ran (P3). `exception.type` was "20" for `AbortError`, "23" for `TimeoutError`, and "FREE TEXT PROMPT" for an error with that `code`.
**Fix**: pass `{ name: error.name, message: error.message, stack: error.stack }`. This drops a `PlatformError` code as the type, which the 14.6 handoff note mentions, so using `code` only for `PlatformError` is an alternative.

### [LOW] A failure while recording replaces the caller's error
**Location**: packages/ai-core/src/observability/span.ts:106
**Issue**: If `recordFailure` throws, the original error is lost, against "rethrown unchanged".
**Evidence**: `recordFailure(span, error);` runs unguarded before `throw error;`.
**Confidence**: high on the mechanism; low that it occurs, since it needs an error whose fields cannot be read or stringified.
**Proof**: ran (P5). An error with `code: Object.create(null)` came back as `TypeError: exception.code.toString is not a function`.
**Fix**: passing only name, message and stack, as in the finding above, removes this case. A separate guard is optional.

### [LOW] A run that ends in `error` leaves its root span without an error status or code
**Location**: packages/ai-core/src/observability/span.ts:78
**Issue**: `GuardedAgent.done` resolves for a failed run, so `withRunSpan` sees no exception; the root span stays UNSET and only `agent.run.stop_reason` shows the failure. `summary.error.code`, a closed set, is dropped.
**Evidence**: `onRunEnd({ stopReason, steps, totalTokens, elapsedMs }) {`
**Confidence**: high on the behaviour. This is not a deviation: the task lists only those four values.
**Proof**: ran (Q1). `run` has status code 0 while `invoke_agent`, `step 1` and `chat` have code 2.
**Fix**: undecided, needs a plan decision. If wanted, set the ERROR status without a message.

### [LOW] A run span cannot be placed under a `withSpan` span
**Location**: packages/ai-core/src/observability/span.ts:59
**Issue**: `withRunSpan` ignores the active span and `withSpan` gives no traceparent, so a run inside a `withSpan` session is at best that session's sibling. Task 17.10 wraps each session in `withSpan`, while the handoff note suggests `withRunSpan` per session.
**Evidence**: `options.traceParent === undefined ? ROOT_CONTEXT : propagation.extract(...)`. The separate trace is a recorded decision in the Implementation Notes, but plan C17 does not mention it.
**Confidence**: high on the behaviour; medium that 17.10 is affected.
**Proof**: ran (Q2). `run-inner` and `session` both have `run-outer` as parent.
**Fix**: no code change now. Before 17.10, decide which wrapper a session uses, and add the separate-trace rule to plan C17.

### [LOW] An unsampled `traceParent` turns off tracing for the whole resumed run
**Location**: packages/ai-core/src/observability/span.ts:62
**Issue**: A valid value with flags `00` is honoured by the parent-based sampler, so neither the run nor its children are exported. The comment only describes unreadable values.
**Evidence**: "The span continues that trace; a value that cannot be read starts a new one."
**Confidence**: high on the behaviour; low on relevance. It is correct W3C behaviour, and the platform stores only its own values, which are sampled by default.
**Proof**: ran (P4). No spans were exported, and `fn` received a traceparent ending in `-00`.
**Fix**: none required; optionally mention it in the comment.

### [LOW] No test covers an unusable `traceParent` while the caller is traced
**Location**: packages/ai-core/src/observability/span.test.ts:234
**Issue**: The unusable-parent cases run without an active span, so a regression that falls back to the caller's trace would pass.
**Evidence**: replacing `propagation.extract(ROOT_CONTEXT` with `propagation.extract(context.active()` leaves all 22 tests green. The current code is correct.
**Confidence**: high
**Proof**: ran, on scratch copies.
**Fix**: wrap that case in `withSpan("request", ...)` and keep the assertion that `run` has no parent.

### [LOW] Two behaviours the design depends on are tested only indirectly
**Location**: packages/ai-core/src/observability/span.test.ts:300
**Issue**: The abort case calls `onRunEnd` by hand under `ROOT_CONTEXT` instead of aborting a guarded agent, and no test runs two runs concurrently with one shared observer.
**Evidence**: `context.with(ROOT_CONTEXT, () => observer.onRunEnd(SUMMARY));`
**Confidence**: medium
**Proof**: ran. Both behave correctly today (P6, P7), so this is a regression gap, not a defect.
**Fix**: optional; add one real-abort test, since abort is the stated reason for `madeIn`.

### [LOW] The no-provider observer test can fail only if something throws
**Location**: packages/ai-core/src/observability/span.test.ts:320
**Issue**: The final assertion does not depend on the observer: `trace.getActiveSpan()` is always undefined there because no context manager is registered.
**Evidence**: `expect(trace.getActiveSpan()).toBeUndefined();`
**Confidence**: medium
**Proof**: by reading, not run.
**Fix**: drop that assertion; the `resolves` check already covers "does not throw".

## Verdict
APPROVE_WITH_NOTES

The code meets the task's completion conditions, and the replayed mutation evidence is genuine. Handle the MEDIUM (a comment change) before task 14.5 adds the first callers. The LOW findings can be follow-ups.

## Hallucination Signal
forced: false

## Adjudication

Checked by the orchestrating session against the same tree. "Reproduced" means its own temporary test, since removed.

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: attributes with custom keys export body text | stands, MEDIUM; follow-up before 14.5 | Reproduced: `question` is exported with `recordContent: false`. No caller exists yet. |
| LOW: the observer prefers an ended run span | stands; follow-up for 15.5 | Reproduced: neither run span has the attributes. |
| LOW: the span's lifetime is not documented in the code | stands; follow-up before 15.2 | Reproduced: a run that ends after `fn` returned leaves no attributes. |
| LOW: aborts are typed "20" | stands; follow-up | Reproduced for `AbortError`. |
| LOW: a failure while recording replaces the error | stands; follow-up | Reproduced in part: with an unreadable `message` the span has neither the error status nor the event. The replaced error follows from the code. |
| LOW: a run that ends in `error` leaves the root span UNSET | stands; needs a plan decision | Reproduced. Not required by the task. |
| LOW: a run span cannot sit under a `withSpan` span | stands; needs a plan decision before 17.10 | Read in the code (`ROOT_CONTEXT`). |
| LOW: an unsampled `traceParent` turns export off | stands; no change needed | Reproduced: no span is exported. |
| LOW: no test of an unusable `traceParent` under a traced caller | stands; follow-up | Reproduced: the mutation leaves all 22 tests green. |
| LOW: real aborts and concurrent runs are tested only indirectly | stands; follow-up | Read in the test. |
| LOW: an assertion that is always true | stands; follow-up | Read in the test: no context manager is registered there. |

Verdict after adjudication: APPROVE_WITH_NOTES.
