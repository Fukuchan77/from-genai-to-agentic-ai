HEAD: db03fa6eab1331e8275f015100ac42e1aa23fdf5
codex unavailable: its provider returns an error page (HTTP 525, probe on 2026-12-28). This is a same-family review (a Claude subagent).

# Review: task 24.6, `docs/phases/phase-4.md` (untracked), `docs/modules/index.md`, `docs/README.md`

## What was run

- `node scripts/check-docs.mjs`: `Docs: 19 module documents, 345 test references verified`, exit code 0.
- A scratch script that resolved every relative link of the 3 documents: 7 + 24 + 9 = 40 links, 0 broken. Anchors are not checked (none of the 40 needs one).
- `git tag -l 'module/*'`: 13 annotated tags, `module/1-1` to `module/3-6`. None for 4-1 to 4-4.
- `git diff HEAD --check`: clean.
- Read: the five Phase 4 guides, the three other phase pages, `mise.toml`, `scripts/check-docs.mjs`, the "完成時点のタグ" section of all 19 guides, `specs/curriculum/phase-4.md`, and the code where the approval gate and Compaction are wired.
- Not run: gate, typecheck, turbo, Vitest, Stryker, E2E, the dev server. External links were not opened.

## Answers

**Trigger (no PROVE evidence).** Explained: the task declares `_Prove:_ none` and changes documents only; no test or code file is in the diff. The reason given there ("リンクは `docs:check` が検査する") is false, though (finding 8). The links were therefore checked separately, by the author and again here, with the same result.

**Boundary.** Respected. The only other changed files are the three records.

**1. Done-when.** Met: `phase-4.md` has the goals and links to 4-1 to 4-5; the index lists all five; `docs/README.md` covers them by range and links the phase page; no broken link; `docs:check` is green. The gate result was not available to this review.

**2. Claims in `phase-4.md`.** Confirmed: the implementation locations, the 14 scenarios, `/safety` as the only new page, a `mock` step in every module, Docker as mandatory for 4-2 and E2B as insufficient, no workflow that runs an evaluation with a real model, the refusal to start without a container, and the "確認できていないこと" and "本番ではどう作るか" sections in all five guides. Not accurate: the lead sentence (finding 1), two rows of the environment table (findings 2 and 3), and the "real-model evaluation" bullet (finding 4).

**3. `docs/README.md` and the index.** What `check-docs.mjs` checks and does not check is stated correctly, and so is the general tag text. See findings 5, 6 and 7.

**4. Style.** Consistent with `phase-3.md`; the two added sections (goals, environment) are useful. The Japanese is clear.

**5. Records.** The counts (19, 345, 40, 0) are correct. See findings 8 to 10.

## Critique

### [MEDIUM] 1. The lead sentence says Phase 3's agents become long-running and stoppable, which the repository does not do
**Location**: `docs/phases/phase-4.md:7` (also line 22)
**Issue**: "Phase 3 までに作ったエージェントを、**長く動かし、測り、止められる**ものにします" describes an upgrade of the existing agents. Most of Phase 4 is new agents beside them.
**Evidence**: Outside tests and the evaluation tasks, `createApprovalGate(` is called only in `context/conversation.ts:241`, `harness/run-harness.ts:639` and `apps/web/lib/server/safety.ts:33`. Compaction reaches only `runConversation` and the safety agent (4-1, "どの機能がどこで使われているか"), and that guide warns that having a part is not the same as wiring it. The stop conditions date from M1 (4-4, "停止条件は M1 から適用している仕組みです"). What is reused from Phase 3 is the file and help-desk tools (4-4) and the help-desk agent as an evaluation task (4-3).
**Confidence**: medium (it can be read as a learning goal rather than a statement about the code)
**Proof**: the grep above; the 4-1 table.
**Fix**: Say that Phase 4 builds the mechanisms for running long, measuring and stopping, partly on Phase 3's tools. In line 22, name what is reused: the file and help-desk tools for the gate, the help-desk agent for the evaluation.

### [LOW] 2. The 4-3 row offers an API key as an alternative, but one step needs Ollama
**Location**: `docs/phases/phase-4.md:47`
**Issue**: "Ollama か、プロバイダの API キー" is not true for step 7 (the Judge).
**Evidence**: 4-3 step 7: "実行モード: `local`", "外部サービス: Ollama". `judge.local.test.ts` uses `describeLocal`, which skips without Ollama.
**Confidence**: high
**Proof**: a learner with only an API key gets a skipped test in step 7.
**Fix**: Add "（Judge の観察は Ollama だけ）".

### [LOW] 3. The 4-1 row names only Ollama, although the command also runs in `live`
**Location**: `docs/phases/phase-4.md:45`
**Issue**: The other rows name both options, so this row reads as "an API key does not work here".
**Evidence**: `scripts/context/compact-log.ts` lines 7-9 document `local` / `live`, and 4-1 says "`local` / `live` では、ノートと記憶は Postgres に残ります". The guide's step 4 itself is written for `local` only, so the row does match that step.
**Confidence**: medium
**Proof**: the header comment of the script.
**Fix**: "Ollama（手順は `local` で書いてあります。`live` なら API キー）", or leave it and accept the difference.

### [LOW] 4. "実モデルの評価は `mise run eval:capability` で" leaves out `test:local`
**Location**: `docs/phases/phase-4.md:56`
**Issue**: Phase 4 also has real-model evaluations that `eval:capability` does not run, and the page never mentions `mise run test:local`, which `phase-2.md` and `phase-3.md` do.
**Evidence**: `packages/eval-suite/tests/capability/` holds `judge.local.test.ts`, `harness.local.test.ts` and `safety-agent.local.test.ts`. 4-3 states that `eval:capability` never calls the Judge.
**Confidence**: high
**Proof**: directory listing; 4-3, end of step 7.
**Fix**: Add that the Judge, the harness and the safety agent are observed with `*.local.test.ts` (`mise run test:local`, Ollama), skipped with a reason without it.

### [LOW] 5. `docs/README.md` presents the 4-x tags as available
**Location**: `docs/README.md:78` (and step 4 of "読み方", line 23)
**Issue**: "提供します" plus "1-0 と 4-5 は…タグはありません" implies that all other modules have a tag. `module/4-1` to `module/4-4` do not exist. Only the index carries the caveat.
**Evidence**: `git tag -l 'module/*'` ends at `module/3-6`.
**Confidence**: high
**Proof**: the command above.
**Fix**: Add one sentence, or point to the caveat in the index.

### [LOW] 6. The new source-of-truth sentence drops the question the old one answered
**Location**: `docs/README.md:5`
**Issue**: The old sentence was about requirements; its link was lost when spec references were removed (`52845dc`), and it then read "要件の正本はです". The new one covers behavior only, and its second half ("食い違う場合は、コードとテストが正です") has no limit.
**Evidence**: `.sdd/memory/constitution.md`, Governance: "個別の要件と数値は `.sdd/steering/` と各文書が持ち". `.sdd/steering/product.md:4` names `tech.md` and the curriculum. For a number such as an evaluation threshold, code that disagrees with the constitution is the thing to fix.
**Confidence**: medium
**Proof**: the quoted lines. For behavior, the new sentence is right.
**Fix**: Either keep it and add where rules and numbers live (the constitution, `.sdd/steering/`), or accept it as a behavior-only statement.

### [LOW] 7. The page does not pick up the closed loop that Phases 1 to 3 defer to it
**Location**: `docs/phases/phase-4.md:19-25`
**Issue**: The phase pages build one thread, and it ends without an answer.
**Evidence**: `phase-1.md` and `phase-2.md`: "7段階の閉ループを自律的に反復して環境の状態を変えるシステムは、Phase 3〜4 で扱います". `phase-3.md:13`: "この Phase では扱いません". `phase-4.md` never mentions the seven stages.
**Confidence**: medium
**Proof**: `grep 7段階 docs/phases/*.md`.
**Fix**: One sentence in the Level 3 row, with a link to the table in 1-0.

### [LOW] 8. The task's `_Prove:_` line still says that `docs:check` checks links
**Location**: `specs/004-harness-evals-safety/tasks.md:1432`
**Issue**: The line is false. The implementation note at 1447 says the opposite, so the record contradicts itself.
**Evidence**: `scripts/check-docs.mjs` has no link check.
**Confidence**: high
**Proof**: reading `inspectDocs` and `checkModuleDoc`.
**Fix**: Correct the line, or mention it in the note at 1447.

### [LOW] 9. The follow-up list misses two stale statements outside the boundary
**Location**: `specs/004-harness-evals-safety/tasks.md:1449`
**Issue**: The note lists root `README.md` lines 18-19 only.
**Evidence**: `README.md:25` still tells the reader to check "状態(提供済み / 未提供)", a legend this change removed from the index. `specs/README.md` lists 004 as "未実装". Also, `tasks.md:1445` says that 4-3 is still "未提供" in the index, which this change makes untrue.
**Confidence**: high
**Proof**: `grep -n 未提供 README.md`.
**Fix**: Add both to the note; mark 1445 as resolved.

### [LOW] 10. The records say wave 25 has shipped before the review and the commit
**Location**: `specs/004-harness-evals-safety/traceability.md:85` ("第 25 波として 24.6 の 1 タスクを出荷した"), `tasks.md:1426` (`[x]`)
**Issue**: True only after a GO. In wave 24, both changes entered the history with the ship record (`9e29601`), after the work commit (`d625f48`).
**Evidence**: `git log -S` for both strings returns `9e29601` only.
**Confidence**: medium (the edits may be staged for that later commit)
**Proof**: the command above.
**Fix**: Commit these two edits with the ship record, not with the documents.

## Verdict

APPROVE_WITH_NOTES

No finding breaks the Done-when. Finding 1 is worth fixing before the commit, and findings 2, 4 and 5 are one-line edits in the same files.

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1 | stands; fixed | Outside tests and evaluation tasks, `createApprovalGate` is called only in `context/conversation.ts`, `harness/run-harness.ts` and `apps/web/lib/server/safety.ts`. |
| LOW 2 to 7 | stand; fixed | Confirmed against the module guides, `packages/eval-suite/tests/capability/` and the constitution's Authority clause. |
| LOW 8 | stands; noted | The approved task text is unchanged; the implementation note now says that the line is wrong. |
| LOW 9 | stands; noted | Both files are outside the boundary; they are listed as follow-ups in `tasks.md`. |
| LOW 10 | stands; fixed | The record files go into the ship record commit, after the work commit. |

The fixes were not re-reviewed.
