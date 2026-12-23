HEAD: 0b17c4f3212019551a5ca2c8080f9b009c0079f5

## Critique
### [MEDIUM] スパン名・イベント名・リンク属性を経由して本文／認証情報がそのままエクスポーターへ届く (prior: 成立、フォローアップ)
**Location**: packages/ai-core/src/observability/redact.ts:127  
**Issue**: `recordContent: false` でも span name、event name、link attributes はレダクションも本文除去もされず、エラー文または認証情報を含めればそのまま export されます。  
**Evidence**: `redactSpan()` は `"name: span.name"`、`"links: span.links"`、および `"{ ...event, attributes: ... }"` により event name をそのまま渡しています（127、135〜140行）。task 14.6 の完了条件は「`recordContent: false` のとき、**すべてのスパンから** … エラー文を落とす」であり、Req 5.4 は認証情報をスパンに記録しないことを要求します（`specs/004-harness-evals-safety/spec.md:148`）。これは以前のレビューで「成立、フォローアップ」と判定された未解決事項です。  
**Confidence**: high  
**Proof**: `recordContent: false` の `redact.test.ts` に、エラー文を含む span name、`addEvent()` の event name、link attribute を持つ span を export し、export 対象の全フィールドにその文が存在しないことを検証する回帰テストを追加して `mise run gate` を実行する。現実装では span name、event name、link attribute の検査が失敗します。  
**Fix**: span name と event name にも常時 credential scrubber を適用し、links はコピーせず各 link の attributes を `scrubAttributes()` へ通す。`recordContent: false` の場合は、本文を載せ得る link attributes を除去する規則も明示し、全フィールドを走査するテストで固定する。  

### [MEDIUM] `exception.type` に偽装されたエラー本文が残る
**Location**: packages/ai-core/src/observability/redact.ts:81  
**Issue**: 任意文字列である `Error.name` が `exception.type` として export されるため、`recordContent: false` でもエラー本文を type に入れた例外は漏えいします。  
**Evidence**: `ERROR_TEXT_KEYS` は `"exception.message"` と `"exception.stacktrace"` だけで、`scrubAttributes()` は `exception.type` を本文として落としません（26〜30、79〜82行）。インストール済み `@ai-sdk/otel` は `recordException({ name: error.name, message: error.message, stack: error.stack })` を呼びます。OpenTelemetry SDK 2.12.1 で `error.name = "marker-private-error-text"` とした実測では、exported event に `"exception.type":"marker-private-error-text"` が残りました。task 14.6 は例外の種類を残すことを求めますが、任意の `Error.name` は種類と本文を区別できません。  
**Confidence**: high  
**Proof**: `redact.test.ts` で `Error.name` をツール引数またはプロンプトを引用する文字列に設定し、`recordException()` した span を `recordContent: false` で export する。`exception.type` に当該文字列が残る現在の失敗を確認してから `mise run gate` を実行する。  
**Fix**: `recordContent: false` では `exception.type` を任意文字列のまま出さず、許可した安定的な型名だけを残すか、未知の値を固定の安全な分類（例: `Error` / `unknown-error`）へ正規化する。型名を保つ必要がある例外は、本文を含まない専用の分類コードを生成する。  

## Verdict
REQUEST_CHANGES

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: span names, event names and link attributes are exported as they are | stands at MEDIUM, as decided in the wave 3 ship review; still an open follow-up | Confirmed by reading `redactSpan`. In the installed `@ai-sdk/otel` 1.0.207 the names are built from the operation, the model ID, the step number and the tool name, the event names are constants, and nothing creates links, so no error text reaches them today. 14.4 must not put free text in a span name. Decided by the learner (2026-12-23): fix it before 14.4, in the new task 14.7. Not fixed yet. |
| MEDIUM: an error text placed in `Error.name` stays in `exception.type` | stands, lowered to LOW | Confirmed by reading: `recordErrorOnSpan` passes `error.name`. The task asks to keep the type, and it takes an error whose name is set to free text. Follow-up. |

Verdict after adjudication: APPROVE_WITH_NOTES.
