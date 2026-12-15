codex unavailable: expired API key (401); re-reviewed by Claude (sdd-reviewer stand-in)

# 004-harness-evals-safety — Plan Re-review, round 1

- Date: 2026-12-14
- Scope: only the remediation of H-1..H-7 and M-1..M-12 from `.sdd/reviews/004-harness-evals-safety-plan-review-2026-12-14.md`, plus regressions that the remediation text introduced. Files: `specs/004-harness-evals-safety/plan.md`, `research.md`, `spec.md` (`## Clarifications`).
- Verified against: `packages/ai-core/src/**`, `apps/web/**`, `scripts/check-repo-rules.mjs`, `.sdd/memory/constitution.md` (currently 1.2.0), `ai@7.1.5` d.ts.
- User decisions taken as given: H-5 (harness-internal files and output, the learner's requirements text and the learner's uploaded analysis file are not external content) and H-6 (MINOR 1.3.0 amendment with two principle 7 exceptions, in the first M4 wave).

## Status of prior findings

| Finding | Status | Evidence |
|---|---|---|
| H-1 mismatch resumes / double resume | resolved | plan.md:425 "台帳の不一致…→ 409 `approval-rejected` を返し、**再開しない**（保持中の run は変えない）"; plan.md:430 state machine "`awaiting` →（…最初の `await` より前にレジストリから同期的に取り出す `take(runId)`）→ `resuming` → …取り出した後の同じ run への POST は 410"; plan.md:641 `sessions.ts` gains `take(id)` (the current `SessionRegistry` has no such method, `apps/web/lib/server/sessions.ts:15-27`, so it is correctly listed as Modify); spec.md:169 Clarification for Req 4.12. Residual LOW N-11 and N-13 below |
| H-2 resume budget / zero remainder | resolved | plan.md:219 `usedMs: number /* 承認待ちの時間は含めない */`; plan.md:221 "残りが 0 以下の上限があれば、エージェントを作らずにその上限の停止理由…で run を終える（`createGuardedAgent` は 0 以下の上限を `ConfigError` で拒むため）" and "観測者…には区間を合算した要約を run の終了時に 1 回だけ渡す"; plan.md:700. Residual LOW N-12 |
| H-3 input rewritten after approval | resolved (fix introduces MEDIUM N-1) | plan.md:145 "方針関数が承認要求を出す前に `denied` と理由を返し…**承認後に入力を書き換えない**"; plan.md:154 `decideApproval(… inputViolations …)`; plan.md:386 `helpdesk_outbox.body` "承認した回答をそのまま保存（承認後に書き換えない）"; plan.md:702 |
| H-4 4.7/4.10/4.11 only on /safety | partially resolved | Resolved for 4.7/4.10: plan.md:143 "`externalContent` を宣言したツールを含むのに `runtime.safety` がなければ `ConfigError`"; plan.md:313, 652-655 wire `/agent`, `/mcp` (chat, compare), `/rag/agent`, `/research`, `/helpdesk`. Open for 4.11: the agent screens `/analysis` (`analysis/agent.ts` calls `createGuardedAgent`) and `/marketing` (council roles via `cooperateByRole`), and the structured outputs of `/requirements` and `/workflows`, are not given output sanitising, although plan.md:313 says "4.7、4.10、4.11 はプラットフォーム全体の要件". See N-5 |
| H-5 harness vs 4.8 | resolved | spec.md:168 Clarification; research.md:187 ADR-2 "「外部から取得した」の範囲"; plan.md:250 "ハーネスのツールは `externalContent` を宣言しない…Worker の run は taint せず"; plan.md:526 enumeration test over every ACI tool. `createFileTools` is used only by the MCP compare route, so `file-content` on the file tools (plan.md:203) does not taint `/analysis` and does not conflict with the uploaded-file decision |
| H-6 principle 7 by interpretation | resolved (stale row: LOW N-6; harness audit conflict: MEDIUM N-3) | plan.md:341 "憲章の MINOR 改正 1.3.0（…原則 7 の例外 2 件: (a)… (b)…。Sync Impact Report に記録）"; plan.md:748 "解釈ではなく憲章の MINOR 改正 1.3.0 の例外として明記し…改正を M4 の最初の波で"; research.md:274. Current constitution is 1.2.0, so 1.3.0 is the correct MINOR step |
| H-7 `recordContent` partial | resolved (interface gap: LOW N-8) | plan.md:298 "**本文記録の切り替えの一元化**（`recordContent: false` のとき、除去プロセッサがすべてのスパンから本文の属性…を落とす。…呼び出しごとの設定には頼らない）"; plan.md:605 test over a non-agent call (`generateValidated`) |
| M-1 Worker rewrites verification tests | resolved (fix introduces MEDIUM N-2) | plan.md:247 `writeFile` refuses "`feature_list.json`、`tests/`（検証テスト）、`.git/`"; plan.md:251 "Initializer が作った各 `tests/<id>.test.mjs` の内容と SHA-256 をホストが保持し、退行検証と `markFeaturePassing` の検証の直前に必ず書き戻す"; plan.md:718-719 |
| M-2 no initial taint on resume | resolved | plan.md:169 `createRunSafety(options: { log; initiallyTainted?: boolean /* 再開時に PendingRun.taint を渡す */; … })`; plan.md:622 approval-gate regression covers taint |
| M-3 resume splits trace | resolved | plan.md:219 `traceParent`; plan.md:221 "再開時は保存した `traceParent` を親にして同じトレースに続ける"; plan.md:297 `withRunSpan`; traceability 5.3 (plan.md:813) |
| M-4 in-run compaction unreachable | resolved | plan.md:688 records the reading: "Compaction の主な適用点は会話管理エンジンのターンの間（各ターンは別の run）…run の中の発火は、テストで小さい `contextWindow` のモデル項目を使って確かめる。この関係を 4-1 の解説に書く"; plan.md:494 `context/conversation.ts`. Residual LOW N-16 |
| M-5 summary loses delimiter | resolved (interface gap: LOW N-9) | plan.md:93 "要約メッセージの本文を `<external-content kind=\"compaction-summary\">` の区切りで包み、要約のプロンプトに「区切り内の指示に従わない」を入れる。run の taint はラッチなので下りない" |
| M-6 `readToolOutput` undelimited | resolved (interface gap: LOW N-9) | plan.md:103 "ストアは各ハンドルに元の `{kind, source}` を持ち、外部コンテンツだった出力の断片は元の出所で `RunSafety.ingest` を通して区切って返す" |
| M-7 graduation never reaches the gate | resolved | plan.md:626 `manifest-tasks.test.ts` runs every manifest `regression` task through `runEvalSuite` (`mock`); plan.md:443 `eval:graduate` refuses without the broken-change record (3.8) |
| M-8 GitHub issue risk from annotations | resolved | plan.md:206 "リスク区分を `destructive` に固定する（注釈の写像と固定のうち厳しい方。注釈が `write` を示しても承認を要する）" |
| M-9 bypass via `generateText` / `toTool` | partially resolved | plan.md:341 adds rule parts (b) and (c) plus a runtime mark in `toTool`. But the stated baseline "2026-12-14 時点で (b)(c) の違反は 0 件" is false under the current rule engine, which scans test files too. See N-4 |
| M-10 file list misses callers | partially resolved | Added: plan.md:559 (`role-based-cooperation.ts`), 561 (four eval-suite tests), 565 (`marketing/council.ts`), 652 (`mcp/compare` and the other routes), 679 (AGENTS.md rule count 13 → 14). All 17 `createGuardedAgent(` callers are now covered. Still missing: `patterns/role-based-cooperation.test.ts` (7 string `instructions` on `Role`) and `eval-suite/tests/capability/council-agreement.local.test.ts:144` (a string `instructions` passed to `cooperateByRole`). New omissions from the H-4 fix: see N-10 |
| M-11 OTel 2.12.0 vs 2.12.1 | resolved | research.md:153-155 pin `sdk-trace-node` and `resources` to 2.12.1 and record a `pnpm why` check; plan.md:751 is consistent |
| M-12 resume API / signature failure path | resolved | plan.md:217 "`agent.stream({ messages })` を呼び、`toUIMessageStream()` を返す…`createAgentUIStream` の `uiMessages` には変換しない"; plan.md:696 signature errors end the run with `error` + audit `rejected`, described as defence in depth; research.md:171. Residual LOW N-11 |

Count: resolved 16, partially resolved 3 (H-4, M-9, M-10), unresolved 0.

## New findings

### [MEDIUM] N-1 Pre-approval input inspection covers every write/destructive tool, so legitimate HTML/JS content is denied, including all harness file writes
**Location**: plan.md:139, plan.md:145, plan.md:154, plan.md:702; harness tools plan.md:247
**Issue**: The H-3 fix runs `inspectText` (it rejects `<script>`, any HTML tag, `javascript:` / `data:` links) over the input of *every* write/destructive tool and returns `denied`. That covers the harness `writeFile` / `runCommand`, the file-tool `writeFile`, and the GitHub issue body. As a result:
- a Worker can never write a file that contains an HTML tag or `<script>`;
- `runCommand(["sh","-c","echo '<div>' > x"])` is also denied;
- a TypeScript-generic-looking `<T>` may match, depending on the pattern;
- the Worker cannot implement any web-page feature.

The harness has no taint (plan.md:250), so the inspection is the only thing in the way, and it does not protect a sink: the harness writes into an isolated container.
**Evidence**:
- "write / destructive の入力の検査（C9 の `inspectText` が許可されない形式の値を見つけたら、方針関数が承認要求を出す前に `denied`…）" (plan.md:145)
- "`inputViolations` が空でなければ、リスク区分によらず `denied`" (plan.md:154)
- C9 lists "HTML タグ" among the disallowed forms (plan.md:180)
- Req 4.11 targets "エージェントの最終出力と構造化出力…を除去してから UI とツールへ渡す", not file contents.

**Confidence**: medium
**Fix**: Make the inspection opt-in per tool and per field. Declare on the tool definition which input fields reach a rendering or sending sink (for example `sendHelpdeskReply.body`, and the issue `title`/`body` if wanted), and inspect only those. Exempt file contents and harness argv. Add a test in which a harness Worker writes `index.html` containing `<script>` and the call is not denied. Update `decideApproval`'s doc so that `inputViolations` only ever tightens (deny), never relaxes. This also answers the principle 6 "実行時のヒューリスティックで承認要否を決めてはならない" reading; see N-7.

### [MEDIUM] N-2 Harness `writeFile` refuses `tests/` and `feature_list.json` for every role, so the Initializer cannot create the verification tests it must produce (Req 2.1)
**Location**: plan.md:247, plan.md:251, plan.md:582, plan.md:713
**Issue**: `createHarnessTools(ctx)` is one tool factory described as "Worker / Initializer のツール" (plan.md:582). The M-1 fix adds `tests/` to the refused paths without making the refusal Worker-only. Yet plan.md:251 says the host snapshots "Initializer が作った各 `tests/<id>.test.mjs`", and plan.md:713 retries when "検証スクリプトがない". If the refusal applies to the Initializer, it can only create tests through a shell `runCommand`. That is the very path plan.md:719 treats as tampering.
**Evidence**: "`writeFile`（`write`。`feature_list.json`、`tests/`（検証テスト）、`.git/` への書き込みを拒否）" (plan.md:247). `harness/tools.ts` responsibility: "Worker / Initializer のツール（機能リストへの書き込み拒否、`markFeaturePassing`）" (plan.md:582).
**Confidence**: medium
**Fix**: Make the role explicit in `createHarnessTools(ctx: { role: "initializer" | "worker"; … })`. The Initializer may write `tests/` and `feature_list.json` (or returns the feature list as structured output). The Worker gets the refusals. The host snapshots the tests and the list right after the Initializer run. Add an `initializer.test.ts` case that writes `tests/f1.test.mjs`, and a `tools.test.ts` case that the Worker is refused.

### [MEDIUM] N-3 Harness audit entries (with tool arguments) go into `HarnessReport` and `progress.md`, outside the planned principle 7 exception (a)
**Location**: plan.md:253 (C14), plan.md:341 (exception (a)), plan.md:405 (`ApprovalAuditEntry.input`)
**Issue**: Exception (a) allows tool argument values in approval audit records only "gitignore 済みのローカルファイル・権限 0600・認証情報の形を伏せる条件". The L-1 fix puts the harness audit into a memory log that is surfaced in two places:
- `HarnessReport`, which `harness:run` prints;
- `progress.md`, which is committed and exported in the git bundle.

An audit entry carries `input`, which for `writeFile` is file content, and N-1 makes such auto-denials likely. That path is neither gitignored nor 0600.
**Evidence**:
- "非対話の承認ゲートの監査はメモリ上の実装（`createMemoryAuditLog`）に記録し、`HarnessReport` と進捗ログに載せる" (plan.md:253)
- `ApprovalAuditEntry.input: unknown` "認証情報の形を伏せた引数" (plan.md:405)
- constitution principle 7 "生のプロンプト、ツール引数の値、秘密情報をログに出力しない"

**Confidence**: medium
**Fix**: In the harness, surface only `{at, toolName, decision, reason}` (no `input`) in `HarnessReport` and `progress.md`. Alternatively, widen exception (a) explicitly in the 1.3.0 amendment text. Add a test that `progress.md` and the report contain no argument values.

### [MEDIUM] N-4 `approval-config-scope` (b)/(c) baseline "violations 0" is false: the rule engine scans test files, which call `.toTool(` 33 times and pass `tools` to `generateText` 3 times
**Location**: plan.md:341
**Issue**: `collectFiles` in `scripts/check-repo-rules.mjs:53-74` collects every `.ts`/`.tsx` under `apps` and `packages`, test files included (only checker files and generated dirs are skipped). Rule parts (b) and (c) as worded would fail the gate when wired. The plan neither excludes tests nor lists the test files to change. The runtime mark in `toTool` would likewise break tests that call `toTool` directly on non-read-only tools.
**Evidence**:
- plan.md:341 "(b) `.toTool(` を `aci/tool-set.ts` の外で呼ばない、(c) `generateText` / `streamText` の呼び出しに `tools` を渡すのは `agents/guarded-agent.ts` だけ。2026-12-14 時点で (b)(c) の違反は 0 件"
- `grep -rn "\.toTool(" packages apps` outside `aci/tool-set.ts` = 33 hits, all in `*.test.ts` (for example `aci/define-tool.test.ts:104`, `mcp/adapt.test.ts:69`, `files/tools.test.ts:55`)
- `aci/define-tool.test.ts:273,437,472` call `generateText({ … tools: { …: x.toTool(…) } })`

**Confidence**: high
**Fix**: State that (b) and (c) apply to non-test sources only (exclude `*.test.ts`, `*.local.test.ts`, `*.db.test.ts` and the other test suffixes), with a fixture test proving a production-file violation is caught. Correct the "0 件" claim to "0 件 in production sources (33 test call sites exempt)". For the runtime mark, either let tests use a documented testing helper or list the affected test files in the File Structure Plan.

### [MEDIUM] N-5 Req 4.11 output sanitising omits the `/analysis` and `/marketing` agent screens and the `/requirements` / `/workflows` structured outputs, despite the "platform-wide" statement
**Location**: plan.md:313, plan.md:652-655
**Issue**: The H-4 fix enumerates `/agent`, `/mcp`, `/rag`, `/research` and `/helpdesk` only. `analysis/agent.ts` is a `createGuardedAgent` caller and `marketing/council.ts` runs agents through `cooperateByRole`. `requirements/interview.ts` and `workflows/*` produce structured or final model output shown in the UI. None of them gets `sanitizeText` / `sanitizeStructured` / `createSanitizingUIStream`, and no spec decision limits 4.11.
**Evidence**: "既存のエージェントの画面（`/agent`、`/mcp`、`/rag`、`/research`、`/helpdesk`）にも…最終出力のサニタイズを入れる（4.7、4.10、4.11 はプラットフォーム全体の要件）" (plan.md:313); Req 4.11 "エージェントの最終出力と構造化出力をスキーマで検証し…除去してから UI とツールへ渡す".
**Confidence**: medium
**Fix**: Add `apps/web/app/api/analysis/route.ts`, the marketing route, the requirements route and the workflows route (or the corresponding ai-core result builders) to the File Structure Plan with output sanitising. Alternatively, record in spec Clarifications that 4.11 applies to agent screens only and why `/analysis` and `/marketing` are excluded.

### [LOW] N-6 File Structure Plan's constitution row still lists only `TODO(EVALS_THRESHOLD)`
**Location**: plan.md:677
**Issue**: The row from which tasks are generated omits the two principle 7 exceptions that C22 (plan.md:341) and plan.md:748 promise in the same amendment.
**Evidence**: "`.sdd/memory/constitution.md` | Modify | TODO(EVALS_THRESHOLD) の確定（MINOR）"
**Confidence**: high
**Fix**: Change to "MINOR 1.3.0: TODO(EVALS_THRESHOLD) の確定と原則 7 の例外 2 件、Sync Impact Report"; also list `tech.md` and the 4-4 doc as same-change edits (research.md:274).

### [LOW] N-7 Stale text left behind by the H-3 / H-7 / L-5 fixes
**Location**:
- plan.md:139 ("入力のサニタイズを全ツールに一律に掛ける") and plan.md:505 (`tool-set.ts` "入力のサニタイズ")
- research.md:181 (`decideApproval({risk, tainted, interactive})`)
- plan.md:747 (principle 6 row "承認要否はリスク区分と taint だけで決める")
- research.md:243 (ADR-8 "`TRACE_RECORD_CONTENT`…で `recordInputs` / `recordOutputs` を切り替える")
- research.md:301 ("`text-end` まで溜めて、サニタイズ後に 1 回で送る")

**Issue**: Each contradicts the remediated text in plan.md:145 / 154 (inspect and deny, never rewrite; `inputViolations` input), plan.md:298 (central processor) and plan.md:181 (line-buffered sanitiser). Principle 6 also forbids "実行時のヒューリスティック" deciding approval; the plan should state that the regex inspection can only deny.
**Confidence**: high
**Fix**: Align these lines with the new design.

### [LOW] N-8 `createRedactingProcessor` has no `recordContent` input
**Location**: plan.md:295 vs plan.md:298
**Issue**: C17 makes the processor drop content attributes when `recordContent` is false, but its signature is `(next, secretValues)`.
**Confidence**: high
**Fix**: Add `options: { recordContent: boolean }`, or say that `startTracing` composes a separate content-dropping processor.

### [LOW] N-9 Interfaces do not carry the provenance the M-5 / M-6 fixes depend on
**Location**: plan.md:86 (`compactMessages` params), plan.md:101 (`discloseToolOutput` params), plan.md:103
**Issue**:
- The store must hold `{kind, source}` per handle, but `discloseToolOutput` receives only `{toolName, output, maxTokens, store}`.
- `compactMessages` has no input that tells it which tool results were external (it could detect the delimiter, but that is not stated).
- `readToolOutput` needs a `RunSafety`, which the factory `createReadToolOutputTool(store)` does not take.

Re-ingesting a slice will also re-run detection and may emit duplicate warnings.
**Confidence**: medium
**Fix**: Add `provenance?: {kind, source}` to `discloseToolOutput`. State how `compactMessages` recognises external results (for example the `<external-content` marker). Pass `safety` to `createReadToolOutputTool`, or read it from `ToolRuntime`. Specify that re-ingest does not duplicate the warnings.

### [LOW] N-10 More File Structure Plan omissions caused by the H-4 fix ("`safety` mandatory") and the `instructions` change
**Location**: plan.md:143, plan.md:508, plan.md:559, plan.md:561
**Issue**: The following test files are not listed:
- `aci/tools/search-knowledge-base.test.ts:94`: `buildToolSet([aciTool], {}, RUNTIME)` with the tool that becomes `rag-result`, and no `safety`, so it throws `ConfigError` under plan.md:143.
- `patterns/role-based-cooperation.test.ts`: 7 string `instructions`.
- `eval-suite/tests/capability/council-agreement.local.test.ts:144`: a string `instructions`.

`research/*.test.ts` and `helpdesk/run.test.ts` will also need `RunSafety` deps once those modules wire safety, and they are not listed.
**Confidence**: high
**Fix**: Add these test files to the matching rows.

### [LOW] N-11 Signature failure ends the run, but the new Clarification says a mismatched response leaves the run awaiting
**Location**: spec.md:169, plan.md:432 vs plan.md:696
**Issue**: Req 4.12 lists "署名の不一致" as a mismatch. The Clarification says mismatches leave the run "承認待ちのまま". The plan instead ends the run with `error` for SDK signature failures, because these are detected only after `take`.
**Confidence**: medium
**Fix**: Narrow the Clarification to ledger mismatches, and add one sentence saying that an SDK signature failure detected during resume ends the run with `error`.

### [LOW] N-12 Zero remaining budget on resume: an approved tool is never executed, yet the audit says `approved`
**Location**: plan.md:221, plan.md:700
**Issue**: When the learner approves and the remainder is ≤ 0, the run ends without creating an agent, so the approved call does not run. Req 4.3 expects execution on a matching approval. The audit and UI then show an approval with no outcome.
**Confidence**: medium
**Fix**: State that the hard limit (001 Req 6) wins. Record the outcome in the audit (for example a `reason: "budget-exhausted"` on the entry) and in the UI part. Alternatively, clamp to 1 step so that the approved call runs and the stop condition then fires. Add a test either way.

### [LOW] N-13 Audit entry shape cannot represent the 409/410 cases it must record
**Location**: plan.md:403-406, plan.md:425
**Issue**: `ApprovalAuditEntry` requires `toolName: string`. An unknown `approvalId` or an unknown or expired `runId` has no tool name, and the `reason` field mentioned in the notes is not a row in the model.
**Confidence**: medium
**Fix**: Make `toolName` / `input` optional for `rejected` / `expired` and add `reason?: LedgerVerdict["reason"] | "signature" | …` as a field.

### [LOW] N-14 `PendingRun` does not carry the run's `ToolOutputStore`
**Location**: plan.md:219, plan.md:102
**Issue**: The store is "run 単位、プロセス内", but `PendingRun` lacks it. Handles disclosed before an approval pause resolve to "見つからない" after resume, if the safety run uses disclosure.
**Confidence**: low
**Fix**: Add the store to `PendingRun`, or state that the safety run does not use disclosure.

### [LOW] N-15 No file owns the canonical verification-test copy and restore
**Location**: plan.md:251 vs plan.md:579-581
**Issue**: C14 adds host-side canonical test copies and restore-before-verify, but the `feature-list.ts` and `verify.ts` rows mention only the feature list and execution. No test row names the tamper case.
**Confidence**: medium
**Fix**: Assign the responsibility to `verify.ts` (or a new `harness/test-snapshots.ts`). Add the case "Worker overwrites `tests/f1.test.mjs` via `runCommand` → restored, `passes` stays false, tamper logged" to `verify.test.ts` / `harness-control.test.ts`.

### [LOW] N-16 Turn-per-run conversation engine and persisted notes: taint does not cross run boundaries
**Location**: plan.md:688, plan.md:118
**Issue**: Each turn is a separate run, and notes and memories persist across runs. Taint is per run and is set only by an `externalContent` tool result in that run. A later turn's context (history or recalled notes) can therefore carry external text without the run being tainted. This is harmless today because the conversation engine has no external-content tools, but the boundary is unstated.
**Confidence**: low
**Fix**: Add one line to C4/C2. Either "a turn whose input history contains an `<external-content>` block starts with `initiallyTainted: true`", or "the conversation engine has no external-content tools; persisted notes are agent-authored and not external" (and add it to the H-5 clarification list).

## Verdict
REQUEST_CHANGES

Every HIGH is resolved or narrowed. H-4 remains partial only for Req 4.11 on four screens (N-5). The remediation introduced three MEDIUM regressions in the harness and governance path (N-1, N-2, N-3), and the M-9 rule baseline rests on a false "0 violations" claim (N-4). Each fix is small and local to the cited lines.

## Hallucination Signal
forced: false
