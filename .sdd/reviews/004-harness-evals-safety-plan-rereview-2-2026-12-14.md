codex unavailable: expired API key; re-reviewed by Claude (adversarial-review stand-in)

# 004-harness-evals-safety — Plan Re-review, round 2 (final)

- Date: 2026-12-14
- Scope: the edits to `specs/004-harness-evals-safety/plan.md` that answer round 1 (`.sdd/reviews/004-harness-evals-safety-plan-rereview-1-2026-12-14.md`): H-4, M-9, M-10, N-1, N-2, N-3, N-4, N-5, plus LOW N-6 and N-11. New issues are reported only when they are MEDIUM or above and come from these edits.
- Verified against: `packages/ai-core/src/**`, `apps/web/**`, `scripts/check-repo-rules.mjs`, `specs/004-harness-evals-safety/spec.md` (`## Clarifications`), `research.md`, `.sdd/memory/constitution.md`.

## Status of round-1 items

| Item | Status | Evidence |
|---|---|---|
| H-4 (4.11 on every agent screen) | resolved | plan.md:314 "最終出力のサニタイズ（4.11）は、エージェントの出力が通る出口に置く: エージェントのルート 4 本（`createSanitizingUIStream`）、`lib/server/domain-stream.ts` と `lib/server/rag-stream.ts` の書き込み関数（`/analysis`、`/research`、`/helpdesk`、`/marketing`、`/rag` …）。`/workflows` と `/requirements` の文書はワークフロー（エージェントではない）の出力なので 4.11 の対象外"; rows plan.md:654-657. Code check: `app/api/analysis/route.ts:113,138` and `app/api/marketing/council/route.ts:72-79` write through `createAnalysisStreamer` / `writeAnalysisResult` / `createCouncilStreamer` / `writeCouncilResult` in `domain-stream.ts`, so sanitising in that file reaches both screens. The exclusion matches the code: no file under `workflows/` or `requirements/` calls `createGuardedAgent(` (the production callers are `analysis/agent.ts`, `helpdesk/run.ts`, `patterns/role-based-cooperation.ts`, `research/subagents.ts`, `research/supervisor.ts`), and Req 4.11 says "エージェントの最終出力". The scope reading is recorded in the plan only, not in spec Clarifications. See new finding R2-1 for the `/safety` routes, which the rewritten sink list leaves out |
| M-9 (bypass via `generateText` / `toTool`) | resolved (residual tracked under N-4) | plan.md:342 rule parts (a), (b), (c), with the test-file exemption and the runtime mark "`AciTool.toTool` は、`buildToolSet` が持つモジュール内の印なしに write / destructive のツールを変換しない". Production sources: `.toTool(` appears only at `aci/tool-set.ts:118`. The only non-test file that combines `generateText`/`streamText` with `tools` is `agents/guarded-agent.ts` |
| M-10 (callers missing from File Structure Plan) | resolved | plan.md:562 now lists `council-agreement.local.test.ts` and `ai-core/patterns/role-based-cooperation.test.ts`, the two files round 1 found missing. The H-4 edit's sink files are listed at plan.md:656-657. `/analysis` and `/marketing` routes need no change because their sink is `domain-stream.ts` |
| N-1 (input inspection over all write tools) | resolved | plan.md:142 "`outboundTextFields?: readonly string[]` を追加（外部へ送る・人に見せる入力の欄。承認前の検査の対象）"; plan.md:146 "対象は `sendHelpdeskReply.body` と GitHub の issue の `title` / `body`。ファイルの内容（`writeFile`、ハーネスのツール）は HTML や JS を正当に含むため調べない"; plan.md:155 and plan.md:705. The inspection can only deny, which fits constitution principle 6 (line 123). Residual LOW only: the `aci/types.ts` / `define-tool.ts` rows (plan.md:505, 507) and the `reply-tool.ts` / `github-issue.ts` rows do not mention declaring or validating `outboundTextFields` |
| N-2 (Initializer could not write `tests/`) | resolved | plan.md:248 "`createHarnessTools(ctx: { role: "initializer" \| "worker"; ... })` … Worker では加えて `feature_list.json` と `tests/`（検証テスト）を拒否。Initializer はこの 2 つを作る役割なので書ける"; plan.md:583 tools row "役割ごとのツール（Worker だけ…拒否）"; plan.md:584 new `harness/verification-scripts.ts` for the canonical copies (this also covers round-1 LOW N-15) |
| N-3 (harness audit arguments in report / progress log) | resolved | plan.md:254 "`HarnessReport` と進捗ログには自動拒否の件数とツール名だけを載せ、引数は載せない（進捗ログはコミット・エクスポートされるため。原則 7 の例外 (a) の条件を満たさない場所に引数を置かない）". Residual LOW only: `HarnessReport` (plan.md:246) has no field for the count. In practice the harness never auto-denies (no destructive tool, never tainted per plan.md:251) |
| N-4 (`approval-config-scope` baseline false) | partially resolved | Static rule resolved: plan.md:342 "(b)(c) はテストファイル（`*.test.ts`、`*.local.test.ts`、`*.db.test.ts`、`*.pg.test.ts`、`*.container.test.ts`）と `testing/` を対象外にする … 対象外を除いた違反は 0 件". The "0 件" claim holds. Two parts remain open. (1) The runtime mark half of the round-1 fix ("let tests use a documented testing helper or list the affected test files") was not done, and `files/tools.test.ts:55` converts `writeFile` (`write`) and `deleteFile` (`destructive`) with `aciTool.toTool(...)` directly and executes them (`files/tools.test.ts:338-364`), so the module-private mark breaks that suite. Its row (plan.md:533) lists only `externalContent` and comments. (2) The "2026-12-14 時点で 10 ファイル" count is wrong: 12 test files call `.toTool(` and `stop-conditions.test.ts`, `models/gateway.test.ts` and `models/catalog.local.test.ts` pass `tools` to `generateText`, which gives 15 files. The exemption is by suffix, so the wrong count does not change rule behaviour |
| N-5 (4.11 omits `/analysis`, `/marketing`, `/requirements`, `/workflows`) | resolved | Same evidence as H-4 (plan.md:314, 656) |
| N-6 (constitution row) | resolved | plan.md:680 "MINOR 改正 1.3.0: TODO(EVALS_THRESHOLD) の確定と、原則 7 の例外 2 件（承認の監査記録、ローカル学習用トレースの本文記録）。Sync Impact Report の更新"; same-change edits are listed: steering at plan.md:681, 4-4 doc at plan.md:677 |
| N-11 (signature failure vs Clarification) | partially resolved | The plan sentence was added at plan.md:699: "照合の不一致（クライアントの応答の誤り）は run を承認待ちに残すが、署名の失敗はサーバーが保持した状態そのものが信頼できないため run を終える". The spec Clarification was not narrowed. spec.md:169 still reads "照合に失敗した承認応答そのものを拒否し…run は承認待ちのまま残る", and Req 4.12 (spec.md:134) counts "署名の不一致" as a mismatch. This residual is LOW |

Count: resolved 8 (H-4, M-9, M-10, N-1, N-2, N-3, N-5, N-6), partially resolved 2 (N-4, N-11), unresolved 0.

## New findings

### [MEDIUM] R2-1 The rewritten 4.11 sink list leaves out the `/safety` routes, so the 4-4 screen's own output has no assigned sanitiser
**Location**: plan.md:314 (C19), plan.md:654, plan.md:639-640, plan.md:530; traceability plan.md:809
**Issue**: The H-4 edit replaced "…にも…最終出力のサニタイズを入れる" with a list of sinks that reads as exhaustive:
- "エージェントのルート 4 本（`createSanitizingUIStream`）". Row plan.md:654 names those four as `agent/tools`, `mcp/chat`, `mcp/compare` and `rag/agent`.
- `domain-stream` / `rag-stream`.

`POST /api/safety/runs` and the resume stream of `POST /api/safety/runs/[runId]/approvals` are in neither. Their rows (plan.md:639-640), `safety/agent.ts` (plan.md:530) and C12 do not mention sanitising either. Yet the traceability row still maps 4.11 to "C19（安全設計の画面…）". research.md:301 also assumes the safety screen is sanitised.
**Evidence**: plan.md:314 "最終出力のサニタイズ（4.11）は、エージェントの出力が通る出口に置く: エージェントのルート 4 本（`createSanitizingUIStream`）、`lib/server/domain-stream.ts` と `lib/server/rag-stream.ts` の書き込み関数…"; plan.md:654 lists the four routes; `grep createSanitizingUIStream plan.md` hits only lines 182, 314 and 654.
**Confidence**: medium
**Fix**: Add the safety start and resume streams to the C19 sink list ("エージェントのルート 4 本と `/api/safety/runs`・承認の再開ストリーム"). Add "最終出力を `createSanitizingUIStream` に通す（4.11）" to the rows at plan.md:639-640, and add a case to their `route.test.ts`.

## Verdict
REQUEST_CHANGES

Eight of ten items are resolved. Two small plan edits remain at MEDIUM. The first is R2-1: name the `/safety` streams as 4.11 sinks. The second is the N-4 residual: list `files/tools.test.ts` under the runtime-mark change, or define a testing route through `buildToolSet`, and correct "10 ファイル" to 15. N-11 is LOW (narrow spec.md:169). Each fix is one or two lines; a whole-plan re-review is not needed.

## Hallucination Signal
forced: false

## Adjudication (orchestrating session, 2026-12-14)

| Item | Decision | Evidence |
|---|---|---|
| N-4 residual (toTool runtime mark vs `files/tools.test.ts`; file count) | stands (MEDIUM) | `packages/ai-core/src/files/tools.test.ts:55` calls `aciTool.toTool(` directly; 18 test files use `.toTool(` or `generateText({` (count in plan.md says 10) |
| N-11 residual (spec Clarification not narrowed for signature failure) | stands (LOW) | spec.md Clarifications 2026-12-14, second bullet |
| R2-1 (`/safety` streams missing from the 4.11 sanitiser list) | stands (MEDIUM) | plan.md C19 Responsibility and File Structure row list only the 4 existing agent routes |

`/sdd-remediate` reached its 2-round cap. These three items are left for the design checkpoint and were not fixed in this run.

## Post-checkpoint fixes (2026-12-14, at the user's request)

- **N-4 residual (MEDIUM)**: fixed. No bypass of the `buildToolSet` mark is added. Tests that run write/destructive tools go through `buildToolSet` with an approval-gated runtime (`createApprovalGate` + `createMemoryAuditLog`). `files/tools.test.ts` row updated. Test file count corrected 10 → 18.
- **R2-1 (MEDIUM)**: fixed. `/api/safety/runs` start and approvals resume streams pass through `createSanitizingUIStream`. Updated: C19 4.11 sentence, C12 interface, `safety/agent.ts` row, both safety route rows (with sanitization tests), traceability row 4.11 (adds C12).
- **N-11 residual (LOW)**: fixed. spec.md Clarification now separates ledger mismatches (reject the response, run stays pending) from signature mismatches (run ends with stop reason `error`). This matches plan Error Handling.
