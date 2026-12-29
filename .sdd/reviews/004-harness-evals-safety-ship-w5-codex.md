HEAD: 4b8da375a4db09fe0bb166f35c8e8c412a9c7b98

## Critique
### [HIGH] `issue_write` の update 操作を実際には禁止していない
**Location**: packages/ai-core/src/mcp/github.ts:157
**Issue**: 許可リストがツール名だけを制限しているため、`issue_write` が受け付ける `method: "update"` も書き込み接続経由で実行可能です。
**Evidence**: Req 4.15 は GitHub への **issue 作成**を破壊的アクションとして求めています（`specs/004-harness-evals-safety/spec.md:137`）。一方、実装は `allow: [GITHUB_ISSUE_WRITE_TOOL]` のみであり、同ファイルは `issue_write` が create と update を兼ねることを明記しています（`packages/ai-core/src/mcp/github.ts:72-76`, `:157`）。さらに PDCA 記録自身が「`method` を `create` に固定する本当の制限は 13.4 側に要る」と認めていますが（`specs/004-harness-evals-safety/pdca/do.md:19`）、13.4 の完了条件にも `method: "create"` のスキーマ強制・update 拒否はありません（`specs/004-harness-evals-safety/tasks.md:531-537`）。現在のテストも説明文の `method=create` を確認するだけで、update が MCP 実行前に拒否されることを検証していません（`packages/ai-core/src/mcp/github.test.ts:172-177`）。
**Confidence**: high
**Proof**: `issue_write` の JSON Schema が `method: "create" | "update"` を返す疑似 MCP サーバーを接続し、`{ method: "update", ... }` を渡した場合に現状では MCP 呼び出しまで到達することを再現する。`method: "update"` がアダプターで拒否され、疑似 MCP クライアントが未呼び出しである回帰テストを追加する。
**Fix**: spec は維持し、GitHub issue 用アダプターを raw MCP ツールの公開前に置く。入力を `method: z.literal("create")` を含む厳格なスキーマで検証し、`update` と update 専用フィールドを MCP 呼び出し前に拒否する。13.4 の _Done when:_ と _Prove:_ にもこの不変条件を明記する。

### [HIGH] S-2 が未実測なのに、外部ツール名を確定値として実装・出荷扱いにしている
**Location**: packages/ai-core/src/mcp/github.ts:78
**Issue**: 認証済み `tools/list` で確認すべき GitHub MCP の書き込みツール名を、未検証の文書情報だけで `issue_write` に固定し、12.3 と第5波を完了扱いにしています。
**Evidence**: 12.3 の完了条件は「ツール名は S-2 で**実測した定数**」です（`specs/004-harness-evals-safety/tasks.md:489-495`）。しかし実装コメントは「live `tools/list` ではなく documentation」と明示し（`packages/ai-core/src/mcp/github.ts:72-76`）、PDCA も `GITHUB_TOKEN` がなく S-2 は未実測だと記録しています（`specs/004-harness-evals-safety/pdca/do.md:19`）。それにもかかわらず同記録は第5波を「完了」とし（`pdca/do.md:5`）、テストはコード内の定数自身に `issue_write` を期待するだけです（`packages/ai-core/src/mcp/github.test.ts:136-140`）。外部状態が判断根拠なら対応するツールで確認するという規則にも反します（`/Users/k-fukuda/.agents/AGENTS.md:26-28`）。これは実測を要求するタスクを、未検証の期待値で緑にするものであり、Zero-Tolerance List の「要件から導かれない期待値によるテスト」の懸念にも該当します（`/Users/k-fukuda/.agents/skills/adversarial-review/SKILL.md:32-39`）。
**Confidence**: high
**Proof**: `GITHUB_TOKEN` を提供できる隔離済み環境で、書き込み設定から接続した hosted GitHub MCP に `tools/list` を実行し、公開されたツール名、`issue_write` の input schema、`X-MCP-Readonly` 非送信時の公開状態を記録する。実測名と実装定数・allow-list が一致することを確認する。
**Fix**: 実測まで 12.3 と第5波の完了印、および Req 4.15 の traceability 上の完了根拠を戻す。実測結果で定数とスキーマを更新し、接続不能なら未実測のまま明示して出荷判定の根拠から外す。

## Verdict
REJECT
## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| HIGH: the write connection's allow-list does not stop `issue_write` `method: "update"` | reproduced, escalated; the user chose to enforce it in 13.4 (2026-12-21) | `mcp/github.ts:157` sets `allow: [GITHUB_ISSUE_WRITE_TOOL]` only; `McpServerConfig` filters by tool name. No caller exists yet (`githubWriteServerConfig` is only re-exported by `mcp/index.ts`); 13.4 builds the issue tool, but its `_Done when:_` does not fix `method` to `create`. Where the restriction lives needs the user's decision. Resolved: 13.4's `_Done when:_` and `_Prove:_` now require a strict schema with `method: "create"` that rejects `update` before the MCP call. |
| HIGH: S-2 unmeasured but the tool name is fixed as a constant | dismissed | `research.md` S-2 entry (approved plan): "トークンがない環境では 12.3 も未実測と記録し、上の期待を「未検証」のまま扱う". The code comment, `do.md` and `traceability.md` record it as unmeasured; the constant is one line to change once measured. |

Verdict after adjudication: APPROVE_WITH_NOTES (the escalated HIGH moves to 13.4 by the user's decision; no change to wave 5 code).
