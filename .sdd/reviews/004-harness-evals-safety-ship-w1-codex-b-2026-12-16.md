HEAD: 031b75144b2a16de55ef9eded2586220065c1f3e

Codex の審査（範囲 B: 文脈、評価、ハーネスの記録、DB、Web、文書の検査）。1 回目の修正を含む。

## Critique

### [MEDIUM] `maxTokens` の不正値で「preview は上限以下」の契約を破る
**Location**: `packages/ai-core/src/context/disclosure.ts:42-55`, `packages/ai-core/src/context/disclosure.ts:90-106`  
**Issue**: `maxTokens` を有限かつ 0 以上の値として検証していないため、負数や `NaN` で返る `preview` が指定上限以下にならない。  
**Evidence**: タスク 6.1 の _Done when_ は「`preview` 自体が `maxTokens` を超えず」と定める一方、実装は `maxTokens` をそのまま `estimateTokens(...) <= maxTokens` と二分探索に渡している。  
**Confidence**: high  
**Proof**: `discloseToolOutput({ toolName: "t", output: "x".repeat(5000), maxTokens: -1, store })` は超過扱いになり、`preview: ""` を返す。空文字列は 0 トークンなので `0 > -1` となり、返却値が上限を超える。`maxTokens: Number.NaN` でも比較がすべて false になり、同じく契約上の比較不能な結果を返す。  
**Fix**: 関数入口で `maxTokens` が有限の安全な整数かつ 0 以上であることを検証し、満たさなければ `ConfigError` 等で拒否する。負数・`NaN`・`Infinity` の回帰テストを追加する。

### [MEDIUM] docs チェッカーが非表示のシナリオと実測・参照ではない値を合格させる (prior: 未確認)
**Location**: `scripts/check-docs.mjs:236-245`, `scripts/check-docs.mjs:282-345`  
**Issue**: `~~~` フェンスと HTML コメントを本文として解析し、さらに必須欄を非空文字列でしか検証しないため、学習者に見えない・または要件を満たさない演習を `docs:check` が合格させる。  
**Evidence**: `proseLines()` がフェンスとして扱うのは `/^\s*```/u` のみであり、`checkScenarios()` は `value !== ""` なら欄を充足扱いにする。これは Req 6.4 の「リファレンス実装のモジュールへの参照」、Req 6.5 の「トークン使用量の実測値」と、タスク 24.1 の各シナリオ構造の検査に反する。  
**Confidence**: high  
**Proof**: 10 個の `### シナリオ N:` ブロック全体を `~~~markdown` と `~~~` で囲む、または `<!--` と `-->` の間に置くと、Markdown では表示されないにもかかわらず、現実装は 10 シナリオとして数える。また、マルチエージェントの欄を `- トークン実測: 未計測`、参照欄を `- 参照モジュール: なし` としても、問題なく通る。  
**Fix**: CommonMark の ````` と `~~~` の両方、および HTML コメントブロックを prose から除外する。シナリオのフィールドはシナリオ直下の同じ字下げ深さに限定し、`参照モジュール` は有効なモジュール参照、`トークン実測` は数値を含む比較実測として検証する回帰テストを追加する。

### [LOW] 進捗ログへモデル入力由来の Markdown/HTML がそのまま流れ込む (prior: 未確認)
**Location**: `packages/ai-core/src/harness/progress-log.ts:57-72`, `packages/ai-core/src/harness/progress-log.ts:102-113`  
**Issue**: `flatten()` は改行・バッククォートしか無害化しないため、エクスポート・コミットされる Markdown ログに画像リンク、HTML、双方向制御文字を注入できる。  
**Evidence**: C14 は進捗ログを「コミットとエクスポート」するものとし、タスク 17.4 は Markdown の返却を要求する。実装は `[`、`!`、`<`、U+202E 等を保存したまま `- Completed ...` として出力する。  
**Confidence**: medium  
**Proof**: `recordCompletion({ featureId: "login", summary: "done ![pixel](https://attacker.invalid/p.png) <img src=https://attacker.invalid/q> \u202Eabc" })` の後の `render()` には、画像リンク、HTML タグ、双方向制御文字がそのまま残る。このログを一般的な Markdown プレビューで開くと外部画像取得や表示偽装の入力になる。  
**Fix**: ログ用の自由文を Markdown のプレーンテキストとしてエスケープし、HTML 開始文字・リンク構文・双方向/ゼロ幅制御文字を除去または可視化する。画像リンク・HTML・U+202E を含む回帰テストを追加する。

### [LOW] 途中で Judge が失敗すると、すでに得た採点結果と unknown 件数を失う (prior: 未確認)
**Location**: `packages/ai-core/src/evals/graders.ts:40-75`  
**Issue**: 軸ごとの Judge 呼び出しの途中で例外が起きると、成功済み軸と `unknown` 件数を捨てて空の結果を返すため、評価レポートが試行の実態を示さない。  
**Evidence**: `catch` は `return { pass: false, reason: ..., unknown: 0, axes: [] }` を返す。Req 3.5 は各ルーブリック項目のスコアと根拠を構造化出力として残すことを求め、タスク 18.1 も unknown 件数を返すことを要求する。  
**Confidence**: high  
**Proof**: 3 軸の Judge を `unknown` → `pass` → `throw new Error()` の順に設定すると、実際には 2 軸分の判定が済んでいるにもかかわらず、`runGrader()` の結果は `axes: []`、`unknown: 0` になる。  
**Fix**: 例外発生時も、それまでに収集した `axes` とそこから算出した `unknown` を保持したまま `pass: false` を返す。部分結果を固定するテストを追加する。

### [LOW] 開いたまま別の承認要求へ切り替わると、次の要求に対してコールバックが一度も呼ばれない (prior: 未確認)
**Location**: `apps/web/components/safety/ApprovalDialog.tsx:30-41`  
**Issue**: 判断済みフラグは `open` の変化でしかリセットされないため、ダイアログを閉じずに次の承認要求を表示すると、その要求の承認・拒否・Esc がすべて無視される。  
**Evidence**: `useEffect(..., [open])` は `toolName`、`input`、要求 ID を見ず、`decide()` は `decided.current` が true なら即 return する。C19 は「one request yields one callback」、タスク 20.6 は各承認・拒否操作でコールバックを呼ぶことを要求する。  
**Confidence**: high  
**Proof**: 要求 A を `open={true}` で表示して承認した後、`open` を true のまま要求 B の `toolName`・`input`・コールバックへ `rerender` する。その後に「承認する」「拒否する」または Esc を実行しても、B 側のコールバックは 0 回のままである。  
**Fix**: 安定した `approvalId`／`requestKey` を部品へ渡してその変更時に判断状態をリセットするか、呼び出し側で `key={approvalId}` により要求ごとに必ず再マウントする契約を実装・テストする。単に `input` の参照変更でリセットすると同一要求の再レンダーで二重送信できるため避ける。

### [LOW] `take` と `restore` の間に同じ ID を再登録されると、取り出した run が破棄も失効もされない (prior: 未確認)
**Location**: `apps/web/lib/server/sessions.ts:105-113`  
**Issue**: `restore()` が ID 衝突時に `false` を返すだけで、取り出した session の所有権・破棄・失効を決められず、その run がレジストリ外に漏れる。  
**Evidence**: `if (live(id)) return false;` は `taken.value` に対して `remove()` や `onDispose` を呼ばない。C19 は承認待ち run の保持と失効を所有し、タスク 20.1 は session の失効時に `onDispose` を一度呼ぶことを要求する。  
**Confidence**: medium  
**Proof**: `create("s", old)` → `taken = take("s")` → `create("s", fresh)` → `restore("s", taken)` とすると、`restore` は false、`fresh` だけが登録され、`old` の `onDispose` は呼ばれない。呼び出し側が boolean を無視すると、old run の台帳失効や監査終了が行われない。  
**Fix**: `take` 済み ID を別管理して新規 `create` を拒否するか、`restore` の戻り値を `"restored" | "expired" | "occupied"` に分け、`occupied` 時の taken session を呼び出し側が明示的に破棄・失効できる API にする。衝突ケースを回帰テストで固定する。

## Verdict
REQUEST_CHANGES

## Adjudication（2026-12-16、コーディネーター）

| 指摘 | 判定 | 根拠 |
|---|---|---|
| `maxTokens` の不正値 | 成立、引き継ぎ | 入力の検査がないことをコードで確認した。2.1 が設定値を検証する |
| 見えないシナリオと中身のない値 | 成立、引き継ぎ | フェンスの判定がバッククォートだけであることをコードで確認した。24.5 で直す |
| LOW 4 件 | フォローアップ | `ApprovalDialog` は 20.7、`restore` は 20.4 に引き継ぐ。ほかは個別には再現していない |
