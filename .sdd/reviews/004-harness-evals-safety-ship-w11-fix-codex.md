HEAD: 0fb947abdbbef7b103edbc43bb908492cca01e99

### [HIGH] ログ内の assistant メッセージに含まれる tool result は、当該 turn で taint されない（partly resolved）
**Location**: `packages/ai-core/src/context/conversation.ts:128-130, 310-318`  
**Issue**: 通常の `role: "tool"` 結果は taint されるようになりましたが、assistant メッセージ内の `tool-result` だけで終わる turn は「回答済み」と誤判定され、結果を history に入れる前に run が始まります。したがって、その tool result を含む turn で write ツールが承認なしに実行可能です。  
**Evidence**: `isAnswered()` は最後の非 user メッセージの role が `assistant` なら真を返します。一方、`holdsToolOutput()` は assistant 内の `tool-result` を外部として認識します。しかし `answered` の場合、`logged.replies` は `runTurn()` の**後**に `appendLogged()` されます。既存の追加テストにも assistant 内の `tool-result` という有効な表現があります（`conversation.test.ts:600-621`）。  
**Confidence**: high  
**Proof**: `user → assistant[{ tool-call(providerExecuted), tool-result }] → user` のログを用意し、最初の turn のモデルに `writeNote` を呼ばせます。現実装では、最初の run の prompt に tool result がなく、`initiallyTainted` も false のため書込みが拒否されません。  
**Fix**: 回答済み判定を role ではなく「最後の assistant メッセージに利用者向け text part があるか」で行ってください。assistant 内の tool result だけで終わる turn を未回答として、run 前にその replies を history へ追加し、生成回答を保存する回帰テストを追加してください。通常のログ tool result が taint されるという先行 finding はこの点を除き解消されています。

### [LOW] tool-call だけの assistant メッセージを最終回答とみなす（partly resolved）
**Location**: `packages/ai-core/src/context/conversation.ts:128-130`  
**Issue**: ログが利用者向けの最終テキストを持たない場合にも、最後のメッセージが assistant role であれば生成回答を履歴に保存しません。  
**Evidence**: learner の決定および更新後 plan は、質問または tool result で終わる turn を未回答として扱い、生成回答を残す契約です。ところが `isAnswered()` は content を検査せず、`assistant` role だけで回答済みにします。  
**Confidence**: high  
**Proof**: assistant content が `tool-call` と `tool-result` のみで、text part を持たない turn を入力し、モデルが `"generated final answer"` を返すようにします。後続 turn の prompt と `ConversationResult.messages` にこの文字列が含まれるべきですが、現実装では含まれません。  
**Fix**: 最終 assistant **text** を検査して回答済みを決めてください。tool-call、tool-result、approval request、reasoning のみの assistant message は未回答として扱うテストを追加してください。

### [LOW] 会話ログ root の未知フィールドを拒否する（resolved）
**Location**: `packages/ai-core/src/context/conversation.ts:397-416`, `packages/ai-core/src/context/conversation.test.ts` の追加 schema テスト  
**Issue**: 先行 finding は解消されています。  
**Evidence**: `conversationLogSchema` が `z.strictObject({ messages: ... })` に変更され、`approval` と秘密らしい値を含む root フィールドを拒否し、エラーに値を反射しないテストも追加されています。  
**Confidence**: high  
**Proof**: `conversationLogSchema.safeParse({ messages: [{ role: "user", content: "q" }], approval: { approved: true } })` は失敗します。  
**Fix**: 不要です。

### [LOW] 偽造承認ログのテストが例外を握りつぶす（resolved）
**Location**: `packages/ai-core/src/context/conversation.test.ts:690-725`  
**Issue**: 先行 finding の broad catch は除去されています。  
**Evidence**: 以前の `.catch(() => {})` はなくなり、`await expect(run).rejects.toBeInstanceOf(PlatformError)` により run の拒否が明示的に検証されています。副作用なしと schema 拒否も別途確認されています。  
**Confidence**: high  
**Proof**: モデル実行中の任意例外はもはや無条件に成功として握りつぶされません。  
**Fix**: 不要です。

### [HIGH] ログ上の agent 自身の `readNotes` / `recall` 結果まで外部扱いにする新規回帰
**Location**: `packages/ai-core/src/context/conversation.ts:141-149, 248-250`  
**Issue**: learner が 2026-12-23 に明示した「agent 自身の `readNotes` と `recall` の結果は external ではない」という決定に反して、ログに再生されたこれらの結果が無条件に taint されます。  
**Evidence**: 新設された `holdsToolOutput()` は `message.role === "tool"` なら tool 名・出所を問わず true を返します。そのため `toolName: "readNotes"` または `toolName: "recall"` の tool result も `appendLogged()` で taint を恒久化し、以降の non-interactive turn から `writeNote` / `remember` を拒否します。これは今回の `holdsToolOutput()` 導入による新しい分類です。  
**Confidence**: high  
**Proof**: `user → readNotes の tool-call/result → assistant text → user("write it down")` のログを `state` memory で replay し、後続モデルに `writeNote` を呼ばせます。現実装では note は保存されません。同じ構成で `recall` と `remember` でも再現します。  
**Fix**: ログの tool result に、少なくとも `readNotes` と `recall` が agent 自身の信頼済みメモリ読み取りであることを区別できる provenance を保持し、その provenance を持つ結果を taint 対象から外してください。`readNotes` / `recall` の両方で後続 write が許可されることと、外部 tool result では拒否されることを対にした回帰テストを追加してください。

## Verdict
REQUEST_CHANGES

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| HIGH: a turn that ends with a tool result inside an assistant message starts untainted | stands, lowered to LOW; fixed | The result was not in that run's context either, so requirement 4.8 was not broken, and it tainted every later turn. It did break the plan's rule that a turn ending with a tool result is unanswered. Such a turn is now answered from its result, which taints it first; a test covers it. |
| LOW: an assistant message without text counts as the answer | same cause; fixed for tool results | The schema refuses a log that ends a turn with an open call or an approval. A message with only reasoning or blank text stays the log's reply, as the plan says. |
| HIGH: `readNotes` and `recall` results in a log taint the run | dismissed | The recorded decision is about the live tools, whose results come from the agent's own store. A tool name in a log file proves nothing about its origin. The rule the learner approved is that every write is denied once the log holds a tool result. A test confirms that the live memory tools do not taint later turns. |

Verdict after adjudication: APPROVE_WITH_NOTES; the change made for the first finding is reviewed in the next report.
