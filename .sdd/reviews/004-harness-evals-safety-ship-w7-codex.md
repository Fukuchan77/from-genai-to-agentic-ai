HEAD: 59205cc92c9c3fc3d2066f61378c943ed95188fd

## Critique
### [HIGH] 承認したパスと実際に変更されるファイルが一致しない
**Location**: packages/ai-core/src/files/operations.ts:618-675  
**Issue**: `writeFile` と `deleteFile` は承認時の入力パスではなく symlink 解決後の実体パスを変更するため、利用者が承認ダイアログで確認した対象と異なるファイルを変更できます。  
**Evidence**: 承認方針は生の入力で評価されます（`approval.policy(toolCall.toolName, toolCall.input)`、`packages/ai-core/src/agents/guarded-agent.ts:248-259`）が、書込みは `writeFile(existing.value, input.content)`、削除は `unlink(real)` を実行します（`operations.ts:618-675`）。`existing.value` / `real` は `resolveWorkspacePath` が symlink を解決して返す実パスです（`packages/ai-core/src/files/path.ts:52-77`）。これは「ツール呼び出し ID と実行予定の引数に束縛した承認」で保護する要件 4.2（`spec.md:125`）と、承認対象の破壊的操作を求める 4.15（`spec.md:137`）の期待を破ります。憲章も承認要否・承認要求をサーバー側で決定・引数に束縛するよう求めています（`.sdd/memory/constitution.md:130-135`）。既知の到達可能な問題としても記録済みです（`specs/004-harness-evals-safety/pdca/do.md:17`）。  
**Confidence**: high  
**Proof**: `root/alias.txt -> root/actual.txt` の symlink を作成し、`alias.txt` を引数として承認済み `writeFile` と `deleteFile` を呼ぶ回帰テストを追加してください。承認要求には `alias.txt` が載る一方、`actual.txt` が書換え・削除されることを確認できます。  
**Fix**: 変更系ツールでは symlink を拒否するか、承認要求の発行前に正規化済み実パスを求め、その正規化済みパスを署名・表示・実行に一貫して使い、実行直前にも解決結果の不変性を確認してください。

### [HIGH] タイムアウト後も承認済み返信が送信され得る
**Location**: packages/ai-core/src/helpdesk/reply-tool.ts:120-126  
**Issue**: 送信開始後に abort または tool timeout が発生すると、呼出し側には timeout が返った後でも、キャンセル不能な `mailbox.send` が outbox への記録を完了できます。  
**Evidence**: 実装は送信直前に一度だけ `abortSignal.throwIfAborted()` を呼んだ後、AbortSignal を渡さずに `await mailbox.send(...)` しています（`reply-tool.ts:120-126`）。一方、共通実行器は `definition.execute(...)` を abort signal と race させ、timeout 時は `{ kind: "timeout" }` を返します（`packages/ai-core/src/aci/define-tool.ts:321-351`）が、開始済み Promise 自体は取り消しません。既存テストは lookup 中の timeout だけを検査し（`reply-tool.test.ts:375-402`）、送信中の timeout を検査していません。これは破壊的な回答送信を承認ゲートの対象にする C11（`plan.md:200-209`）に対し、送信結果の真偽を不明確にします。既知の制限としても記録済みです（`pdca/do.md:18`）。  
**Confidence**: high  
**Proof**: `mailbox.send` を deferred promise にしたテストで、送信開始を待ってから clock を timeout まで進め、呼出しが timeout を返した後に deferred send を解決してください。現状では timeout 結果の後に outbox 記録が完了します。  
**Fix**: `Mailbox.send` に AbortSignal／deadline を受け渡して永続化をキャンセル可能にするか、不可逆な send が開始された後は timeout として完了扱いにせず、送信済み・不明を監査可能な結果として確定してください。送信中 abort・timeout の回帰テストを追加してください。

### [MEDIUM] UI ストリーム上の不正ツール呼出しが以後のステップ観測を黙って落とす
**Location**: packages/ai-core/src/agents/guarded-agent.ts:434-446,494  
**Issue**: UI 変換時の invalid tool call が `onError` を通ると run summary が早期確定し、以後 SDK が継続したステップは `onStepEnd`、`steps`、`toolsCalled` に記録されません。  
**Evidence**: `onStepEnd` は `finalSummary !== undefined` のとき直ちに return します（`guarded-agent.ts:434-435`）が、UI 用 `onError` は常に `finalise(error)` を呼びます（`:494`）。Route Handler はこれを `createAgentUIStreamResponse` にそのまま渡しています（`apps/web/app/api/agent/tools/route.ts:110-132`）。AI SDK 7.1.5 の `toUIMessageStream` は invalid tool call に対応する `tool-error` を UI 変換する際にも `onError` を使います（`packages/ai-core/node_modules/ai/dist/index.js:3832-3834,4140-4151`）。よって task 9.2 の「各ステップ終了時に `RunObserver.onStepEnd` を呼ぶ」契約（`tasks.md:365`）と C5 の観測契約（`plan.md:131`）が UI 経路では成立しません。これは既知の既存不具合です（`pdca/do.md:15-16`）が、今回追加した StepView の完全性を直接損ないます。  
**Confidence**: high  
**Proof**: `createAgentUIStreamResponse` を通す既存の `runToEnd` ヘルパーで、最初の step に存在しないツール名または不正 input、次の step に通常のテキスト回答を出すモデルを使ってください。現在は summary と observer の step 数が実行済みの step 数より少なくなります。  
**Fix**: `NoSuchToolError` / `InvalidToolInputError` など UI で表示するツールエラーでは summary を確定せず、ストリームの `onEnd` で確定するよう `agent.onError` を分離してください。あるいは UI 変換側で `redactToolErrors: false` と安全な tool-error 表現を組み合わせ、真の stream error だけを run failure としてください。

### [LOW] C11 の公開戻り値契約が実装・タスク記録と食い違っている
**Location**: packages/ai-core/src/helpdesk/reply-tool.ts:43-47,99-126  
**Issue**: C11 は `createSendHelpdeskReplyTool` が `MailboxEntry` を返すと定義したままですが、公開実装は `sentAt` を文字列化した `SentReply` を返します。  
**Evidence**: plan は `AciTool<..., MailboxEntry>` としています（`specs/004-harness-evals-safety/plan.md:206`）が、実装は `AciTool<..., SentReply>` を返し、`sentAt: entry.sentAt.toISOString()` に変換します（`reply-tool.ts:43-47,102-126`）。task 13.3 の実装注記は Date を会話メッセージに渡せないためこの逸脱を意図したものだと説明しています（`tasks.md:545`）ため、実行時の変換自体は妥当です。しかし C11 の公開インターフェースが古いままです。外部 AGENTS の「保守者に必要な契約・制約は成果物の文書に残す」規則にも反します（`/Users/k-fukuda/.agents/AGENTS.md:78-81`）。  
**Confidence**: high  
**Proof**: plan の C11 宣言と `@platform/ai-core/helpdesk` から export される `createSendHelpdeskReplyTool` の型を比較する type-level consumer test、または両ファイルの宣言比較で確認できます。  
**Fix**: C11 の戻り値を `SentReply` と明記し、日時を ISO 文字列にする理由と `MailboxEntry` が DB 境界の型であることを公開インターフェースに反映してください。

## Verdict
REQUEST_CHANGES

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| HIGH: approved path and changed file differ through a symlink | stands; fix needs the user's choice | Reproduced with a temporary test: with `alias.txt -> actual.txt`, `writeFile(alias.txt)` replaced the content of `actual.txt` and `deleteFile(alias.txt)` removed `actual.txt`. The target is always inside the allowed root. |
| HIGH: a reply can be sent after the tool reported a timeout | stands; fix needs the user's choice | Reproduced: `send` pending, clock advanced to the limit, result `kind: "timeout"` with a retry hint and 0 rows; 1 row after `send` settled. The generic timeout text is in `aci/define-tool.ts` and the send in `helpdesk/mailbox.ts`, both outside task 13.3's boundary. |
| MEDIUM: one invalid tool call ends step observation on the UI stream | stands (follow-up; existed before this diff) | Reproduced: 2 model calls, `steps: 0`, `stopReason: "error"`, 0 `onStepEnd` calls. |
| LOW: the plan still names `MailboxEntry` as the return type | stands (follow-up; plan change for the user) | `plan.md:206` against `reply-tool.ts` `SentReply`. |

Verdict after adjudication: REQUEST_CHANGES (two HIGH findings stand). Ship decision: NO-GO.
