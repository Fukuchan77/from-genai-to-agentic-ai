HEAD: 4288d2ffca6f4c233c26806323721d33af7a3c70

## Critique

レビュー・トリガーの確認: `keepRecentExchanges` を 1 から 2 にした既存テスト 2 件は、今回の「同一質問内の古い exchange も圧縮する」挙動に合わせたものです。孤立した tool result のテストは不正な result を保持側に残して `validateModelMessages` の失敗を確認し続けており、旧来の「一度だけ圧縮」テストは新規の長い tool loop 統合テストが `keepRecentExchanges: 1` で連続 Compaction を検証しています。したがって、この変更自体による tool call/result・承認ペア・質問・既存要約・外部コンテンツ delimiter・結果種別の検証弱化は確認されませんでした。

### [MEDIUM] 保留中のツール exchange に挟まれた provider `custom` メッセージを要約してしまう
**Location**: packages/ai-core/src/context/compaction.ts:233
**Issue**: provider `custom` メッセージが tool call と対応する result の間に現れると、同一ターンの `custom` を原文のまま残すという C2 の規則に反して要約入力へ移動します。  
**Evidence**: C2 は「`同じターンの provider の custom メッセージとシステムメッセージは要約しない`」と定めています（`specs/004-harness-evals-safety/plan.md:96`）。一方、実装は `groupMessageExchanges(work)` の exchange を `kind === "tool-exchange"` なら圧縮対象として数え、対象 exchange の全 message を `replaced` に追加します。  
```ts
const isWork = (kind: string) => kind === "assistant" || kind === "tool-exchange";
const fold = isWork(exchange.kind) && surplus > 0;
(fold ? replaced : tail).push(...exchange.messages);
```
AI SDK は保留中の tool call / approval がある間の assistant message を同じ `tool-exchange` に含めるため、`[tool-call] → [assistant custom] → [tool-result]` は一単位として `replaced` に入り、custom checkpoint も消えます。既存テストは完結済み exchange の**間**に置いた custom message だけを確認しています（`packages/ai-core/src/context/compaction.test.ts:983-996`）。  
**Confidence**: medium  
**Proof**: `user(question), call("c1"), customCheckpoint, result("c1"), ...step("c2")` を `keepRecentExchanges: 1` で圧縮する回帰テストを追加し、`customCheckpoint` が要約器入力にも消費後の履歴にも含まれない現状を確認してください。C2 準拠の期待値は、checkpoint を原文のまま残すことです。  
**Fix**: `groupMessageExchanges` が返す `tool-exchange` 内に custom-only assistant message がある場合は、その exchange 全体を保持側に回すか、provider checkpoint を安全に保持できる別の境界規則を定義して実装・テストしてください。ツール call/result と approval request/response の原子性は維持してください。

## Verdict
REQUEST_CHANGES

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: a provider `custom` message inside a pending tool exchange is summarized | stands, lowered to LOW | Reproduced with a temporary test: `[call, custom, result]` is replaced as one exchange and the checkpoint is gone. It takes a custom-only assistant message between a call and its result; in this repository only tests build `custom` messages. Follow-up. |

Verdict after adjudication: APPROVE_WITH_NOTES.
