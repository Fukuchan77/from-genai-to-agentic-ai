HEAD: b9c1ef0

# Adversarial review: tasks 5.3 and 19.4 (wave 19, a)

codex unavailable: provider error page. This is a same-family review (Claude reviewing Claude).

Diffs: `08b9a7e..fleet/004-harness-evals-safety/5.3` and `08b9a7e..fleet/004-harness-evals-safety/19.4`.
The touched `sanitize.ts`, `rag/` and `research/` files on the merged HEAD are identical to the task branches, so every probe ran on the merged code. The branch moved to 1b4e951 (task 14.8) during the review; that merge was not reviewed here.

## What was run

All in a detached worktree of HEAD (removed afterwards), one worker, `nice`.

- Existing tests: ai-core `sanitize`, `query.db`, `agentic.db` and `research/` 699 passed; web `domain-stream`, `rag-stream`, `api/rag`, `api/research` 236 passed. The full gate was not run.
- Old against new `sanitizeText`, output parsed with jsdom (parse5): about 547,000 and 139,000 random inputs (two seeds).
- Stream: about 303,000 and 75,000 random split sequences with step boundaries, other chunks and 520-character padding; plus 6,074 two- and three-way cuts of 11 hostile seeds, with the **old** rules as the oracle.
- Timing at 200k / 400k / 800k characters, best of 3.
- Citations: 86,908 random texts through `resolveSanitizedCitations` and a copy of the private `checkSanitizedCitations`; the main cases again through the real `runResearch`.
- Rendering of sanitized text in the real `ReportView` and `AnswerView`.
- 8 mutations (below).

| Mutation | Result |
|---|---|
| 5.3 attribute check off | 4 failed |
| 5.3 old behaviour for known names | 4 failed |
| 5.3 old rules only in the stream's `clean` | 3 failed |
| 19.4 research: check first, sanitize after | 7 failed |
| 19.4 fixed RAG: same | 2 failed |
| 19.4 agentic RAG: same | 5 failed |
| 19.4 `removedCitations` not accumulated | 2 failed |
| 19.4 raw paper titles | 1 failed |

Not checked: Markdown rendering by a real Markdown library (none is installed). Executable Markdown links were judged by the old rules, not by a renderer.

## Answers

**1. Safety, fixed point, time (5.3).** No regression found.
- No input or split left a script, frame, image, handler with a value or executable URL that the old output did not have. The only extra elements the new output parses to are bare `<A>` / `<B>`, which the old rules also keep by design as type names; they are visible now because the text around them is kept.
- Every new output was a fixed point of the new rules and also of the old rules (0 exceptions in both runs), so nothing the old rules would remove survives.
- In the stream, one kind of output is not a fixed point: `<` + U+00A0 (or `&#60;`) + `javascript:x`, cut before `>`. The old stream does the same. See the LOW finding.
- Time is linear: `<b x` repeated takes 11 / 23 / 46 ms, `<foo onx <b ` 15 / 26 / 53 ms.
- The reason it is sound: a sign judged not to be a tag loses its `<`, so neutralizing is never less safe than removing. This also means the remaining data loss below can be fixed without a safety cost.

**2. Changed tests and `&lt;` (5.3).** The changed tests are changed requirements, not weakened checks.
- `x<a<a<a`, the long `<a ` run and `one <b` + `two` have no attribute and no `>`, which is the case the task redefines. The first two keep the old expectation for the attribute form (`x=1`).
- `domain-stream.test.ts`: the cut leaves `<Map` with nothing after it, the same case. The test still proves that the cut text is cleaned.
- `&lt;` is never escaped twice (`&` is not touched, and the fixed-point runs confirm it).
- It is shown wrongly: no screen decodes it (MEDIUM below). The council's 4,000-character cut can also split it (LOW).

**3. Repeat limit (19.4).** It terminates, and emptying is the safe direction. Harmless text did not reach it: in about 43,000 texts built from ordinary pieces, the research loop never needed more than 1 check. I did not count the rounds of the RAG loop, which has the same shape.
- "Until neither changes anything" is not what the loop does: it stops when *sanitizing* changes nothing (MEDIUM below).
- The sign to the learner is weak. RAG: `answer: ""`, `noEvidence: false`, and `AnswerView` renders an empty box that replaces the streamed text. Research: the removal warnings and, when nothing else is left, 「レポートは空です。」, but nothing says the body was dropped (LOW below).

**4. `removedCitations`, warnings, agreement with the exit (19.4).**
- Accumulation and de-duplication across repeats are right, and proven by a mutation.
- RAG: the answer equals its exit-sanitized form in all 86,908 texts. (`javascript:alert(1)` as the whole answer is emptied by `sanitizeStructured` at the exit, which is the safe direction.)
- RAG and research: both can end with an unverified citation still in the text, because of the stop condition.
- Research: the final report can differ from what the exit sends, because the warning section is attached after the check (MEDIUM below).

**5. ID split by character references.** Confirmed, LOW, and it predates the change.
- `2412&#46;99999` passes with no removal and no warning. The app never decodes references, so the learner sees `2412&#46;99999`, not an ID.
- As a link address it is caught: `https://arxiv.org/abs/2412&#46;99999` and `…2412&period;99999` are both removed.
- `2412.**9**9999` and `2412.` + U+200B + `99999` pass the same way and *do* look like a normal ID on screen, so they matter more than the reference form.

**Risk trigger.** The narrowed filter: explained away for safety by the evidence in 1. Modified tests: explained away by 2. The boundary extension covers `domain-stream.test.ts`; every other changed file is inside the declared boundaries. No new dependency.

## Critique

### [MEDIUM] One attribute-like `name =` anywhere later still deletes the whole rest of the answer
**Location**: packages/ai-core/src/safety/sanitize.ts, `removeHtmlTags` (`attributes.within(open, close === -1 ? text.length : close)`)
**Issue**: with no `>` after the sign, the attribute search runs to the end of the text, across paragraphs and code blocks, so a comparison plus any later ASCII `x = 1` is read as one unfinished tag and everything after the sign is removed.
**Evidence**: `ATTRIBUTE_WITH_VALUE` needs only whitespace, a slash or a quote, a name and `=`. The task text allows removal when an attribute-shaped string follows, so the letter is met; its purpose (do not delete the text after a less-than sign) is not, for ordinary technical prose.
**Confidence**: high
**Proof**: `n<p の場合は過学習しやすい。\n\n正則化の強さは alpha = 0.1 とした。\n\n結論は三つある。` gives `n`. A `x = 1` in a later code block, or `timeout=30` in a later paragraph, does the same. Through `runResearch`, a report with such a paragraph ended at `n`, with no warning, and an unfetched ID after the sign disappeared unreported.
**Fix**: for an unclosed tag, count an attribute only if what lies between the name and it could be attributes (bare names, quoted or unquoted values), or stop at a blank line; otherwise neutralize the `<`. Neutralizing is as safe as removing. The tests that expect `<b かつ onclick=…` to be removed would need a decision.

### [MEDIUM] The citation check stops one round early, so a removal can assemble an unverified citation
**Location**: packages/ai-core/src/rag/query.ts, `resolveSanitizedCitations`; packages/ai-core/src/research/supervisor.ts, `checkSanitizedCitations`
**Issue**: the loop ends when sanitizing changes nothing, not when the check changes nothing, although both comments say "until neither changes anything". Text joined by a removal is never checked, and no markup is needed.
**Evidence**: `if (sanitized === resolved.answer) return …`, and the same with `checked.report`.
**Confidence**: high
**Proof**:
- `嘘 [[7]9]。` with 2 chunks: answer `嘘 [9]。`, `removedCitations: [7]`. Checking the answer again removes 9.
- `[[9]1, 9]`: answer `[1, 9]`, chunk 1 marked not cited, 9 reported as removed but visible.
- `runResearch` with `2401.01234 は 2412.(2412.11111)99999 とは違う。`: the report shows `2412.99999`, and only `2412.11111` is warned about.

The one-pass weakness of the two checkers is older; the loop was added for exactly this joining and misses it.
**Fix**: also require that the check returned its input unchanged (`resolved.answer === text`, `checked.report === text`) before returning. Add both inputs as tests.

### [MEDIUM] The warning section is attached after the check, so the exit can restore an ID or delete the section
**Location**: packages/ai-core/src/research/supervisor.ts, `attachCitationWarnings(checked.report, checked.warnings)` after `checkSanitizedCitations`
**Issue**: the warnings quote up to 60 characters of the report. Placed after an open `<name` at the end of the body, that quote can complete a tag, which the exit then removes together with what lies between.
**Evidence**: the result's doc comment says "sanitized and after the citation check", but the attached whole is never sanitized or checked. 184 of 86,908 random texts changed at the exit.
**Confidence**: high that it happens; it needs shaped text (for example from an injected abstract)
**Proof**: through `runResearch`, a body with `Foo et al. onfocus=1 >99999 です` and, last, `見よ 2412.<x-foo bar`. The exit turns the end into `見よ 2412.99999 です」`: an unverified ID appears and the 「引用の確認」 section is gone. The separate `warnings` array still arrives.
**Fix**: neutralize `<`, `[` and `]` in quoted excerpts when attaching, or run the sanitize-and-check pair on the report with its section attached.

### [MEDIUM] `&lt;` is shown to the learner as the five characters `&lt;`
**Location**: packages/ai-core/src/safety/sanitize.ts, `LESS_THAN_REFERENCE`; seen in apps/web `ReportView`, `AnswerView`, and the chat, agent, MCP, help-desk and council views
**Issue**: every view puts the string in a React text node, and `ReportView` deliberately uses no Markdown or HTML library, so nothing decodes the reference. The comment on `neutralize` ("Markdown renders the references as the characters") does not hold in this app. Even a Markdown renderer would not decode it inside code.
**Evidence**: rendered `textContent` in both components: `高次元では n&lt;p のとき過学習する。` and, in a code block, `if (a&lt;b && c) {}`.
**Confidence**: high
**Fix**: a decision for the author or the user, since the task allows either removing the sign or a reference. Options: a full-width `＜`, as `showDraftMarks` already does in `domain-stream.ts`; or decoding `&lt;` in the text-node views only. It is still better than the old result, which lost the sentence.

### [LOW] Dropping an answer after four checks gives no explicit sign
**Location**: packages/ai-core/src/rag/query.ts and packages/ai-core/src/research/supervisor.ts, `checks < MAX_CITATION_CHECKS ? sanitized : ""`
**Issue**: the RAG result is an empty answer with `noEvidence: false`, and the streamed text is replaced by an empty box. In research, the warnings name removed IDs but do not say that the body was dropped.
**Evidence**: `AnswerView` with `text=""` renders empty; `RagPanel` uses `result?.answer ?? …`, and `""` is not nullish.
**Confidence**: high; only text nested on purpose reaches it
**Fix**: a fixed message or a warning line when the limit is reached.

### [LOW] A bare-word English comparison closed by a later `>` still loses its middle
**Location**: packages/ai-core/src/safety/sanitize.ts, `BareAttributeScan`
**Issue**: `a<b and c>d` gives `ad`. The task says a sign with only a distant `>` keeps the text between.
**Evidence**: documented in the code and pinned by a test as a trade-off, because it is identical to a tag with boolean attributes. `p<a then stop, and q>1` is kept.
**Confidence**: high
**Fix**: accept and record it, or treat only known boolean attributes as bare ones.

### [LOW] Closing tags of unknown names and `<!` still delete to the end of the text
**Location**: packages/ai-core/src/safety/sanitize.ts, `certain = declaration || closing || …`
**Issue**: `x </foo のとき、続き。` gives `x `, and `n<!p のとき 続き` gives `n`. Older behaviour, outside this task's wording (known names), but the same loss.
**Confidence**: high
**Fix**: a follow-up; neutralize when no `>` follows.

### [LOW] The council's cut can split `&lt;`
**Location**: apps/web/lib/server/domain-stream.ts, `clampText`
**Issue**: text is sanitized, cut at 4,000 characters and sanitized again, so a reference on the limit ends as `&`, `&l` or `&lt`.
**Evidence**: 3,998 characters followed by `n<p のとき` end in `n&`.
**Confidence**: high
**Fix**: goes away with a one-character replacement; otherwise trim a partial reference.

### [LOW] An ID split by references, emphasis or invisible characters passes the citation check (older)
**Location**: packages/ai-core/src/research/citations.ts, `BARE_ID`
**Issue**: see answer 5. No removal and no warning for `2412&#46;99999`, `2412.**9**9999` and `2412.` + U+200B + `99999`; the last two look like a real ID on screen.
**Confidence**: high
**Fix**: a follow-up in `citations.ts`: match on a copy with references decoded and emphasis and invisible characters removed.

### [LOW] A mention at the start of a line followed by `)` survives and duplicates the line (older)
**Location**: packages/ai-core/src/research/citations.ts, `withBrackets`
**Issue**: `OPENING.indexOf(line.charAt(-1))` is `indexOf("")`, which is 0, so the start of a line counts as an opening bracket and the span starts at -1.
**Evidence**: `2412.99999) と 2401.01234 を比較した。` gives `2412.99999) と 2401.01234 を比較した と 2401.01234 を比較した。`: the unfetched ID stays although the warning says it was removed. The file is not in this diff.
**Confidence**: high
**Fix**: a follow-up: treat an empty character as no bracket.

### [LOW] The stream does not hold an autolink whose `<` is followed by a non-letter (older)
**Location**: packages/ai-core/src/safety/sanitize.ts, `unresolvedTag` (`if (!isAsciiLetter(first)) continue;`)
**Issue**: `<` + U+00A0 + `javascript:x`, cut before `>後`, is sent whole; sanitizing the output again removes it. The old stream does the same. The task's "at any split position nothing is left to remove" is not met for it.
**Evidence**: `removed: ["javascript-link"]` on the output of both versions. By the CommonMark and HTML rules this is neither a link nor a tag, so I see no live effect.
**Confidence**: high on the behaviour, medium on harmlessness (no renderer was available)
**Fix**: a follow-up; hold any `<` that `scanScheme` has not decided.

## Verdict

REQUEST_CHANGES

No CRITICAL or HIGH. The security claim of 5.3 held in every probe, and the three orders of 19.4 are right and proven by mutations. The first three MEDIUM findings have small fixes inside the task boundaries; the fourth needs a choice of replacement character.

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1: a later `name =` deletes the rest | fixed, `8fe2751` | Failing tests first, in two rounds; the second also ends the cut at the blank line. |
| MEDIUM 2: the check stops one round early | fixed, `d0044fe` | Failing test first. The first fix could empty a report; closed in the second round, with `citations.ts` added to the boundary by the user. |
| MEDIUM 3: the exit changes the warning section | fixed, `d0044fe` | Failing test first; a mutant fails it. |
| MEDIUM 4: `&lt;` is shown to the learner | fixed, `8fe2751` | The user chose a space after the sign. |
| LOW findings | stand; follow-up | Not reproduced again, except the ID before a closing bracket, fixed in `d0044fe`. The council's cut no longer meets `&lt;`. |

Verdict after adjudication: APPROVE_WITH_NOTES.
