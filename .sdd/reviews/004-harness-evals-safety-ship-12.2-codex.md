HEAD: a725ad60edbac6de0f2ac6d808e1a65da9c53d72

## Critique
### [MEDIUM] MCP モジュール文書が現在の登録契約とリスク区分に矛盾している
**Location**: `docs/modules/3-1-aci-and-mcp.md:156`
**Issue**: 文書が、許可リストに含まれる `write` / `destructive` ツールも登録されないと説明し、さらに `writeFile` を `destructive` と誤記しているため、実装と 12.2 の完了条件を誤って伝えています。
**Evidence**: 同じ文書の 151 行は「許可リストに足せば、レジストリは区分付き（`write` / `destructive`）で登録します」と正しく説明する一方、156 行は「`read-only` でないツールは登録しない」、157 行はその `registered: false` 状態を説明しています。さらに 172 行は `writeFile` を ``writeFile`（`destructive`）`` としています。しかし実装は `packages/ai-core/src/mcp/connect.ts:286-288` で許可済みツールをリスク区分にかかわらず登録し、`toolsFor` で返却対象だけを絞ります。また `packages/ai-core/src/mcp/risk.ts` の写像では `{ readOnlyHint: false, destructiveHint: false }` の `writeFile` は `write` です。これは、保守に必要な契約・判断を正確にプロジェクト文書へ残すという `~/.agents/AGENTS.md:71-74` に反します。
**Confidence**: high
**Proof**: `mise run test` で `packages/ai-core/src/mcp/connect.test.ts` の `registers write, destructive and unannotated tools with their risk class` を実行すると、許可済みの `writer` が `{ risk: "write", registered: true }` であることを確認できます。`docs/modules/3-1-aci-and-mcp.md:151,156,172` と比較すると矛盾します。
**Fix**: 156〜159 行を「許可リストに入った非 read-only ツールはリスク区分付きで登録されるが、既定の `toolsFor` は返さず、承認ゲートなしの `buildToolSet` も拒否する」と修正し、172 行の `writeFile` の区分を `write` に直してください。既定の files 許可リストでは両ツールが `registered: false` なのは、リスクではなく許可リストにないためだと明記してください。

## Verdict
REQUEST_CHANGES
## Adjudication

| Finding | Decision | Evidence |
|---|---|---|
| MEDIUM: module doc lines 156-157 say a non-read-only tool in the allow-list is not registered, and line 172 labels `writeFile` as `destructive` | stands, fixed | `connect.ts` registers every allowed, adaptable tool with its class, and `connect.test.ts` pins `{ risk: "write", registered: true }` for `writer`; `risk.ts` maps `{ readOnlyHint: false, destructiveHint: false }` to `write`. Lines 156-157 now say the tool is registered with its class but `toolsFor` returns `read-only` only by default and `buildToolSet` without a gate rejects the rest; line 172 says `writeFile` (`write`) is not registered because it is not in the allow-list. `docs:check` and the full gate re-run green (ai-core 5510, web 1776, eval-suite 46, root 484, 247 doc references). |

Verdict after adjudication: APPROVE_WITH_NOTES (no CRITICAL or HIGH finding stands).
