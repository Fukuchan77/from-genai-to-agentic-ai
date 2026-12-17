HEAD: 372a96494dcc44e10aafd2d145b1f58beef4d07c

## Critique
### [HIGH] 外部出力を `RunSafety` なしで再読でき、taint と承認ゲートを迂回できる
**Location**: packages/ai-core/src/context/tool-output-store.ts:142
**Issue**: 外部コンテンツ由来の断片を `RunSafety.ingest` せずに返せるため、その後の write / destructive ツール呼び出しが「外部コンテンツを取り込んだ run」として承認対象にならない。
**Evidence**: `options.safety === undefined ? wrapExternalContent(...) : options.safety.ingest(...)` は、安全状態の記録なしで外部断片をモデルへ渡す経路を明示的に提供しており、テストもその経路を許容している（`tool-output-store.test.ts:294-303`）。これは task 6.2 の「外部コンテンツだった出力の断片は…`RunSafety.ingest` を通して区切って返し（taint が立つ）」という完了条件（`specs/004-harness-evals-safety/tasks.md:242`）と、外部コンテンツを取り込んだ run では write / destructive 操作を必ず承認経由にする要件（`specs/004-harness-evals-safety/spec.md:130`）に反する。被害範囲最小化とサーバー側承認の規則（`.sdd/memory/constitution.md:130-135`）にも反する。
**Confidence**: high
**Proof**: 外部 origin を持つ出力を保存し、`createReadToolOutputTool(store)` を `safety` なしで作成して呼んだ後も `createRunSafety(...).tainted()` が `false` のままであることを確認する回帰テストを追加し、`mise run gate` を実行する。
**Fix**: `createReadToolOutputTool` には run の `RunSafety` を必須で渡し、origin 付き出力の返却は必ず `safety.ingest()` を通す。安全状態を渡せない構成は作成時に `ConfigError` で拒否する。

### [MEDIUM] スパン名・イベント名・リンク属性は秘密情報の除去対象外
**Location**: packages/ai-core/src/observability/redact.ts:102
**Issue**: レダクタは通常の属性、イベント属性、status message しか処理せず、span name、event name、span link の属性には秘密情報や認証情報の形がそのまま残る。
**Evidence**: `redactSpan()` は `name: span.name` と `links: span.links` をそのままコピーし（`redact.ts:103,114`）、イベントも `{ ...event, attributes: ... }` として `event.name` を保持する（`redact.ts:115-119`）。要件 5.4 は「スパンに API キー等の認証情報を記録しない」としている（`specs/004-harness-evals-safety/spec.md:148`）。ローカル学習用トレースでも認証情報を常に除くという統治規則（`.sdd/memory/constitution.md:154-156`）に反する。
**Confidence**: high
**Proof**: `secretValues` と credential-shaped value を含む `span.name`、`span.addEvent(secret)`、および `links: [{ context, attributes: { value: secret } }]` を持つ span を export し、exported span の全フィールドに値が残らないことを `redact.test.ts` で検証する。
**Fix**: span name と event name も scrub し、`span.links` をコピーせず link ごとに `attributes` を `scrubAttributes()` へ通した新しい配列を作る。これらを `recordContent` の有無にかかわらず credential redaction の対象にする。

### [MEDIUM] 非正規な JSON Unicode escape で表現された秘密値を除去できない
**Location**: packages/ai-core/src/observability/redact.ts:37
**Issue**: configured secret の raw 表現と `JSON.stringify()` の一形式しか照合しないため、等価な `\uXXXX` escape で JSON 化された秘密値が span attribute に残る。
**Evidence**: scrubber は `needles.add(secret)` と `needles.add(JSON.stringify(secret).slice(1, -1))` のみを登録する（`redact.ts:39-43`）。たとえば raw secret が `pa"ss` のとき、`{"value":"pa\\u0022ss"}` は有効な JSON で同じ値を表すが、`pa"ss` と `pa\\"ss` のどちらにも一致しない。task 14.1 は「すべてのスパンの属性から `secretValues` の値と認証情報の形を除く」と定める（`specs/004-harness-evals-safety/tasks.md:552`）ため、現在の JSON-escaped test は canonical な `JSON.stringify` 出力しか覆えていない。
**Confidence**: high
**Proof**: `secretValues: ['pa"ss']` とし、`gen_ai.tool.call.arguments` に `{"value":"pa\\u0022ss"}` を入れた span を export して、現実装では `\\u0022` 表現が残ることを再現するテストを追加する。
**Fix**: JSON string literal を認識して escape を復号しながら configured secret と照合し、元の span text 上の該当範囲を `[REDACTED]` に置換する。少なくとも `\uXXXX`、surrogate pair、quote、backslash を含む secret の回帰ケースを追加する。

### [LOW] 承認署名鍵の注入値に最小強度がなく、弱い HMAC 鍵を受け入れる
**Location**: packages/ai-core/src/safety/approval-gate.ts:116
**Issue**: 公開された `secret` 注入経路が空配列しか拒否しないため、1 byte の署名鍵で承認要求を署名する gate を生成できる。
**Evidence**: 実装は `deps.secret.length === 0` のみを拒否し、それ以外を `Uint8Array.from(deps.secret)` として採用する（`approval-gate.ts:116-122`）。承認要求はサーバー側で署名しなければならない（`.sdd/memory/constitution.md:135`）一方、弱い crypto を許すことは敵対的レビューのゼロ許容項目である（`/Users/k-fukuda/.agents/skills/adversarial-review/SKILL.md:29`）。task 7.4 も既定鍵を 32 random bytes と定めている（`specs/004-harness-evals-safety/tasks.md:286`）。
**Confidence**: medium
**Proof**: `new Uint8Array([0])` を渡した `createApprovalGate()` が現在は成功し、32 byte 未満を拒否する回帰テストを追加すると失敗することを確認する。
**Fix**: 明示注入値も 32 bytes 固定で検証して短い鍵を拒否する。テストは 32 byte の固定テスト鍵へ更新し、プロダクションの既定鍵とテスト用鍵の双方をこの不変条件で覆う。

## Verdict
REQUEST_CHANGES
## Adjudication（2026-12-17、コーディネーター）

| 指摘 | 判定 | 根拠 |
|---|---|---|
| HIGH（`RunSafety` なしで外部の断片を返せ、taint が立たない） | 成立 | `tool-output-store.ts:141-144` は `options.safety === undefined` のとき `wrapExternalContent` だけを返し、run の状態を何も変えない。`tool-output-store.test.ts:294` がこの経路を許容している。6.2 の完了条件は「`RunSafety.ingest` を通して区切って返し（taint が立つ）」。製品コードの呼び出し側はまだない（呼び出しは 8.3 以降）が、API が迂回を許す |
| MEDIUM（span name、event name、link の属性を除去しない） | 成立、フォローアップ | `redact.ts:103` `name: span.name`、`:114` `links: span.links`、`:115-119` が `event.name` を保持する |
| MEDIUM（`\uXXXX` の非正規な escape の秘密値が残る） | 成立、フォローアップ | `redact.ts:39-43` は生の値と `JSON.stringify` の 1 形式だけを照合する |
| LOW（注入した署名鍵の最小長がない） | 成立、フォローアップ | `approval-gate.ts:116` は長さ 0 だけを拒否する。注入の経路はテスト用 |

判定: HIGH 1 件が成立したので **NO-GO**。6.2 を未チェックに戻し、何もコミットしない。
