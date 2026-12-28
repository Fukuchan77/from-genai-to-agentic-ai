HEAD: c36bb99b79ef693c2865cd9561bd8a5085ff4a1e
codex unavailable: its provider returns an error page (HTTP 525, probe on 2026-12-28). This is a same-family review (a Claude subagent).

# Re-review: fixes to the nine findings on `docs/modules/4-5-architecture-selection.md`

Scope: the diff `4-5-fix.diff` only, against the current working-tree file. The first report (`004-harness-evals-safety-ship-w24.md`) is unchanged.

## What was run

- `node scripts/check-docs.mjs`: `Docs: 19 module documents, 345 test references verified`.
- Read: the diff, the changed sections in the current file, the comparison sections of 3-4 and 3-6, the `m2-3` voting scenarios, the workflow result view, and the harness restore step.
- Not run: gate, turbo, any Vitest file, the dev server.

## The nine findings

| # | Severity | Status | Evidence (current line numbers) |
|--:|---|---|---|
| 1 | HIGH | Resolved | Line 222: any split vote goes to a person, and the caller reads `tally` because `parallelVote` returns a 2-1 split as a majority. Both statements match `parallelization.ts` and the default of 3 votes |
| 2 | MEDIUM | Resolved | Line 268: what is found now decides whether to search again, which papers to read closely and whether a market assessment is needed. Line 274 derives question 4 from that. One wording leftover: new finding 11 |
| 3 | MEDIUM | Resolved | Line 165 asks for exploration (one result decides the next aggregation). Line 171 says a fix-and-rerun loop alone would be code-owned, as in scenario 10, so the two scenarios now agree. The implementation allows it: the agent may run code again after a success, and the 3-fix limit is per failure |
| 4 | MEDIUM | Resolved | Lines 87-88 add the two fixed-text reports and the fixed search data; line 91 now matches 3-4 line 120; line 282 repeats the 2-of-3 caveat. One ambiguity: new finding 10 |
| 5 | LOW | Resolved | Line 142 names the Worker's `writeFile`, says commands can still change the files, and says the harness writes its own copy of the tests back first (`verify.ts:68`, `restoreBeforeVerify`) |
| 6 | LOW | Resolved | Line 386: 「残っていなければ」 matches `remainingTokens() <= 0` in `research/budget.ts` |
| 7 | LOW | Resolved | Line 93 gives the 3-6 figure (about 21 times), its link and the two-observation caveat. The lead sentence claims a little too much: new finding 12 |
| 8 | LOW | Resolved | Line 66 ties `createGuardedAgent` to 1-2 and cites 4-4 for the limits being approximate (4-4 has that section); line 172 gives the source path of `runAnalysis` |
| 9 | LOW | Resolved | Line 335 adds scenarios 14, 6 and 8. The `mock` voting sample is a 2-1 split and the result view lists the tally, so 「票の内訳を読みます」 works and illustrates scenario 8 |

## Critique (new findings in the changed text)

### [LOW] 10. "The reports for those two questions" does not say whose reports
**Location**: docs/modules/4-5-architecture-selection.md:87
**Issue**: The sentence can be read as covering both methods, but only the hierarchical reports were the fixed text.
**Evidence**: 「その 2 問の報告書は、「調査できませんでした」という定型の文面でした」. The 3-4 table gives 1 model-written / 2 fallback for the hierarchy and 3 / 0 for the single agent. Line 282 says it correctly (「階層型の報告書の 3 件中 2 件は」).
**Confidence**: high
**Proof**: Compare lines 87 and 282 with 3-4 line 109-110.
**Fix**: 「その 2 問の階層型の報告書は、…」.

### [LOW] 11. Scenario 12 both requires and makes optional the market side
**Location**: docs/modules/4-5-architecture-selection.md:268
**Issue**: The report must cover papers and market, yet whether a market assessment is needed varies, so the reported failure (the market part goes missing) could be read as acceptable.
**Evidence**: 「論文と市場の両面から調べて」, then 「市場の評価が要るかが変わる」, then 「市場の評価が抜ける失敗が繰り返し起きた」.
**Confidence**: medium
**Proof**: Read the three clauses together. The answer still follows from the first two varying conditions.
**Fix**: Let the content of the market assessment vary instead, for example 「市場のどの面を評価するか」.

### [LOW] 12. The lead sentence for the 3-6 figure states a cause the data cannot show
**Location**: docs/modules/4-5-architecture-selection.md:93
**Issue**: 「構成が違えば、比も大きく変わります」 is a general claim drawn from two small measurements that also differ in task.
**Evidence**: 3-6 line 84 says its figure does not show that a council always costs about 21 times. Line 91 has just said that the 3-4 figure does not even show a direction.
**Confidence**: medium
**Proof**: The 3-4 runs answer research questions and the 3-6 runs improve a draft, so the difference in ratio cannot be put down to the configuration.
**Fix**: State only the observation, for example 「別の構成と課題では、比も違いました」.

### [LOW] 13. Scenario 5's evaluation still measures only error fixing
**Location**: docs/modules/4-5-architecture-selection.md:177
**Issue**: The rationale now says the agent is needed for exploration, not for fixing, but the evaluation bullet checks only fixing.
**Evidence**: Line 171: 「エージェントが要る理由は、修正ではなく探索のほうです」. Line 177: 「壊れたコードを直して成功するかを、最後の実行の結果で採点する」.
**Confidence**: medium
**Proof**: An agent that fixes its code and stops after the first aggregation passes this evaluation and does not meet the requirement.
**Fix**: Add a check with a planted pattern, for example a file where one region falls because of one product, graded on whether the analysis reaches it.

### [LOW] 14. Step 2 names the model-routing entry differently from the screen
**Location**: docs/modules/4-5-architecture-selection.md:335
**Issue**: The step says 「モデル振り分け」, but the list on the screen shows 「モデルの使い分け（model-routing）」.
**Evidence**: `WORKFLOW_TITLES` in `apps/web/components/workflows/WorkflowResultView.tsx:52`, rendered as `title（name）` in `WorkflowPanel.tsx:301`. The other six entries can be recognised from the name in brackets.
**Confidence**: high
**Proof**: Read the two files. Module 2-3 line 129 uses the same wording as 4-5.
**Fix**: 「モデルの使い分け」, or add the name `model-routing`.

## Verdict

APPROVE_WITH_NOTES

All nine findings are resolved. The five new ones are LOW points; none makes a model answer wrong.

## Hallucination Signal

forced: false

## Adjudication

All five LOW findings (10 to 14) stand and were fixed after this review; those edits were not re-reviewed. The same wording mismatch in the 2-3 guide is outside the boundary and is a follow-up.
