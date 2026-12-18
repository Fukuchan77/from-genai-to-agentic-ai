HEAD: a725ad60edbac6de0f2ac6d808e1a65da9c53d72

## Critique
### [MEDIUM] `registered` の意味変更により、書き込みツールが MCP チャット UI の既定許可リストと選択肢へ入る
**Location**: `apps/web/components/mcp/McpPanel.tsx:71`
**Issue**: `write` / `destructive` ツールが `registered: true` になったため、UI がそれらを既定選択・選択可能として送信し、`/api/mcp/chat` により 400 で拒否される。
**Evidence**: `connect.ts:294-301` は許可リストにあり適応可能な全リスク区分を `registered: true` にし、`connect.test.ts:243-255` も `writer` / `remover` を登録済みと固定している。一方、`McpPanel.tsx:71-76` と `AllowListEditor.tsx:22-24` は `tool.registered` のみを選択可能条件とし、`McpPanel.tsx:152,159` がその `allow` を常にチャット要求へ送る。Route Handler は `route.ts:64-68` で非 `read-only` を拒否するため、ツールはエージェントには到達しないが、通常 UI の既定値が不正な要求になる。これは「`/api/mcp/chat` … 従来どおり `read-only` だけを受け取る」という完了条件に反する（`specs/004-harness-evals-safety/tasks.md:485`、`plan.md:196`）。既存の UI テストは `writeFile` / `deleteFile` を `registered: false` とした旧契約の固定値なので、この回帰を検出できない（`McpPanel.test.tsx:57-62`、`AllowListEditor.test.tsx:15-20`）。なお、境界トリガーの文書2件は 12.1 の `_Boundary:_` に明記され、C10 の File Structure Plan にも列挙されているため、12.2 の境界違反ではない（`tasks.md:474`、`plan.md:546-550`）。
**Confidence**: high
**Proof**: `registered: true, risk: "write"` の `writeFile` を含む `McpPanel` と `AllowListEditor` のテストを追加し、チェックボックスと送信される `allow.files` に `writeFile` が含まれないことを確認する。現状では `defaultAllow` と `loadable` がこれを含め、Route Handler の 400 応答に至る。
**Fix**: `McpPanel.tsx` の `defaultAllow` と `AllowListEditor.tsx` の `loadable` を `tool.registered && tool.risk === "read-only"` に限定する。`registered` の全区分表示は `ServerStatusList` に残し、上記 UI テストの fixture を実際の新契約（write/destructive も `registered: true`）へ更新して非選択・非送信を検証する。必要な Web component/test の変更前に、C10 の File Structure Plan と 12.2 の `_Boundary:_` を明示的に拡張する（`~/.agents/skills/adversarial-review/SKILL.md:31`）。

## Verdict
REQUEST_CHANGES
## Adjudication

| Finding | Decision | Evidence |
|---|---|---|
| MEDIUM: `registered` is now true for write/destructive tools, so `McpPanel.defaultAllow` and `AllowListEditor.loadable` select them and `/api/mcp/chat` answers 400 | stands, fixed (boundary widened with the user's approval, 2026-12-18) | `McpPanel.tsx` and `AllowListEditor.tsx` filtered on `tool.registered` only. Both now require `registered && risk === "read-only"`. New tests `does not offer a registered tool that is not read-only` and `leaves a registered write or destructive tool out of the default allow-list and the choices` failed before the fix and fail again when either filter is removed. The report's side claim that the real-server E2E and `mcp-servers.json` go stale does not hold: the files server's default allow-list names only the four read tools (`github.ts` `filesServerConfig`), so `writeFile` and `deleteFile` stay `registered: false` with "許可リストにありません。". |

Verdict after adjudication: APPROVE_WITH_NOTES (no CRITICAL or HIGH finding stands; the MEDIUM is fixed).
