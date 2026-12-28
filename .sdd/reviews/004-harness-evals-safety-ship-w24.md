HEAD: c36bb99b79ef693c2865cd9561bd8a5085ff4a1e
codex unavailable: its provider returns an error page (HTTP 525, probe on 2026-12-28). This is a same-family review (a Claude subagent).

# Review: task 24.5, `docs/modules/4-5-architecture-selection.md` (untracked, 431 lines)

## What was run

- `node scripts/check-docs.mjs`: `Docs: 19 module documents, 345 test references verified`.
- The step 3 command, copied exactly from the document, from the repository root: 1 file, 10 tests passed, 0 skipped.
- A read-only script that resolved every relative link and every full `packages/...` / `scripts/...` path in the document: all exist.
- Read: the cited implementation in `workflows/`, `harness/tools.ts`, `analysis/agent.ts`, `sandbox/`, `safety/github-issue.ts`, `safety/agent.ts` (first part), `research/budget.ts`, and the bodies of the 12 referenced tests.
- Not run: gate, typecheck, turbo, Stryker, E2E, the dev server (step 2 was checked by reading the page, the panel and the demos). The external hub link was not opened. The other 11 referenced test files were read, not executed.

## Answers

**Trigger (no PROVE evidence).** Explained: the task declares `_Prove:_ none`, and `docs:check` is green. That check does not look at content, and the findings below are all content.

**1. Done-when and 6.1-6.5.** Structure is complete: the four questions are in the required order, 14 scenarios cover every architecture, the three autonomous scenarios (3, 5, 7) and the multi-agent one (12) each carry all five safety measures, and 2,433 / 1,555 match 3-4. By content, 6.2 (a model answer that satisfies its own requirement) fails for scenario 8 and is weak for 5 and 12; 6.5's caveats leave out the one that matters most (finding 4).

**2. Do the answers follow from the flow?** Yes for 1, 2, 3, 4, 6, 7, 9, 10, 11, 13, 14. No for 8 (finding 1). Scenarios 5 and 12 also fit an earlier question (findings 2 and 3).

**3. Claims about the implementation.** True: function names and modules, the limit of 3 fixes per failure (`maxFixAttempts: 3`, reset after a success), the network-less containers (`NetworkMode: "none"`; E2B `allowInternetAccess: false`), argv without a shell, `destructive` for issue creation (`PINNED_RISK`), the help desk's split between code and agent, and the two-versus-three subtask samples in `mock`. Incomplete: the refused writes in scenario 3 (finding 5).

**4. The 12 test references.** All 12 exist and assert what the item says, except that the last one is worded more broadly than the test (finding 6).

**5. Commands.** Step 3 works as written. Step 2: `mise.toml` loads `.env.local` with `node --env-file-if-exists`, which does not override a variable already set, so the `AI_RUN_MODE=mock` prefix wins (by reading; not started).

**6. Links, headings, counts.** 14 scenarios, 3 single-prompt ones (2, 9, 13), and the scenario numbers in the implementation table are correct. The Japanese is clear.

## Critique

### [HIGH] 1. Scenario 8's model answer does not send unstable verdicts to a person
**Location**: docs/modules/4-5-architecture-selection.md:212-218
**Issue**: The requirement says posts whose verdict wavers go to a person, but the answer escalates only a tie, which cannot happen with two labels and an odd number of votes.
**Evidence**: Requirement: 「同じ入力でも判定が揺れる。揺れたものは、人が見る」. Answer: 「最多の票が同数なら、結論を選ばずに人へ回します」. `parallelVote` returns `majority` whenever one label leads, and `DEFAULT_WORKFLOW_LIMITS.defaultVotes` is 3 (`packages/ai-core/src/config/defaults.ts:35`).
**Confidence**: high
**Proof**: Two labels, three votes: the only splits are 3-0 and 2-1. A 2-1 split is exactly a wavering verdict, and `parallelVote` reports it as `majority`, so no post ever reaches a person.
**Fix**: Say that code reads the tally and sends every non-unanimous result to a person (`tally.length > 1`), and that the tie rule alone is not enough with two labels.

### [MEDIUM] 2. Scenario 12's requirement describes a fixed sequence, which stops at question 2
**Location**: docs/modules/4-5-architecture-selection.md:264, 270
**Issue**: The requirement lists fixed steps and never says that the order or number of steps varies, so the document's own flow gives a prompt chain, not a multi-agent system.
**Evidence**: Requirement: 「論文を探し、手法を読み込み、市場への影響を評価して、引用付きの報告書を作る」. Answer: 「調べる順序が毎回同じなら、マルチエージェントではなくワークフローで書きます」. The stated failure (abstracts fill the context, the market part is dropped) is also cured by a chain that passes summaries between fixed steps.
**Confidence**: high
**Proof**: Apply question 2 (「手順か分岐を、実行の前にコードで書き下せるか」) to the requirement as written: search, read, assess, report can be written down. This is the only multi-agent scenario, so 6.5 rests on it.
**Fix**: Add the missing condition to the requirement, for example that what was found decides whether to search again, which papers to read closely, and whether a market assessment is needed.

### [MEDIUM] 3. Scenario 5 contradicts the rule used in scenario 10
**Location**: docs/modules/4-5-architecture-selection.md:161, 167, 174 against 43, 244
**Issue**: Scenario 10 is "not an agent" because code owns the limit and the pass decision; scenario 5 as written has the same shape but is answered as an autonomous agent.
**Evidence**: Scenario 10: 「直す回数は事前に決まりませんが、上限と合格の判定をコードが持つので、エージェントではありません」. Scenario 5's only loop is 「エラーが出たら直して」, success is an exit status that code can compare, and its own safety list caps the fixes at 3 in code.
**Confidence**: medium
**Proof**: Generate code, run it, feed the error back, stop on success or after 3 fixes: that is a loop code can own, and it matches the evaluator-optimizer row (「合否をコードで比べられる」). The reference implementation is an agent because the model decides what to run next, which the requirement does not ask for.
**Fix**: Make the requirement need open-ended exploration (the result of one aggregation decides what to look at next), and state in the rationale how this differs from scenario 10.

### [MEDIUM] 4. The token caveats omit that two of the three hierarchical runs produced no research
**Location**: docs/modules/4-5-architecture-selection.md:83-89, 278
**Issue**: The document says two questions called no sub-agent, but not that their reports were the platform's fixed "could not investigate" text, and it then concludes more than 3-4 allows.
**Evidence**: 3-4 line 116: 「サブエージェントが 1 つも成功せず、レポートはプラットフォームが返す定型の「調査できませんでした」でした」; its table gives 1 model-written / 2 fallback reports against 3 / 0. 3-4 line 120 says the run does not show whether layering raises or lowers tokens. 4-5 line 89: 「使えるのは「この条件では増えた」という事実」. 3-4 line 118 (arXiv was a fixture returning the same 3 papers) is also missing.
**Confidence**: high
**Proof**: Compare the two passages. The 2,433 average is mostly the cost of runs that failed to investigate, so the ratio does not compare two finished reports.
**Fix**: Add the 2-of-3 fallback reports and the fixture to the caveats, and bring line 89 into line with 3-4 line 120.

### [LOW] 5. Scenario 3 overstates the protection of the feature list and the tests
**Location**: docs/modules/4-5-architecture-selection.md:138
**Issue**: Only the Worker's `writeFile` refuses these writes; `runCommand` can still change both files.
**Evidence**: Document: 「機能リストと検証テストへの書き込みは、ツールが拒否する」. `packages/ai-core/src/harness/tools.ts:178-179`: "A command can still write them; the host's canonical copies and the restore before every verification are the second line". 4-2 line 73 says the same.
**Confidence**: high
**Proof**: `writeRefusal` is called only from the `writeFile` tool; `runCommand` passes argv straight to `session.exec`.
**Fix**: Name `writeFile`, and add that the harness restores its own copy of the tests before each verification because commands can still change them.

### [LOW] 6. The shared-token checklist item is broader than its test and the code
**Location**: docs/modules/4-5-architecture-selection.md:382
**Issue**: 「共有のトークンが足りない呼び出しを実行しない」 reads as if a call that would not fit is refused; a call is refused only when nothing is left.
**Evidence**: `research/budget.ts`: `remainingTokens() <= 0 ? "tokens" : undefined`. The next test in `budget.test.ts` is "still funds a call when one token is left".
**Confidence**: high
**Proof**: With 99 of 100 tokens spent, `takeCall()` returns `true`.
**Fix**: 「共有のトークンが残っていなければ、呼び出しを実行しないことを示せる」.

### [LOW] 7. The cost section leaves out the repository's other multi-agent measurement
**Location**: docs/modules/4-5-architecture-selection.md:72-89
**Issue**: Module 3-6 measured a council at about 21 times a single agent, and this section presents only the 1.6 times figure.
**Evidence**: `docs/modules/3-6-marketing-support.md:82`: 12,626 against 602 tokens, 「約 21 倍」 (two observations, small local model).
**Confidence**: medium
**Proof**: Requirement 6.5 asks only for the 3-4 figures, so this is not a deviation; but the two ratios together are the best evidence for 「1.6 倍を見積もりの係数に使わないでください」.
**Fix**: Add one sentence with a link to 3-6 and its caveat.

### [LOW] 8. Two function names cannot be found in the module pages they are attributed to
**Location**: docs/modules/4-5-architecture-selection.md:66, 168
**Issue**: The reader is sent to 3-3 for `runAnalysis` and to 4-4 for `createGuardedAgent`, and neither page contains the name.
**Evidence**: `grep -c` gives 0 for `runAnalysis` in `3-3-data-analysis-agent.md` and 0 for `createGuardedAgent` in `4-4-safety-and-observability.md` (1-2 has it).
**Confidence**: high
**Proof**: The two greps above. Both functions exist in the code.
**Fix**: Give the source path beside `runAnalysis`, and attach `createGuardedAgent` to the 1-2 link only.

### [LOW] 9. Hands-on step 2 skips three scenarios that the same screen can run
**Location**: docs/modules/4-5-architecture-selection.md:331
**Issue**: The step covers scenarios 1, 4, 10 and 11 but not 6 (Sectioning), 8 (Voting) or 14 (model routing), without saying why.
**Evidence**: `WORKFLOW_DEMO_NAMES` includes `parallel-sectioning`, `parallel-voting` and `model-routing`, and `apps/web/app/workflows/page.tsx` has a sample for each.
**Confidence**: medium
**Proof**: Read the two files. Running Voting would also show the vote tally that finding 1 depends on.
**Fix**: Add the three to the list.

## Verdict

REQUEST_CHANGES

Finding 1 is a model answer that does not meet its own requirement. Findings 2 to 4 are small text edits but affect what the exercise teaches. The structure, links, counts, commands and test references are sound.

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| HIGH 1 | stands; fixed | `parallelVote` returns `majority` for a 2-1 split. |
| MEDIUM 2, 3 | stand; fixed | The requirements of scenarios 12 and 5 now need the next step to depend on earlier results. |
| MEDIUM 4 | stands; fixed | Confirmed against the comparison section of the 3-4 guide. |
| LOW 5 to 9 | stand; fixed | Confirmed in the 4-2 guide, `research/budget.ts`, and by searching the 3-3 and 4-4 guides. |
