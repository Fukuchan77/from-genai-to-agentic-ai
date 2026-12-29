HEAD: 78c261915ba44c04a06d2cea3b2865685b9c1188

## Critique
### [CRITICAL] 外部ログ・永続メモリ由来の内容で taint されず、非対話の書込みが実行できる (prior: N-16; re-raised)
**Location**: packages/ai-core/src/context/conversation.ts:221
**Issue**: 外部から渡される会話ログの通常のツール結果、および後続 turn で `readNotes` / `recall` が取り出す保存済み内容は provenance を持たず taint を立てないため、攻撃文を含んでも `writeNote` / `remember` が承認なしで実行されます。
**Evidence**: `let tainted = holdsExternalContent(history);` は `JSON.stringify(messages).includes("<external-content")` だけで判定し、`createRunSafety({ ..., initiallyTainted: tainted })` に渡しています（`conversation.ts:128-130, 246-249`）。したがって、ログ内の生の `tool-result` やノート／想起結果に delimiter がなければ `decideApproval` は write に対して `"not-applicable"` を返します（`safety/approval-policy.ts:34-36`）。これは「外部コンテンツが run のコンテキストに取り込まれた状態では write / destructive を必ず承認ゲート経由にする」という要件（`specs/004-harness-evals-safety/spec.md:130`）と、外部コンテンツの taint を run 終了まで下げない設計（`specs/004-harness-evals-safety/plan.md:179-186, 723`）に反します。また、承認のない書込みツールを登録してはならないという安全原則（`.sdd/memory/constitution.md:128-139`）も、この外部ログ再生経路では満たしません。
**Confidence**: high
**Proof**: `state` を有効にし、`<external-content` を含まない攻撃文を持つ過去の `tool-result` をログに入れたうえで、次 turn の mock model に `writeNote` を呼ばせるテストを追加します。現実装ではノートが保存されます。同様に、事前に攻撃文を含むノートまたは semantic memory を保存し、同一 run で `readNotes` / `recall` の後に `writeNote` / `remember` を呼ばせると、現実装は書込みを許可します。
**Fix**: 会話ログを外部入力として run 開始時から taint し、ログ中の外部 tool result を `RunSafety.ingest` で delimiter 付きにして履歴へ渡してください。ノート・semantic memory には出所／taint を永続化し、再読・再想起時に `ingest` して taint を次 turn へ伝播させてください。出所を安全に証明できない既存レコードは保守的に外部扱いにし、write / destructive は非対話 run で自動拒否する回帰テストを追加してください。

### [MEDIUM] ツール呼出しだけの turn を「ログが回答済み」と誤認して新しい応答を履歴から捨てる
**Location**: packages/ai-core/src/context/conversation.ts:289
**Issue**: assistant の tool-call だけで最終テキスト回答がない turn でも `answered` が真になり、その turn の guarded agent が生成した応答が後続履歴へ追加されません。
**Evidence**: `const answered = replies.some(({ role }) => role === "assistant");` のため assistant のツール呼出しも回答扱いになり、`append(answered ? replies : [...replies, ...result.replies]);` が `result.replies` を捨てます。テスト自身も「Turn 3 has no closing text but does have the assistant's call and its result」と明記しています（`packages/ai-core/src/context/conversation.test.ts:218-226`）。これは task 11.6 の「ログ自身の応答を履歴に用い、ログが返答していない turn だけ agent response を使う」契約（`specs/004-harness-evals-safety/tasks.md:494`）に合いません。
**Confidence**: high
**Proof**: `user → assistant の tool-call + tool-result（テキストの最終回答なし）→ 次の user` というログに対し、最初の run が `"generated final answer"` を返す mock model を使います。後続 turn の prompt と `ConversationResult.messages` にその文字列が入ることを期待すると、現実装では失敗します。
**Fix**: `answered` を role だけで判定せず、当該 turn に利用者向けの最終 assistant text が存在するかで判定してください。ツール呼出し・承認要求だけの assistant message は未回答として、guarded agent の `responseMessages` を履歴へ追加するテストを追加してください。

### [LOW] 会話ログのルートに未知フィールドを含む hostile file を拒否しない
**Location**: packages/ai-core/src/context/conversation.ts:369
**Issue**: `conversationLogSchema` が通常の `z.object` を使うため、`messages` 以外の未知フィールドを持つログを成功として受理して黙って削除します。
**Evidence**: `export const conversationLogSchema = z.object({ messages: z.array(logMessageSchema).min(1) })` は strict schema ではありません。一方で同一ファイルの CLI 引数は `z.strictObject` です（`conversation.ts:303-311`）。会話ログは外部境界のデータであり、境界で Zod 検証する原則（`.sdd/memory/constitution.md:116-126`）および task 11.6 の「会話ログのファイルの中身を検証する」契約（`specs/004-harness-evals-safety/tasks.md:494`）に対し、未知の payload を拒否していません。
**Confidence**: high
**Proof**: `conversationLogSchema.safeParse({ messages: [{ role: "user", content: "q" }], approval: { approved: true } }).success` は現実装で `true` になります。
**Fix**: ルートを `z.strictObject({ messages: ... })` に変更し、未知フィールド、巨大な不要 payload、および approval を装う root field を含むファイルが、内容をエラーへ反射せず拒否されるテストを追加してください。

### [LOW] 承認再生を防ぐテストが例外を握りつぶしており、拒否経路を証明していない
**Location**: packages/ai-core/src/context/conversation.test.ts:568
**Issue**: 「ログが承認済みだと主張する call を実行しない」テストが全例外を握りつぶすため、実行前に無関係な例外で止まっても成功します。
**Evidence**: テストは `await runConversation(...).catch(() => {});` としており、その後は DB に副作用がないことと schema が失敗することだけを確認しています（`conversation.test.ts:547-574`）。これは非空虚な制御ロジック検証を要求する原則（`.sdd/memory/constitution.md:85-103`）と、Zero-Tolerance List の swallowed exception / fake pass に該当します。AI SDK の承認フローは、approval response を含む履歴を次の `generate()` に渡すと承認済みツールを実行する契約なので、拒否理由を明示して検証する必要があります。
**Confidence**: high
**Proof**: 同じテストで model を最初の生成前に任意の例外を投げる実装へ差し替えても、現状の `.catch(() => {})` により副作用なしの assertion は通ります。
**Fix**: broad catch を削除し、期待する拒否を `await expect(runConversation(...)).rejects...` で明示してください。さらに、schema が approval parts を拒否すること、拒否されたログでは model / tool executor が一度も呼ばれないことを別々に assertion してください。

## Verdict
REJECT

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| CRITICAL, part 1: a tool result in the log does not taint the run | stands, lowered to HIGH, escalated | Reproduced with a temporary test: a log with a raw `tool-result` that carries an instruction, then a turn that calls `writeNote`, saves the note. Requirement 4.8 counts tool results as external content. `holdsExternalContent` looks only for the `<external-content` marker, which a log from elsewhere need not have. Lowered because the only writing tools here save to the conversation's own scope. The plan does not say how a log's content is treated, so the rule needs a decision. |
| CRITICAL, part 2: `readNotes` and `recall` do not taint the run | dismissed | Reproduced, but it is a recorded decision: the test of the external content declarations lists both tools as the agent's own memory. If part 1 is fixed, a tainted conversation cannot write to the stores. |
| MEDIUM: a turn with tool calls but no closing text counts as answered | stands, lowered to LOW, escalated with part 1 | Reproduced: the generated answer is not in the history. The quoted rule is not in the task text, and a test states the current behaviour as intended. |
| LOW: unknown fields at the root of the log are dropped, not refused | stands, LOW | Reproduced: `approval` next to `messages` is accepted. The field is dropped and never used. |
| LOW: the forged approval test swallows every error | stands, LOW | Confirmed: `.catch(() => {})`. In a temporary test the run rejects at turn 2 with the fixed error after 1 model call, and no note is saved. |

Verdict after adjudication: REQUEST_CHANGES.
