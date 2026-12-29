HEAD: 9b23cc740978fb0d7bbea448d0751228f42b8c2f

## Critique
### [LOW] 進捗ログの永続化失敗を握りつぶして成功として返す
**Location**: packages/ai-core/src/harness/tools.ts:538
**Issue**: コミット失敗後の `progress.md` 再書き込みが失敗しても例外を捨て、進捗ログに失敗を残せないまま `marked: true` を返します。
**Evidence**: `await writeText(WORKSPACE_PROGRESS_LOG, progressLog.render()).catch(() => undefined);` の直後に `{ marked: true, committed }` を返しています。一方、17.6 の完了条件は「コミットの失敗は進捗ログに記録して `passes` は保つ」です（`specs/004-harness-evals-safety/tasks.md:757`）。これは Zero-Tolerance List の「swallowed exceptions」にも該当します（`/Users/k-fukuda/.agents/skills/adversarial-review/SKILL.md:18`）。
**Confidence**: high
**Proof**: `git commit` を失敗させ、最初の `progress.md` 書き込みは成功・失敗記録を追記した後の二度目の書き込みだけを失敗させる `WorkspaceSession` を使うテストを追加する。現状はツール結果が成功（`marked: true, committed: false`）になり、ワークスペース上の進捗ログにはコミット失敗が残らない。
**Fix**: 再書き込みの失敗を握りつぶさず、`passes` は維持したまま、進捗ログを永続化できなかったことを明示する `ToolExecutionError` または構造化された失敗結果を返す。併せて、進捗ログに失敗を残せない場合を検証する回帰テストを追加する。

### [LOW] 9.1 の PROVE が存在しない停止条件名を指している
**Location**: specs/004-harness-evals-safety/tasks.md:359
**Issue**: `_Prove:_` は `stepCountIs` を停止条件の構成から外すよう指示していますが、実装が構成している関数は `stepLimit` です。
**Evidence**: タスクは「`stepCountIs` を落とす」と記載していますが、実装は `createRunStopConditions()` で `stepLimit(limits.maxSteps, record)` を追加しています（`packages/ai-core/src/agents/stop-conditions.ts:138-142`）。なお、PDCA 記録はこの差異を認識し、実際には `stepLimit` を変異させたと記録しています（`specs/004-harness-evals-safety/pdca/do.md:10`）ため、停止条件保持そのものは説明できます。
**Confidence**: high
**Proof**: `createRunStopConditions()` の `stepLimit(...)` 行を一時的に除去して既存の `guarded-agent.test.ts` の approval 付き step-limit テストを実行する。`step-limit` 期待が失敗するため、実際の PROVE 対象が `stepLimit` であることを確認できる。
**Fix**: 9.1 の `_Prove:_` を「既存の停止条件の合成から `stepLimit` を外す」に更新し、PDCA の説明とタスクの変異手順を一致させる。

### [HIGH] GitHub MCP の実ツール名は未実測のまま残っている (prior: dismissed)
**Location**: specs/004-harness-evals-safety/research.md:336
**Issue**: `issue_write` とその create/update スキーマは、認証済み hosted GitHub MCP の `tools/list` ではなく未検証の公開文書に依存したままです。
**Evidence**: S-2 は「未実測」と明記し、`GITHUB_TOKEN` のある環境での task 12.3 の測定を残しています（`research.md:336-344`）。現在のアダプターは `GITHUB_ISSUE_WRITE_TOOL` を allow-list に固定しています（`packages/ai-core/src/safety/github-issue.ts:172-177`）。これは wave 5 レビューで、承認済み S-2 fallback により dismissed と裁定されています（`.sdd/reviews/004-harness-evals-safety-ship-w5-codex.md:27`）。
**Confidence**: high
**Proof**: `GITHUB_TOKEN` を持つ隔離環境で、書き込み接続の hosted GitHub MCP に `tools/list` を実行し、公開された issue ツール名、`method` の JSON Schema、read-only ヘッダーなしでの可用性を記録する。
**Fix**: この変更内では裁定どおり修正不要とし、task 12.3 で実測を実施するまで、S-2 を未検証のデプロイ時前提として維持する。

## Verdict
APPROVE_WITH_NOTES## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW: the progress-log rewrite after a failed commit swallows its error | stands (follow-up, not blocking) | `harness/tools.ts:538` `await writeText(...).catch(() => undefined)`. The in-memory log still holds the line and the tool result carries `committed: false`, so the model is told; only the workspace copy can miss it. To fix with 17.8, which owns the session loop around the progress log. |
| LOW: 9.1's `_Prove:_` names `stepCountIs`, but the code's step limit is `stepLimit` | stands, fixed in the records | `agents/stop-conditions.ts:138-142` builds `stepLimit(limits.maxSteps, record)`; `do.md` already records that `stepLimit` was mutated. `tasks.md` 9.1 `_Prove:_` now names `stepLimit`. |
| HIGH: the GitHub MCP tool name is still unmeasured (prior: dismissed) | dismissed | Same as wave 5: `research.md` S-2 tells an environment without a token to keep the expectation as unverified. 13.4 uses the exported `GITHUB_ISSUE_WRITE_TOOL` constant only, so a measured name is a one-line change. |

Verdict after adjudication: APPROVE_WITH_NOTES (no CRITICAL or HIGH stands).
