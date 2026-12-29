HEAD: 38caa4190d1a17b8e2adf2f8eebf78a85dad1580

## Critique
### [MEDIUM] 12.1 の宣言済み境界外に Web・fixture・文書を変更している
**Location**: `specs/004-harness-evals-safety/tasks.md:472`  
**Issue**: 12.1 の `_Boundary:_` にない 7 ファイルを変更しているが、`plan.md` に境界を拡張する明示的な更新がありません。  
**Evidence**: タスクの境界は ``ai-core/mcp/risk.ts``, ``risk.test.ts``, ``connect.test.ts`` のみです。一方、差分には `apps/web/app/api/mcp/chat/route.test.ts`、`apps/web/e2e/real-server.spec.ts`、3 個の `apps/web/e2e/fixtures/*`、`docs/modules/3-1-aci-and-mcp.md`、`.sdd/steering/tech.md` が含まれます。`tasks.md:30-32` は Web テスト／fixture が `writeFile` の区分変更に追随する必要を説明していますが、`_Boundary:_` を更新しておらず、文書・steering の変更も列挙していません。なお、Web テスト自体は弱体化しておらず、`route.test.ts:221-234` は `writeFile` と `deleteFile` の両方を 400 で拒否することを確認し、`real-server.spec.ts:274-280` も `writeFile` が `registered: false` のままであることを確認しています。  
**Confidence**: high  
**Proof**: `git diff --name-only HEAD` の結果を `specs/004-harness-evals-safety/tasks.md:472` の `_Boundary:_` と比較すると、上記ファイル群が境界外であることを確認できます。  
**Fix**: C10 の `plan.md` のファイル計画と、12.1／必要なら 12.2 の `_Boundary:_` を実際に変更する Web テスト、生成 fixture、モジュール文書、steering ファイルまで明示的に拡張し、その必要性を記録してください。

### [LOW] モジュール文書の write 行が実装・同一段落の説明と矛盾している
**Location**: `docs/modules/3-1-aci-and-mcp.md:130`  
**Issue**: 表は `readOnlyHint: false` の正しい write ケースを除外し、型不正の `readOnlyHint` を write と読める条件に含めています。  
**Evidence**: 表の条件は「`readOnlyHint` が `false` 以外（欠落を含む）で、`destructiveHint: false`」ですが、実装は `risk.ts:31-33` の `isMalformed(readOnly)` により型不正を `destructive` とし、`{ readOnlyHint: false, destructiveHint: false }` を `write` にします。文書自身も `docs/modules/3-1-aci-and-mcp.md:134` でこの同じオブジェクトを `write` と説明しており、表と矛盾しています。  
**Confidence**: high  
**Proof**: `mise run test` で `packages/ai-core/src/mcp/risk.test.ts:28-35` の `{ readOnlyHint: false, destructiveHint: false } → "write"` を確認し、文書表の 130 行と比較してください。  
**Fix**: write 行を、たとえば「`readOnlyHint` が `true` でなく（`false` または欠落）、両ヒントの値が不正でなく、`destructiveHint: false`」のように、実装および不正値は fail-closed とする規則に一致させてください。

## Verdict
REQUEST_CHANGES
## Adjudication

| Finding | Decision | Evidence |
|---|---|---|
| MEDIUM: changes outside 12.1's `_Boundary:_` (web test, E2E spec, 3 generated fixtures, module doc, steering) | escalated | The files are real (`git diff --name-only HEAD`). Each one is needed: before the web edits, `mise run gate` failed 4 web tests (`route.test.ts` ×2 expectations, 3 fixture-staleness checks in `mcp/chat` and `mcp/servers`) because `writeFile` is now `write`. The wave record in `pdca/do.md` already predicted this. Whether to widen the 12.1 boundary in `tasks.md` and `plan.md` is a scope decision, so it goes to the user. No test was weakened: `writeFile` and `deleteFile` are both still rejected with 400 and `registered: false`. |
| LOW: doc table row for `write` contradicted the implementation | stands, fixed | The row read "`readOnlyHint` が `false` 以外"; `risk.test.ts` has `{ readOnlyHint: "true", destructiveHint: false }` → `destructive`. Row now reads "欠落または `false`、かつ `destructiveHint: false`（両方とも真偽値）". Gate re-run green. |

Verdict after adjudication: APPROVE_WITH_NOTES (one scope decision open for the user).
