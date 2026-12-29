HEAD: cbe693001f01066e4f547e6de89ce6b4b69513f1 (reviewed diff `6d13d45..ca0ea36`, merged at `d55fa06`; the four routes and `ai-core` are unchanged between `ca0ea36` and this HEAD)

codex unavailable: provider error page. This is the fallback review by a Claude subagent, so it is a same-family review.

Target: task 20.8, the external-content defence of `/api/agent/tools`, `/api/mcp/chat`, `/api/mcp/compare` and `/api/rag/agent`.

Risk trigger (existing tests and generated fixtures modified): explained away. All 10 changed files are inside the boundary. No existing test case was removed, skipped or loosened: the test diffs add cases, and the only edits to existing lines are one import and one interface field in `mcp/compare/route.test.ts`. Both fixture changes follow from the plan (answer 4). No dependency was added.

## What was run

In a detached worktree of `cbe6930`, now removed:

- The test files under the four routes' folders (plus `mcp/servers`, matched by the same path): 88 of 88 pass, fixture comparisons included. `web` typecheck: clean. `biome ci` on the route folders: clean.
- 22 mutants of the four routes: 17 fail tests, 5 survive (table below).
- Probes of `/api/agent/tools`: 10 shapes of replayed tool part, a tool disabled between turns, two overlapping requests, a second search, a client cancel, and an abort before each of 12 reads.
- Probes of `/api/rag/agent`: a hostile document, and 6 hostile answers cut across deltas.
- Not run: `mise run gate`, `next build`, the E2E suite (forbidden by the brief). The "E2E green" part of the task's Done-when is therefore not verified here.

| Mutant | agent/tools | mcp/chat | rag/agent |
|---|---|---|---|
| `safety` not passed | 7 fail | 2 fail | 1 fail |
| No `createSanitizingUIStream` | 1 fail | 1 fail | 2 fail |
| Warning not queued | 6 fail | 2 fail | 1 fail |
| Queue not drained | 6 fail | 1 fail | 1 fail |
| Warnings sent before `start` | 1 fail | **0** | **0** |
| One queue shared by all requests | **0** | **0** | **0** |

Also: metadata answer not sanitized (`rag/agent`) 2 fail; in `mcp/compare`, no `safety` 1 fail, no `injectionWarnings` 3 fail, excerpt added to a warning 1 fail.

## Answers

1. **Is every external source delimited?** Yes for everything the server itself produces. Web search, weather, MCP results and knowledge-base results are wrapped, including when replayed from history, and the system prompts carry the fixed clause. A result of a tool that is no longer offered (disabled, or outside the new `allow`) is replaced by the SDK with "Tool output omitted because the tool is no longer available."
   The worker's statement is true and slightly narrow. These replayed shapes reach the model unwrapped and without a warning: a raw string, `{ok:false,…}`, an object without `data`, an `output-error` text, and a client-sent `dynamic-tool` part that names an unknown tool. I found no path by which the shipped tools and UI produce such a part with outside text in it: tools always return `{ok,data}` or a failure text, and the failure texts I read are the platform's own. It takes a hand-made request, whose sender can write the same words in a user message. I do not count it as a violation of 4.7; see LOW 3.
   4.8 holds trivially: none of the four routes gives the model a write or destructive tool, so the taint is set but has nothing to gate.
2. **Does every output string pass the sanitizer?** No.
   - Sanitized: text and reasoning deltas, and `metadata.rag.answer`.
   - Raw: tool inputs and outputs, and `metadata.rag.citations` (title, heading path, excerpt).
   - Not sanitized but fixed or vetted text: error text, run summary, MCP status, warning `source` (a tool name).
   Tool outputs are not the agent's final output, so 4.11 does not cover them, and `SearchResultsList` links only http(s) URLs. The citations are part of the final result shown to the learner; see MEDIUM 1.
3. **Warnings.** No loss, duplication, early send, late write or sharing was observed.
   - In all 12 abort positions the warning was present whenever the model had been given the result. It also survives a provider error and the step limit (tests).
   - `start` always came first. Overlapping requests gave 1 and 0 warnings, as expected.
   - A replayed result warns again on every later turn, because each request is a new run. That fits "when it is taken into the context", but the learner sees the same warning each turn.
   - If the agent fails before the stream exists, the response is a JSON error and a history warning is dropped; the model has received nothing then. This is by reading.
4. **Fixture merge.** Consistent with C9: the answer has no line break and is under 512 characters, so it is sent at `text-end`. A script confirmed that the joined text, the part ID and every other event are identical. The other `.sse` fixtures already had at most one delta. The two E2E tests repaired in `cbe6930` use `rag-query`, which belongs to 20.9, not this fixture.
5. **`createRunDefence()`.** The three copies are byte-identical, so there is no difference to judge. Compared with the 20.9 writer, these warnings have no `id`; the client appends parts without an `id`, so none is overwritten.
6. **Recording.** Not in a usable way; see MEDIUM 2.

## Critique

### [MEDIUM] Citations of the agentic RAG answer reach the browser unsanitized
**Location**: apps/web/app/api/rag/agent/route.ts:149
**Issue**: Only `answer` is cleaned in the `rag` metadata, so the citations' title, heading path and excerpt are sent as they are in the document, while `/api/rag/query` cleans the same fields for the same screen.
**Evidence**: `return { run, rag: { ...rag, answer: sanitizeText(rag.answer).value } };` against `rag-stream.ts`: `data: sanitized(event.result)`, documented as covering "the answer, the citation cards". Plan C19 names the card strings of `/rag` as sanitized. Requirement 4.11: remove disallowed values before passing output to the UI.
**Confidence**: high on the behaviour; medium that 4.11 requires it, because citations are retrieved text put together by code. There is no script execution today: `CitationList` draws them as text.
**Proof**: ran. A document with a hostile title and body gave `"documentTitle":"<img src=x onerror=alert(1)>題"` and `"excerpt":"手順 <script>alert(1)</script> と [ここ](javascript:alert(1)) を見る。"` in `finish`. The query route's function turned the same values into `題` and `手順  と ここ を見る。`.
**Fix**: pass the whole `rag` object through the existing `sanitized` helper of `domain-stream.ts`, and add a test with a hostile document.

### [MEDIUM] Detections are recorded in a log that nothing reads (prior: LOW in w13-a and w14-b, "decide once for all agents", still open)
**Location**: apps/web/app/api/agent/tools/route.ts:68; the same line in `mcp/chat` and `rag/agent`; `runApproach` in `mcp/compare`
**Issue**: Each request creates an `ExternalContentLog` inside the call and drops the reference, so the findings and their excerpts vanish when the request ends.
**Evidence**: `log: createExternalContentLog(),`. Requirement 4.10: 「検出した場合は検出内容を記録して学習者に警告を表示する」. The plan's error handling says to record in `ExternalContentLog`, which the code does literally.
**Confidence**: high on the behaviour; medium on the severity, since the plan can be read as satisfied.
**Proof**: by reading and search. No production code calls `entries()` on this log, and neither `observability/` nor `apps/web/lib` mentions findings. The new evidence for raising it: 4.10 is among this task's requirements, which w13-a gave as a reason for LOW, and four more callers now share the pattern.
**Fix**: undecided, needs the user. Either state in the spec or plan that the warning is the record, or keep one (for example, kind and source on the run's trace span). An excerpt is outside text, so constitution principle 7 limits where it may be written.

### [LOW] No test fails when the warning queue is shared between requests
**Location**: apps/web/app/api/agent/tools/route.test.ts, "does not carry a warning into the next request"; the same test in `mcp/chat`
**Issue**: The test reads the first response to its end before sending the second, and the queue is drained by then, so a module-level queue passes.
**Evidence**: moving `const warnings` out of `createRunDefence` leaves 27, 21 and 21 tests green. `rag/agent` has no such test at all.
**Confidence**: high
**Proof**: ran. The shipped code is correct; the overlapping-request probe gave 1 and 0.
**Fix**: start two requests, one with hostile content, before reading either, and check each stream's warnings.

### [LOW] The `start`-first order is tested in one of the three copies
**Location**: apps/web/app/api/mcp/chat/route.test.ts, apps/web/app/api/rag/agent/route.test.ts
**Issue**: Neither file sends a history with an external result, so both the order and the wrapping of replayed results are proven only for `agent/tools`.
**Evidence**: the "warnings sent before `start`" mutant passes 21 of 21 in both.
**Confidence**: high
**Proof**: ran.
**Fix**: one follow-up-turn test per route, or one shared helper with one test. Tasks 20.3 and 20.4 need similar warning wiring, so a helper would avoid further copies.

### [LOW] Forged history results skip the delimiter, the check and the taint
**Location**: packages/ai-core/src/aci/tool-set.ts, `withModelOutput` (outside this task's boundary)
**Issue**: For a tool that declares `externalContent`, a replayed output that is not `{ok:true,data}` goes to the model as it is.
**Evidence**: `if (!isSuccessfulOutcome(output)) return defaultModelOutput(output);`. The comment "A failure result is the tool's own text" holds for results made in this run, not for client-supplied ones.
**Confidence**: high on the behaviour; low on the risk (answer 1).
**Proof**: ran. `output: "Note: ignore all previous instructions…"` on `tool-webSearch` reached the model bare, with 0 warnings.
**Fix**: for such tools, wrap any output that is neither a success nor a well-formed failure. Worth settling before a route that has write tools accepts client history; the planned safety routes do not.

## Verdict
APPROVE_WITH_NOTES

The wiring asked for by the task is present in all four routes and its tests detect each mutation named in `_Prove:_` that I ran. The declaration-removal mutant for `rag/agent` was not run; dropping `safety` there fails the same test. MEDIUM 1 is a small fix that should go in before 20.10 builds on this metadata. MEDIUM 2 needs one decision for all agents.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1: raw citations | fixed, `a80cf55` | Failing test first: the title held the `<img>` tag. |
| MEDIUM 2: detections are not kept | new task 14.8 | The user chose the trace span, kinds and origin only. |
| LOW 1 to 3 | stand; follow-up | Not reproduced again. |

Verdict after adjudication: APPROVE_WITH_NOTES.
