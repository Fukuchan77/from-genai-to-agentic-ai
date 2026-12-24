HEAD: 23b91b3f1a0bb471fc8a1423e183f6662362ebd9

codex unavailable: provider HTTP 525. This is a fallback re-review by a Claude subagent, so it is a same-family review. The same subagent wrote the first review (`-ship-w12.md`), so its context is not fresh either.

Target: only the uncommitted follow-up diff (`span.ts`, `span.test.ts`, `plan.md`, `tasks.md`) for task 14.4. Earlier LOW findings are recorded as follow-ups and are not repeated.

## What was run

- `src/observability`: 155 tests pass (span 28). `tsc --noEmit` for `ai-core` exits 0. The gate was not rerun; the coordinator reports it green on this tree.
- Mutations of the new rule, on scratch copies (control: 28 pass): remove the status 1 fails; always ERROR 5 fail; also ERROR for `aborted` 1 fails; error message in the status 1 fails; error message as an attribute 0 fail; error message as an event 0 fail.
- Probe of the planned harness shape (`c.probe.ts` in `/private/tmp/claude-501/s/667313391891/scratchpad/14.4-review/`): an outer run span and two session run spans with the outer traceparent.

## Decisions against the diff

1. **`error` marks the run span as failed, without error text: done.** Only `error` does so; the tests cover all six stop reasons. If `fn` later throws as well, the thrown error's message becomes the status message, as for any exception (ran).
2. **Harness sessions in `withRunSpan`: the wording matches the code.** In the probe both sessions were children of the outer span in one trace with the same session ID, each kept its own outcome, and a failed session did not mark the outer span or its sibling. Both new `_Prove:_` mutations for 17.10 describe what the code would do.
3. **`withSpan` comment: done.** It now covers attribute values, which resolves the earlier MEDIUM.

The code change is limited to these points and stays inside the 14.4 boundary.

## Critique

### [LOW] Plan and task do not say which span the Initializer's runs use
**Location**: specs/004-harness-evals-safety/tasks.md:864 (also plan.md:265)
**Issue**: Requirements 2.2 and 2.7 use "session" for the Worker, so the new wording leaves the Initializer open. An observer made for it in the outer span writes its outcome there, as if it were the whole harness run's. `runInitializer` can also make two agent runs with the same `observers`, so the second overwrites the first, and wrapping the call in one `withRunSpan` would not prevent that. An ERROR status set by the first run would also stay, because the observer never clears it.
**Evidence**: "各セッションは外側の traceparent と同じ `runId` を渡した `withRunSpan` で包む"; `while (runs.length < MAX_RUNS)` and `observers: params.observers` in `harness/initializer.ts`.
**Confidence**: high that the wording leaves it open; medium that it matters.
**Proof**: ran for the outer span: it showed the simulated Initializer's `completed` and step count. The overwrite between its two runs and the lasting status are from reading.
**Fix**: before 17.10, state how the Initializer is wrapped, and accept or avoid the overwrite on regeneration.

### [LOW] The "without error text" test checks only the status
**Location**: packages/ai-core/src/observability/span.test.ts:312
**Issue**: Writing the error message as an attribute or an event would pass every test, although the test name promises no error text. The current code does neither.
**Evidence**: `expect(run.status).toEqual({ code: SpanStatusCode.ERROR });` and one attribute check on `agent.run.stop_reason`.
**Confidence**: high
**Proof**: ran. Both mutations left all 28 tests green.
**Fix**: also assert that `run.events` is empty and that the serialised attributes do not contain "fixed learner text".

### [LOW] Plan C17 still limits the free-text rule to names
**Location**: specs/004-harness-evals-safety/plan.md:312
**Issue**: The code comment now forbids body text in `withSpan` attribute values, but C17 and task 14.5, which adds the first callers, do not mention it.
**Evidence**: "名前の中の自由文は見分けられないので、呼び出し側は名前に自由文を入れない。"
**Confidence**: high
**Proof**: by reading.
**Fix**: add attribute values to that sentence in C17.

### [LOW] The `traceParent` comment describes only a resumed run
**Location**: packages/ai-core/src/observability/span.ts:44
**Issue**: The plan now also uses `traceParent` to put a section under an outer run span that is still open, but the comment speaks only of an earlier part of the run.
**Evidence**: "The W3C traceparent an earlier part of the run was given."
**Confidence**: high
**Proof**: by reading; the nested use itself works (ran).
**Fix**: add "or the enclosing run's" to the comment.

### [LOW] The source of the shared harness `runId` is not stated
**Location**: specs/004-harness-evals-safety/plan.md:265
**Issue**: `runHarness` takes no `runId`, and the Initializer and Worker each generate their own internally for the approval gate, so "the same `runId`" must be a new ID that differs from those.
**Evidence**: `const runId = \`harness-worker-${randomUUID()}\`;` in `harness/worker.ts`; no `runId` in the `runHarness` parameters of C14.
**Confidence**: medium
**Proof**: by reading.
**Fix**: say in C14 or 17.10 that `runHarness` generates one trace run ID.

### [LOW] `pdca/do.md` still lists the settled points as open
**Location**: specs/004-harness-evals-safety/pdca/do.md:15
**Issue**: The wave 12 entry lists both decisions as waiting and the `withSpan` comment as a follow-up, and says the code has not changed since the gate run it cites.
**Evidence**: "学習者の判断を待つもの: `error` で終わった run のルートスパンをエラー状態にするか。…"; "その後コードは変えていない"
**Confidence**: high
**Proof**: by reading; `do.md` is not in this diff.
**Fix**: record the decisions, the fix, its RED/PROVE evidence and the new gate result when the fix is logged.

## Verdict
APPROVE_WITH_NOTES

The diff implements the three decisions correctly, and nothing new broke in the checks above. None of the LOW findings blocks the commit; settle the Initializer wording before 17.10.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| The span of the Initializer's runs is not decided | stands, LOW; for the learner before 17.10 | `MAX_RUNS = 2` with one `params.observers` in `initializer.ts`. |
| The test checks only the span status | stands, LOW; fixed | The test now compares all attributes and the events; both surviving mutations fail it. |
| Plan C17 limits the free-text rule to names | stands, LOW; fixed | The sentence now covers `withSpan` attributes. |
| The `traceParent` comment describes only a resumed run | stands, LOW; follow-up | Read in the code. |
| "The same `runId`" has no stated source | stands, LOW; for the learner before 17.10 | `initializer.ts` and `worker.ts` each generate their own. |
| `do.md` lists the decisions as open | stands, LOW; fixed | A new entry records the decisions and the fix. |

Verdict after adjudication: APPROVE_WITH_NOTES.
