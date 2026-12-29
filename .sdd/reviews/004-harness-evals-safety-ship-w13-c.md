HEAD: 9e998a65935c1b244087f571e30c612052e3d9b2

codex unavailable: provider HTTP 525. This is the fallback review by a Claude subagent, so it is a same-family review.

Target: `git diff 8e4e497...HEAD` for tasks 14.5 (`5dfdf1a`) and 20.11 (`89e0d90`). Both commits stay inside their `_Boundary:_`, and no dependency was added. All probes, builds and mutations ran in a copy of the repository under the session scratchpad; the checkout was not changed.

## Critique

### [MEDIUM] The `model-routing` workflow has no step spans, and without a traced caller one run is two traces

**Location**: packages/ai-core/src/workflows/model-tier.ts:100 (`routeByDifficulty`), called from packages/ai-core/src/workflows/demos.ts:339
**Issue**: `routeByDifficulty` is one of the seven shipped workflow demos, but its classification and its answer are not wrapped in `withSpan`, so requirement 5.1 is not met for it.
**Evidence**: Requirement 5.1: 「LLM 呼び出し、ツール実行、ワークフローの各ステップを、親子関係を持つ OpenTelemetry 形式のスパンとして出力する」. It makes no exception for this workflow. `WORKFLOW_DEMO_NAMES` lists `"model-routing"`. The plan maps 5.1 to 「ワークフローの計装」, but its file table and task 14.5 name only five files and leave out `model-tier.ts`. The worker therefore kept to the task; the gap is in the plan and the task. The spec stands, so the code has to change, after the boundary is extended.
**Confidence**: high
**Proof**: Run. Each demo ran in `mock` mode with an in-memory exporter and no traced caller. `model-routing` gave 2 traces and 0 `workflow.*` spans; the other six gave 1 trace and 3 to 11 `workflow.*` spans. Through `POST /api/workflows` on a production build, the run is in one trace only because Next.js's request span is the parent; its two `invoke_agent` spans hang directly under "executing api route", with nothing to tell the classification from the answer.
**Fix**: Extend the boundary to `model-tier.ts` (plan file table and a task), wrap the run in one span and each of the two calls in a child span, with only the closed values `difficulty` / `tier` as attributes, and add the tree test beside the others in `span.test.ts`.

### [LOW] Next.js spans export full URLs with their query strings, also with `TRACE_RECORD_CONTENT=false`

**Location**: apps/web/instrumentation.ts:59; packages/ai-core/src/observability/redact.ts:16-41
**Issue**: Registering the global provider also turns on the framework's own spans, which carry the request target and the URL of every global `fetch`. The redacting processor removes configured secrets and credential shapes from them, but does not treat a query string as content.
**Evidence**: Next.js 16.5.3 sets `'http.target': req.url` on the request span, and for `fetch` puts the URL in the span name and in `http.url`. `BODY_KEYS` / `BODY_PREFIXES` list only `gen_ai.*` and `ai.*` keys. The processor's comment says callers must not put free text in names, but here the caller is the framework.
**Confidence**: high that the text is exported; medium on the impact. I found no shipped path that puts content or a secret in such a URL: the app's only query parameter is `status` on `/api/helpdesk/tickets`, and arXiv, weather and article requests use `node:http(s)` through `createGuardedFetch`, which makes no `fetch` span. I did not check which URLs `youtubei.js` requests or whether they pass through the patched `fetch`.
**Proof**: Run, on a production build with `TRACE_RECORD_CONTENT=false` and a local collector. `GET /chat?q=USER_TYPED_TEXT&key=changeme` was exported as `http.target` unchanged. A probe route added to the copy, calling the global `fetch`, was exported as the span name `fetch GET http://127.0.0.1:14199/api/query?search_query=MODEL_WRITTEN_QUERY_TEXT` and as `http.url`.
**Fix**: With `recordContent: false`, cut the query string from `http.target`, `http.url` and URL-shaped span names in the redacting processor. The plan's list of body attributes would need the same addition, so this is a small design decision.

### [LOW] Spans of the last seconds are lost when the web server stops

**Location**: apps/web/instrumentation.ts:62-64
**Issue**: `register` discards the `TracingHandle`, so nothing in the web app calls `shutdown()`, the function that sends the buffered spans.
**Evidence**: `.then(({ startTracing }) => { startTracing(tracing); })` ignores the return value. `TracingHandle.shutdown` is documented as "Sends the spans still buffered, then stops the provider", and a `BatchSpanProcessor` holds them until its next timed batch. Neither the task nor the plan asks the web app to flush, so this is a gap against the intent of 5.3 and not a missed `_Done when:_`.
**Confidence**: high
**Proof**: Run. A `parallel-voting` run answered 200, the server got SIGTERM right after, and the collector received 0 of its spans. The same kind of run followed by a wait of several seconds was exported in full.
**Fix**: Keep the handle and call `shutdown()` once on SIGTERM / SIGINT, or state in the module docs that the last few seconds are lost when the server is stopped.

### [LOW] `orchestrate` changed behaviour for a worker that throws synchronously, also with tracing off

**Location**: packages/ai-core/src/workflows/orchestrator-workers.ts:89-98
**Issue**: The task says results do not change while tracing is off. One case does: a worker that throws before it returns a promise used to reject the whole run and is now a recorded failure.
**Evidence**: The function's doc comment says "A worker that fails does not stop the others; the failure is recorded in `results`. When every worker fails there is nothing to synthesize and the run fails." The new behaviour matches that comment and the old one did not, so I judge it a latent bug fixed, not a regression. The shipped worker returns the promise of an `async` function (`stageText`), so no shipped path changes. The commit message does not mention it.
**Confidence**: high
**Proof**: Run. The old and new workflow sources were compared in 22 scenarios with tracing off (see "Risk triggers"). Only the two with a synchronous throw differed. One worker throwing: old, the raw error rejects the run and the third worker never starts; new, `completed, failed, completed`. All workers throwing: old, the raw error; new, `WorkflowStepError` for `workers`.
**Fix**: Keep the new behaviour and its test, and record the change in the PR description.

### [LOW] Framework start-up spans add dozens of one-span traces to the collector

**Location**: apps/web/instrumentation.ts:59
**Issue**: Every server start exports about 40 single-span traces that no requirement asks for, and every page view adds one more, so agent runs are harder to find in the trace list.
**Evidence**: Requirement 5.1 asks for LLM calls, tool runs and workflow steps. Requirement 5.3 (one run viewable as one trace) still holds, so this is noise and not a violation.
**Confidence**: high
**Proof**: Run. One `next start` exported "load instrumentation module", "register instrumentation" and 38 "load route module" spans, each as a trace of its own.
**Fix**: Decide whether to drop spans of the `next.js` scope that have no parent and are not requests, or explain in module 4-4's docs how to filter them.

### [LOW] A refused or already-aborted workflow run leaves a failed trace, unlike a refused help-desk run

**Location**: packages/ai-core/src/workflows/evaluator-optimizer.ts:108; packages/ai-core/src/workflows/parallelization.ts:60
**Issue**: `evaluateAndOptimize` checks its limits inside the root span, and `parallelSections` checks the abort signal inside it, so a run that never started appears as a failed trace. `runHelpdesk` checks both before the span and has a test for that.
**Evidence**: `return withSpan("workflow.evaluator_optimizer", {}, () => runRounds(params));`, with `resolveWorkflowLimits` and the limit checks inside `runRounds`.
**Confidence**: high on the behaviour, low on whether it matters: no requirement covers refused runs.
**Proof**: Run. `maxIterations: 0` exported one `workflow.evaluator_optimizer` span; a pre-aborted `parallelSections` exported one `workflow.sectioning` span.
**Fix**: Optional. Move the checks before the root span, or leave it as it is.

## Risk triggers

**Same behaviour with tracing off**: yes, except for the synchronous throw above. I ran the sources of `8e4e497` and of HEAD side by side in 22 workflow scenarios (success, failure, synchronous throw, abort before and during a run, timeout, limits, call order) and compared results, call logs and errors: 20 were identical. The help desk was not in that comparison; for it I rely on the diff, which only wraps calls and moves no check, store write or event, and on its existing tests, which the diff does not touch and which pass.

**Exactly one trace per run**: yes for the five instrumented patterns (six demos) and for the help desk. A streamed `POST /api/helpdesk` on the production build also gave one trace with plan, two execute and decide pairs, and the answer under `helpdesk.run`. `model-routing` is the exception (MEDIUM above).

**No free text in our spans**: confirmed. Attributes are counts, indexes, a boolean and a predefined route key. With `recordContent: false`, a failing section whose name and error text were both user text exported only `exception.type`. With content recording on, the section name does reach the span through the `WorkflowStepError` message, which the plan treats as content.

**Start in `register`**:
- One start under concurrent and repeated calls, and validation first: confirmed by the tests and by mutation.
- Nothing loaded in the edge runtime: the edge chunks of a production build contain no `opentelemetry` text.
- No secret in the start error: message, `cause` and stack are clean, and the server log showed only `trace-start-failed: TypeError`.
- `next build` passes, and `next.config.ts` is rightly unchanged: the plan was revised after the S-4 measurement, although the text of task 20.11 still mentions `serverExternalPackages`.

**Refusing to start when tracing fails to start**: right, in my judgement. Requirement 5.5 is about a collector that cannot be reached, and that still only warns. Tracing is off by default, and of six exporter settings I tried, the validation rejected two and the other four started, so I found no setting that reaches this path. A start failure would then mean a defect, and hiding it would hide missing traces. With a forced failure, `next start` stays alive and answers 500.

## Test integrity

- `src/observability src/workflows src/helpdesk`: 691 passed, 0 failed, 0 skipped. With default options the command exits non-zero, because the global coverage threshold applies to a partial run. `instrumentation.test.ts`: 18 passed.
- 19 mutations, all detected. They include every `_Prove:_` item: chain step span removed, help-desk plan span removed, `withSpan` skipping `fn` when off (125 failures), no `startTracing`, a start on every `register`, and an enabled config passed while disabled. The others removed further spans, exported free text, leaked the error message or its cause, dropped the runtime guard, imported the module statically, and did not await the start.
- No skipped, empty or always-true tests found. The expected span trees are written out by hand and compared whole.
- Not run: the whole gate, the E2E suite, `next dev`, and a real Langfuse.

## Verdict

APPROVE_WITH_NOTES

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: `routeByDifficulty` has no spans | stands; follow-up | `workflows/model-tier.ts` contains no `withSpan`. The file is outside the task's boundary. |
| LOW: `orchestrate` treats a synchronous throw as a failed result | accepted | It is what the function's doc comment says, and a test fixes it. |
| LOW (4) | follow-ups | Not reproduced one by one. |

Verdict after adjudication: APPROVE_WITH_NOTES.

Later the same day the user asked for the MEDIUM finding to be fixed; see `-e-fix.md`.
