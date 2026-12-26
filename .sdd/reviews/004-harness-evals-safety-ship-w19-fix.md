HEAD: 1b4e951be54aeedc357f44d1b4fb1235cc45898f plus `/Users/Shared/codes/.sdd-fleet/w19-fix.patch` (uncommitted)

# Re-review of the wave 19 fixes

codex unavailable: provider error page. This is a same-family review (Claude reviewing Claude).

Scope: the fix patch only. Risk trigger: approval state, sanitizer rules and existing tests changed.

## What was run

All in a detached worktree of 1b4e951 with the patch applied, one Vitest process at a time, `nice`; removed afterwards. No web server, no E2E, no `mise run gate`, no typecheck or Biome.

- Existing tests: `graduate` 30 passed; web `safety/runs/route` and `domain-stream` 133 passed; `sanitize` 159, `query.db` 21, `supervisor` 48 and `citations` 141 passed.
- Six route probes: partial decision, later wait, abort after full delivery, cancel after `[DONE]`, cancel after the request, a throwing audit log.
- Citation loops: 60,000 random reports and 150,000 random answers. The main case again through the real `runResearch`, on the old and the new code.
- Warning section: 2.5 million random reports, each sanitized again as the exit does.
- Sanitizer: 2.39 million random texts and 499,510 random streams, parsed with jsdom. Old rules used as the oracle on the new output of the whole-text runs.
- Timing at 200k / 400k / 800k characters.
- `graduate`: 23 cell texts and 9 document shapes against the private row check, and the real README. The command itself was not run with fabricated evidence.
- 10 mutations (below).

| Mutation | Result |
|---|---|
| Route: `cancel` does not discard | 1 failed |
| Route: no abort listener | 1 failed |
| Route: failed save does not expire | 1 failed |
| Route: error text passed on raw | 1 failed |
| RAG: old stop condition | 1 failed |
| Research: old stop condition | 7 failed (my edit also changed which text is returned) |
| Warning section attached as it is | 1 failed |
| Blank-line limit off | 1 failed |
| Blank-line limit only for unclosed tags | 1 failed |
| `neutralize` adds a space before an existing space | **0 failed** (cosmetic) |

## State of each finding

| Finding | State | Evidence |
|---|---|---|
| a, MEDIUM 1: later `name =` deletes the rest | **Partly closed** | A later paragraph no longer counts: the reported text is kept whole. An assignment in the same paragraph or code block still deletes everything after it (MEDIUM 2) |
| a, MEDIUM 2: the check stops one round early | **Closed, with a regression** | `嘘 [[7]9]。` gives `嘘。` and `[7, 9]`; `[[9]1, 9]` gives `[1]`; `2412.(2412.11111)99999` is removed and warned about. The new condition can empty a whole report (MEDIUM 1) |
| a, MEDIUM 3: the exit changes the warning section | **Closed** | 0 of 2.5 million reports changed at the exit; the full-width form was used in 2,385 of them |
| a, MEDIUM 4: `&lt;` shown to the learner | **Closed** for `<`, by the user's decision | No `&lt;` is produced any more. `&#91;` and `&#93;` still are, for text held past 512 characters or cut by a boundary |
| b, MEDIUM 1: approval stays valid after a cut-off | **Closed** | Cancel and abort after the save both expire the run and write one `expired` entry |
| b, LOW 2: failed save leaves the entry issued | **Closed** | One `expired` entry, and the error still reaches the client |
| b, LOW 4: failed run shown as "unexpected" | **Closed** | The error parses to `provider-unavailable` |
| c, MEDIUM 3: `graduate` accepts unconfirmed rows | **Partly closed** | The reported cells, other sections and indented code are refused. `<pre>`, `未確認です`, `（未確認）` and `` `TODO` `` are accepted (LOW 3) |

## Answers

**1. Route.**
- *Partial decision, or a later wait of the same run*: yes, the handler expires both, because `discard` goes by run ID only (LOW 1). It needs the first response to be still unfinished, so the window is short.
- *Fully delivered*: safe in Next.js. Its request signal does not abort once `response.writableFinished` is true (read in the installed `next-request.js`). A cancel after `[DONE]` left the run in place. The handler itself has no guard: an abort after a full read did expire the run in my probe.
- *Listener*: no leak found by reading. It is `once`, and it hangs on the request's own signal, so it goes with the request.
- *Uncaught exception*: none. With an audit log that throws, the abort raised nothing and the run was gone.
- *Old error text*: no consumer. `/safety` has no panel yet, and the only safety fixture is `safety-awaiting.sse`, whose test passes.

**2. Citations.**
- *Both loops end*: yes. After the fifth changing check the text becomes empty, and an empty text settles at once.
- *Harmless text emptied*: yes in research (MEDIUM 1). In RAG, 0 of 150,000.
- *Order of `removedCitations`*: order of removal, without duplicates. `嘘 [[9]7]。後 [8]。` gives `[9, 8, 7]`: the joined one comes last. Sensible for the one sentence that shows it.
- *Section changed by the exit*: no case found.

**3. Sanitizer.**
- *Live tag*: none that the old rules would have removed. The old rules removed nothing from any of the 2.39 million new outputs. The elements jsdom still found have odd names that the old rules also keep (LOW 5).
- *Second pass*: 0 changes, whole text and stream.
- *Whole text against stream*: the paragraph case gives the same result in both. A sign cut by a step boundary gets a space the whole text would not: `Map<` + `string, number>` becomes `Map< string, number>`. Cosmetic.
- *Code and Markdown*: `Map<a, b>`, `` `a<b` `` and `<https://…>` are unchanged. A table row with `n<p` and a later `alpha = 0.1` still loses cells, as before (MEDIUM 2). An autolink that is cut by a boundary or is longer than 512 characters gets a space and stops being a link; it did not work before either.
- *Real tags with a blank line inside* now stay as inert text, `< img\n\nsrc=x onerror=alert(1)>`. Safe.
- *Time*: linear. The slowest shape took 16 / 33 / 80 ms.

**4. graduate.** All five task rows of the real README are found, and so is a new row at the end of that table. A real record can be refused and a false one accepted; see LOW 3 and LOW 4.

**5. Changed tests.** Still strict: `&lt;` became `< ` one for one, and the error test is stricter than before. One new test proves nothing (LOW 2).

## Critique

### [MEDIUM] 1. One unverified ID at the start of a line, followed by `)`, now empties the whole report
**Location**: `packages/ai-core/src/research/supervisor.ts`, `checkSanitizedCitations` (new stop condition); cause in `packages/ai-core/src/research/citations.ts`, `withBrackets`
**Issue**: `withBrackets` treats the start of a line as an opening bracket, so the removal duplicates the line and leaves the ID in place. The old loop stopped there. The new one repeats, the text never settles, and the whole report is replaced by nothing.
**Evidence**: `OPENING.indexOf(line.charAt(-1))` is `indexOf("")`, which is 0. This is the older LOW of report a, whose effect was one duplicated line.
**Confidence**: high
**Proof**: `runResearch` with a normal report holding the line `2412.99999) と 2401.01234 を比較した。`, then a conclusion.
- Before the fix: the report is kept, with that line duplicated.
- After the fix: only the 「引用の確認」 section is left. Its warning says the sentence was kept (「文は残しています」).

It needs a fetched paper in the same sentence. A bracket wrapped over two lines, `(2401.01234,` then `2412.99999) と 2401.01234 …`, does it too, and so does an arXiv address in place of the ID. 42 of 60,000 random reports were emptied.
**Fix**: in `withBrackets`, return the bracketed span only when `mention.start > 0` and `mention.end < line.length`. I tried this in my copy: 0 of the same 60,000 were emptied, and the 189 `citations` and `supervisor` tests pass. `citations.ts` is outside this patch, so the boundary needs that file. Add the line above as a test.

### [MEDIUM] 2. An assignment in the same paragraph or code block still deletes every later paragraph
**Location**: `packages/ai-core/src/safety/sanitize.ts`, `removeHtmlTags`: `const end = close === -1 ? text.length : close + 1`
**Issue**: the blank line limits where an attribute is looked for, but not how far the cut goes.
**Evidence**: the new comment says that prose after a blank line is not read as part of the tag, yet it is removed with it. The new test pins only the one-paragraph form (`n<p\nalpha = 0.1` gives `n`).
**Confidence**: high. Older behaviour, not a regression; the task text allows removal when an attribute form follows.
**Proof**:
- `n<p の場合は、正則化の強さ alpha = 0.1 を使う。\n\n結論は三つある。\n\n以上。` gives `n`.
- A code block with `if (a<b && c) {` and `x = 1;`, followed by two paragraphs, ends at `if (a`.
- With a `>` in a later paragraph, everything up to it goes.

**Fix**: for these known names, end the cut at the blank line when that comes before the `>`. What stays has no `<`, so it is plain text. I did not try this.

### [LOW] 1. The cut-off handler goes by run ID, not by the wait it belongs to
**Location**: `apps/web/app/api/safety/runs/route.ts`, `discard`
**Issue**: `registry.take(runId)` takes whatever is stored under the ID, also a run put back with a partial decision or a later wait after a resume.
**Evidence**: ran at the handler level. A run with one of two approvals answered was expired, and so was a second wait stored under the same ID.
**Confidence**: high on the behaviour, low on the impact: the first response must still be unfinished, and its last parts are sent together with the approval request. Expiring is the safe direction.
**Fix**: before 20.4 builds on it, compare the stored value with the one this response saved, and leave any other alone. `get` it, compare `pending`, then `take`.

### [LOW] 2. The test for a fully read stream cannot fail
**Location**: `apps/web/app/api/safety/runs/route.test.ts`, "keeps a run whose stream was read to the end"
**Issue**: after `response.text()` the body is locked, so `cancel()` rejects and never reaches the route; `.catch(() => undefined)` hides it.
**Evidence**: the probe printed `rejected TypeError [ERR_INVALID_STATE]: Invalid state: ReadableStream is locked`.
**Confidence**: high
**Fix**: read with a reader up to `[DONE]`, then call `reader.cancel()`. That form kept the run in my probe.

### [LOW] 3. `graduate` still accepts common ways of saying "not confirmed"
**Location**: `packages/eval-suite/src/cli/graduate.ts`, `NOT_YET` and `hasBrokenChangeRecord`
**Issue**: a placeholder followed by a letter, or behind a bracket or Markdown mark, counts as filled in.
**Evidence**: accepted: `未確認です`, `未確認のため後で記入`, `未実施のため`, `（未確認）`, `**未確認**`, `` `TODO` ``, `TODO後で`, `_TBD_`. Also accepted: a row inside `<pre>`, a row without a date, and a two-column table inside the section.
**Confidence**: high
**Fix**: strip leading brackets and Markdown marks before the test, and require a date in the last column, as report c proposed. The date alone refuses the two-column table.

### [LOW] 4. `graduate` can refuse a real record
**Location**: same
**Issue**: two shapes that were accepted before are now refused.
**Evidence**:
- A real observation that begins with one of the words and a space or a hyphen: `N/A が画面に出る`, `TODO コメントが残る`, `未確認 の引用が残る`.
- A README with CRLF line ends: `.` does not match `\r`, so the heading is never found. The real README converted to CRLF lost `safety-denied-delete`.

The refusal does not name the heading the row must stand under.
**Confidence**: high on the behaviour, low on how often it happens
**Fix**: test the heading on the line without its `\r`, and name the section in the message.

### [LOW] 5. A tag with an odd name and a spaced handler survives (older)
**Location**: `packages/ai-core/src/safety/sanitize.ts`, `plausibleName && spacedHandlers…`
**Issue**: `<script[r]:  onfocus =1'>` is kept, and jsdom parses it as an unknown element with an `onfocus` attribute.
**Evidence**: seen in the random runs; the old rules keep the same text. The rule's comment gives the reason: `i<n; once = 3` must stay.
**Confidence**: high on the behaviour. No effect in this app, whose views show text and not HTML.
**Fix**: none needed now; a follow-up if the text is ever rendered as HTML.

## Verdict

REQUEST_CHANGES

MEDIUM 1 comes from this fix and has a one-line remedy, but in a file outside the patch. MEDIUM 2 is what remains of an accepted finding: fix it now or record it as a limit. The LOW findings do not block. LOW 1 is best settled before 20.4.

## Hallucination Signal

forced: false

## Round two

HEAD: 1b4e951be54aeedc357f44d1b4fb1235cc45898f plus `/Users/Shared/codes/.sdd-fleet/w19-fix-round2.patch` (uncommitted). Same-family review again; codex unavailable: provider error page.

**The patch is incomplete.** It was announced as holding the round-one changes too, but it lacks four files: `research/supervisor.ts`, `rag/query.ts`, `rag/query.db.test.ts` and `domain-stream.test.ts`. The main checkout has all four, identical to round one. I added them to my copy, so the code reviewed is byte for byte the code in the main checkout. Do not commit or restore from this patch alone: it would lose the citation-loop and warning-section fixes.

### What was run

Detached worktree, one niced Vitest process at a time, removed afterwards. No gate, typecheck, Biome or E2E.

- Existing and new tests: ai-core `sanitize`, `query.db`, `supervisor` and `citations` 374 passed; `graduate` 31 passed; web route and `domain-stream` 134 passed.
- Citation loops: 300,000 random reports and 150,000 random answers.
- Sanitizer: 2.04 million random texts, 499,790 random streams, and 5,626 two- and three-way cuts of five hostile texts. Output parsed with jsdom, with the old rules as the oracle.
- Timing at 200k / 400k / 800k characters, with CRLF and many-cut shapes.
- Two route probes, and the mutations below.

| Mutation | Result |
|---|---|
| `withBrackets` guard off | 3 failed (2 in `citations`, 1 in `supervisor`) |
| Cut limit at the blank line off | 2 failed |
| Scanning stops after an unclosed tag | 1 failed |
| CRLF left out of `BLANK_LINE` | 1 failed |
| `graduate` splits on `\n` only | 1 failed |
| Identity check in `discard` off | 2 failed |
| Run discarded when the stream closes | 9 failed, the fully-read test among them |

### 1. Is each finding closed?

| Finding | State | Evidence |
|---|---|---|
| MEDIUM 1, whole report emptied | **Closed** | 0 of 300,000 reports emptied. The reported line becomes `) と 2401.01234 を比較した。` and the rest stays |
| MEDIUM 2, later paragraphs deleted | **Closed** | All three reported shapes keep what follows the blank line. The rest of the tag's own paragraph still goes, as decided |
| LOW 1, handler goes by run ID | **Closed** | A run put back with a partial decision, and a later wait, are both left alone |
| LOW 2, test that cannot fail | **Closed** | It fails when the route discards at the end of the stream |
| LOW 4, CRLF part | **Closed** | New test, and it fails with the old split |

### 2. Regressions looked for

- *Live tag*: none. The old rules removed nothing from any new output, whole text or stream, and jsdom found no known element with a handler, `href` or `src`.
- *Fixed point*: every output was one, whole text and stream.
- *Stream completed by a later delta*: not found. Without a step boundary, every cut of the five texts gave the same result as the whole text.
- *Time*: linear. The slowest shape took 24 / 40 / 102 ms.
- *Kept paper lost*: no case where the rest of the report disappeared, and no unfetched ID left that a further check would remove.
- *Approval left usable*: not for a run this response still owns. The same value put back after a mismatch is still expired by an abort, and its approval is then refused as `expired`. A run with a partial decision now stays until it is answered, deleted or idle. That follows from LOW 1: the learner has already reached it.

### 3. Can each new test fail?

Yes, by the table above. One of the three new rows in `citations.test.ts`, "alone in its brackets", passes with or without the guard. It pins behaviour that must not change, so it is fine.

### Critique

#### [LOW] 1. The cut can take the closing mark of a code block with it
**Location**: `packages/ai-core/src/safety/sanitize.ts`, `limitEnd`
**Issue**: a code block that is cut at `if (a<b && c) {` loses the text up to the blank line, its closing ` ``` ` included, so the paragraphs after it now stand inside an open code block.
**Evidence**: the output is ` ```js\nif (a\n\n次に、結論を述べる。`. Before round two those paragraphs were deleted, so this is better than it was.
**Confidence**: high on the text; I did not render it in a view.
**Fix**: none needed now; record it with the other follow-ups.

### Verdict

APPROVE_WITH_NOTES

All five findings are closed and no regression was found. The incomplete patch file is a handling risk, not a defect in the code.

### Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| Round one, MEDIUM 1 | fixed, `d0044fe` | Reproduced, then a failing test first. The user approved the wider boundary. |
| Round one, MEDIUM 2 | fixed, `8fe2751` | Failing test first. |
| Round one, LOW 1 and LOW 2 | fixed, `33ed13b` | A failing test first for LOW 1; LOW 2 is a test, shown to fail by a mutant. |
| Round one, LOW 4 (CRLF) | fixed, `471ec0f` | Failing test first. |
| Round one, LOW 3, the rest of LOW 4, LOW 5; round two, LOW 1 | stand; follow-up | Recorded in `tasks.md` or `pdca/do.md`. |
| Incomplete `w19-fix-round2.patch` | no effect | The commits were made from the working tree, not from the patch. |

Verdict after adjudication: APPROVE_WITH_NOTES.
