HEAD: cbe693001f01066e4f547e6de89ce6b4b69513f1

codex unavailable: provider error page (probe on 2026-12-26, as stated in the review brief). This is the fallback review by a Claude subagent, so it is a same-family review.

Target: task 20.9, `git diff 6d13d45..1bd4e05` (merged at `cbaf257`), plus `cbe6930`. Risk trigger: existing tests and generated fixtures were modified.

## What was run

All in a detached worktree at `cbe6930`, removed afterwards.

- The two stream test files and the research, helpdesk, rag, marketing, analysis and requirements route tests: 506 of 506 pass, including the comparisons with the generated SSE fixtures. `tsc --noEmit` for `apps/web`: clean.
- 10 mutants against the two stream test files and the research and helpdesk route tests (204 tests). All are caught (table below).
- Probes with hostile input: 8 samples split at every pair of positions, each ending normally and failing (13,456 streams); long lines; a 600,000-character answer; 60,000 random council statements; citations through `checkCitations` / `resolveCitations` and through `POST /api/research`; abort through `createUIMessageStream`; a warning written after close.
- `spec-refs.sh --base 6d13d45`: no violation printed.
- Not run: E2E (shared port, forbidden by the brief), `mise run gate`, `next build`. The answer to question 8 is from reading.

| Mutant | Failing tests |
|---|---|
| Warning not mapped: help desk / research | 6 / 6 |
| Report not sanitized | 2 |
| Card not shaped (unknown keys stay) | 4 |
| RAG stream / result / trace not sanitized | 7 / 1 / 1 |
| Draft marks not rewritten | 1 |
| Council result not sanitized | 2 |
| Cancel not passed to the events | 1 |

## Risk trigger

Explained away. Boundary: every changed file is in the declared boundary or in the two E2E files the user approved. No dependency was added.

- `rag-stream.test.ts`: `toBe(TRACE)` became `toEqual(TRACE)` because sanitizing returns a copy. Two deltas became one and the text is now compared as a whole. Both follow from the planned line/512-character buffering, not from hiding a failure.
- `rag-query.sse`: seven deltas became one, with the same text. `marketing-council.sse`: only the `<draft>` marks changed. Both match what the routes generate.

## Answers

1. **Strings that reach the browser.** Sanitized: help-desk plan, progress, result; warning `source`; figure alt, table, notice, analysis answer; research event details, report, warnings, gaps; requirements preview, verdict, questions; council turn, verdict, result; profile; recommendation; RAG stage, trace, answer text, result. Not sanitized: the attempt's `code`, `stdout`, `stderr`, `errorSummary`; the figure's `mediaType` and `base64` (type and size are checked); `agent` and `kind` of research events (closed lists); the usage parts, whose `byRole` keys are role names or catalog persona ids (in the council result the values pass the sanitizer, the keys never do). `errorText` is fixed text. 4.11 speaks of final and structured output, and the plan's C19 names 最終回答・レポート・カード. The attempt fields are an execution log, and `AttemptList.tsx` draws them as text nodes, so neither requires them. The exception is stated in the module comment.
2. **`sanitizeShaped`.** Correct today, not type-safe: the double cast switches the check off (LOW 4). Keys `pick` does not name are dropped silently, which is the intent; keys are kept where `sanitized()` is given a whole object (LOW 3). No card is rejected. A legitimate card can be shortened or emptied (MEDIUM 2).
3. **Council drafts.** The marks were shown raw before and are shown as `＜draft>` … `＜/draft>` now. `CouncilTimeline` never removed them and draws text nodes. The council reads the drafts from the original text, so rounds and `improvedDraft` are unaffected. Nothing can be smuggled: sanitizing runs after the rewriting, and 60,000 random statements left no script, no executable link and no text that a second pass would change. Marks in another spelling lose only their closing half (LOW 6).
4. **Streaming.** No unsafe text and no mismatch with `sanitizeText` of the whole text in 13,456 streams, so held text is sent exactly once, also on failure. On abort: `text-start`, the sanitized rest, then the error; the source was closed. Lines over 512 characters stay safe, but a script's content then appears as plain text and an open `<` or `[` appears as `&lt;` / `&#91;`; this is the documented C9 trade-off. 600,000 characters took 117 ms.
5. **Citations.** Yes, reproduced, also through the route (MEDIUM 1).
6. **Warnings.** None is lost before the first `plan`: it is written at once under its own id. `runHelpdesk` awaits its deliveries, and research emits synchronously. A write after close does not throw and is dropped, which can only concern a tool that outlived its run. No excerpt is sent. `source` is a tool name, `knowledge-base-titles`, or `helpdesk-task:<id>`; that id is model-written, checked by the core and sanitized here.
7. **`/api/requirements/sessions`.** Not in scope. The plan excludes the `/requirements` documents and says the dialogue is covered only because it passes `domain-stream`; this route does not. The effect is an inconsistency (LOW 5).
8. **E2E.** The stop test checks the same thing: the text at the hold is the same string as before, the later text must be absent before and after the stop, and `splitAnswerAfter` throws if the fixture changes shape. The accessibility test still scans a busy answer region without citation cards, but the answer text is now complete instead of partial. That does not weaken the scan.

## Critique

### [MEDIUM] 1. Sanitizing after the citation check brings back a citation the check would have removed
**Location**: apps/web/lib/server/domain-stream.ts, `writeResearchResult`; the order is set in packages/ai-core/src/research/supervisor.ts:286
**Issue**: The report is checked first and sanitized at the exit, so markup inside an ID or address hides it from the check and is then removed.
**Evidence**: `docs/modules/3-4-hierarchical-research.md`: 「集合に含まれない ID と、arXiv や既知の論文サイト（DOI など）へのリンクは除去します」.
**Confidence**: high
**Proof**: `手法 X は有効です (2412.<b></b>99999)。` gives no removal and no warning, and is shown as `(2412.99999)`. `[論文](https://arxiv.org/abs/<b></b>2412.99999)` is shown as a clean link, which `ReportView` makes clickable because the host is arXiv. Through `POST /api/research` with a hostile model, the report contained the link while its own warning section said 「2412.99999」 had been removed. Before this task the markup stayed visible. RAG has the same order: `[<b></b>9]` with two chunks is shown as `[9]` with `removedCitations: []`, and `[<b></b>2]` is shown as `[2]`, which `AnswerView` links to a card marked as not cited.
**Rating**: not HIGH. The model has to write markup inside an ID, nothing executes, and the check is documented as looking at shapes only (`2412.**99999**` already passed it).
**Fix**: Sanitize the text before `checkCitations` and before `resolveCitations`, as `runHelpdesk` does before its credential check, and keep the exit sanitizing. Both places are in ai-core, outside this task's boundary, so this needs a boundary decision.

### [MEDIUM] 2. An unclosed `<p`, `<a`, `<b` or `<s` cuts off the rest of a report, answer or title, with no sign of it (prior: LOW 21 in ship-w1-a, kept as intended)
**Location**: apps/web/lib/server/domain-stream.ts, `sanitizeShaped` (drops `removed`); apps/web/lib/server/rag-stream.ts; rule in packages/ai-core/src/safety/sanitize.ts
**Issue**: The rule was accepted for the sanitizer alone. This task applies it to whole reports, RAG answers, paper titles and table cells, where a comparison without spaces is ordinary text.
**Evidence**: `return sanitizeStructured(schema, input).value;` discards `removed`, so neither the page nor a log can tell.
**Confidence**: high on the behaviour, medium on how often it occurs
**Proof**: A report `# 要約\n\nn<p のときは…` followed by two more sections is sent as `# 要約\n\nn`. The RAG result is the same; with a longer answer, 805 characters were streamed and then replaced by a 7-character result. Titles: `Deciding when a<b in noisy data` becomes `Deciding when a`; `k<p and p>q bounds` becomes `kq bounds`. Table columns `<a>` and `<b>` become empty.
**Fix**: In the C9 rule, when a known name has no `>` and no attribute-like text after it, remove or escape only the `<`. If the rule stays, pass on `removed` so the page can say that something was taken out. This is a decision for the user.

### [LOW] 3. The RAG result and trace are sent without a field list
**Location**: apps/web/lib/server/rag-stream.ts, `ragParts`
**Issue**: `sanitized(event.result)` and `sanitized(event.trace)` keep every key, although the comment on `sanitized` says the caller has already copied the fields by name, and 4.11 asks for fields outside the schema to be removed.
**Evidence**: a `secretField` added to the result reached the stream.
**Confidence**: high; the impact is low because ai-core builds both objects, not the model
**Fix**: Copy the fields by name as `domain-stream.ts` does, or correct the comment.

### [LOW] 4. The stand-in schema is hidden behind a double cast
**Location**: apps/web/lib/server/domain-stream.ts, `sanitizeShaped`
**Issue**: `as unknown as Parameters<…>[0]` passes an object with only `safeParse` as a `ZodType`, and nothing is validated. If `sanitizeStructured` ever calls another method, every writer throws at run time and the compiler says nothing.
**Evidence**: `sanitize.ts:1390` calls only `safeParse` today; the tests would catch a change.
**Confidence**: high
**Fix**: Narrow the parameter of `sanitizeStructured` to `Pick<z.ZodType<T>, "safeParse">`, or export a function from ai-core that sanitizes a value already shaped.

### [LOW] 5. The first round of the requirements interview is not sanitized, later rounds are
**Location**: apps/web/app/api/requirements/sessions/route.ts, `Response.json({ sessionId, personas, questions })`
**Issue**: The same kind of model text is raw in round 1 and sanitized from round 2 on. Outside the plan's scope and this boundary; from reading, not run.
**Confidence**: high
**Fix**: Apply `sanitized` there in a later task, or note the exception in the plan.

### [LOW] 6. Draft marks in another spelling lose only the closing one
**Location**: apps/web/lib/server/domain-stream.ts, `showDraftMarks`
**Evidence**: `<DRAFT>案</DRAFT>` is shown as `<DRAFT>案`, and `<draft >案</draft >` as `<draft >案`. The council does not read these as drafts either, so only the display is affected.
**Confidence**: high
**Fix**: Match without case and with optional spaces, or leave it.

### [LOW] 7. An answer that sanitizing empties is still sent as a success
**Location**: apps/web/lib/server/domain-stream.ts, `writeAnalysisResult` and the help-desk `result` case
**Issue**: The analysis fallback text is chosen before sanitizing. The help desk checks for an empty answer with `sanitizeText`, while the exit uses `sanitizeStructured`, which also empties a bare executable URL.
**Evidence**: analysis text `<script>x</script>` gives `status: "succeeded", text: ""`. A help-desk result event with the answer `javascript:void(0)` gives `status: "resolved", answer: ""`; the plan says an emptied answer is escalated. The second was run on the streamer only, not through `runHelpdesk`.
**Confidence**: high for the streamers, medium for the full help-desk path
**Fix**: Show a fixed sentence when the sanitized text is blank, and use the same function for the check in ai-core.

## Verdict

APPROVE_WITH_NOTES

No CRITICAL or HIGH. The task does what its Done-when asks, and every mutant is caught. Decide MEDIUM 1 and MEDIUM 2 before the feature is finished; both fixes are in ai-core.

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1: citations checked before sanitizing | new task 19.4 | Reproduced: `2412.<b></b>99999` becomes `2412.99999`. User decision. |
| MEDIUM 2: text after an unclosed `<p` is lost | new task 5.3 | Reproduced: the rest of the text is gone. User decision. |
| LOW 3 to 7 | stand; follow-up | Not reproduced again. |

Verdict after adjudication: APPROVE_WITH_NOTES.
