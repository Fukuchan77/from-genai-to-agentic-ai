HEAD: 38caa4190d1a17b8e2adf2f8eebf78a85dad1580

## Critique
### [MEDIUM] 公開された写像説明が `readOnlyHint: true` と `destructiveHint` 欠落の実装結果に反している (prior: stands, fixed)
**Location**: `docs/modules/3-1-aci-and-mcp.md:131`
**Issue**: モジュール文書・steering・実装コメントは `destructiveHint` の欠落を常に `destructive` と説明する一方、実装は `readOnlyHint: true` なら欠落時に `read-only` を返す。
**Evidence**: タスクの完了条件は「`readOnlyHint === true` かつ `destructiveHint !== true` → `read-only`」であり、実装も `if (readOnly === true) return destructive === true ? "destructive" : "read-only";` です。しかし文書は「`destructiveHint` が欠落 → `destructive`」とし、steering (`.sdd/steering/tech.md:78`) とコメント (`packages/ai-core/src/mcp/risk.ts:17-18`) も欠落を破壊的と断定しています。
**Confidence**: high
**Proof**: `mise run test` を実行し、`packages/ai-core/src/mcp/risk.test.ts:11-16` の `{ readOnlyHint: true } → "read-only"` を確認してから、文書の 131 行および steering の 77-79 行と比較する。
**Fix**: 文書、steering、コメントを写像の順序どおりに修正する。すなわち、`readOnlyHint: true` かつ `destructiveHint` が欠落・`false` の場合は `read-only`、両ヒントが欠落した場合や不正値の場合は `destructive` と明記する。

### [LOW] 完了済みタスクのトレーサビリティが実在しないコミットを指している
**Location**: `specs/004-harness-evals-safety/traceability.md:66`
**Issue**: 完了済みの 12.1 を記録するコミット欄が実在するコミットではなく `COMMIT_12_1` のプレースホルダーである。
**Evidence**: `~/.agents/AGENTS.md:68-70` は traceability がテストとコミットを指すことを要求しますが、`git rev-parse --verify 'COMMIT_12_1^{commit}'` は `fatal: Needed a single revision` で失敗します。
**Confidence**: high
**Proof**: `git rev-parse --verify 'COMMIT_12_1^{commit}'` を実行する。
**Fix**: この変更を含む実際のコミット SHA を記録するまで 12.1 を完了として記録しないか、コミット後に `COMMIT_12_1` を実 SHA に置き換える。

## Verdict
REQUEST_CHANGES
## Adjudication

| Finding | Decision | Evidence |
|---|---|---|
| MEDIUM: doc, steering and `risk.ts` comment say a missing `destructiveHint` is always `destructive`, but `{ readOnlyHint: true }` maps to `read-only` | stands, fixed | `risk.ts` returns `read-only` for `readOnlyHint: true` with `destructiveHint` absent, and `risk.test.ts` pins it. The three texts now say the default `true` applies only when `readOnlyHint` is not `true`. Full gate re-run green (ai-core 5501, web 1774, eval-suite 46, root 484, docs:check). |
| LOW: traceability row holds the placeholder `COMMIT_12_1` | stands, fixed after commit | The placeholder is replaced with the real SHA right after the implementation commit, before the records commit. |

Verdict after adjudication: APPROVE_WITH_NOTES (no CRITICAL or HIGH finding stands).
