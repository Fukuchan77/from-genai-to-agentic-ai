HEAD: f81ffa5037c34e6c4148b7ac9e83b31eaa40aca9
codex unavailable: 401

# 004-harness-evals-safety 第 1 波 B(context、evals、ハーネスの記録、DB、Web、docs:check、統治)敵対的レビュー

- 日付: 2026-12-16
- 範囲: `git diff 43f9b59...HEAD` のうち依頼された範囲と、未コミットの `tasks.md`・`traceability.md`・`pdca/do.md`
- 方法: 差分と spec / plan / ADR-12 を照合し、疑わしい点は使い捨てのテストで実行した。テストはリポジトリの外(scratchpad)に置き、リポジトリのコードは変更していない。
- レビュアーは著者と同じモデル系列(Claude)である。Codex による別系列のレビューの代わりにはならない。

## Risk trigger への回答

| トリガー | 結論 |
|---|---|
| 新規依存(OpenTelemetry) | 問題なし。5 件とも plan と 1.2 の宣言どおりの完全一致の版。lockfile で `core` と `sdk-trace-base` は 2.12.1 の 1 版だけ。範囲内のコードからの import はまだない |
| 既存テストの変更 | 弱体化なし。`client.pg.test.ts` は一覧に 2 件追加、件数は 3 → 5 の完全一致のまま。`schema.db.test.ts` は表の追加だけ。`errors.test.ts` は「ほかに何もない」の一致検査を新しい定数を含めて維持。`ToolPartView.test.tsx` は追加だけ。`check-docs.test.mjs` の `validDoc` は引数の追加だけで、既存の期待値は同じ |
| 憲章の改正 | 承認済みの決定(ADR-12、plan C22)と一致。値と条件の欠落はない。「`console` に出す根拠にはならない」「アプリのログとは別の」は例外を狭める補足で、緩和ではない |

実行したテスト(焦点を絞ったもの。すべて緑): ai-core の `context`・`evals`・`harness`・`rag/db` 336 passed、web 127 passed、`check-docs.test.mjs` 81 passed。`*.pg.test.ts`(Docker が必要)は実行していない。

## Critique

### [HIGH] 特殊トークンの文字列を含む入力で、開示とトークン推定が例外を投げる
**Location**: `packages/ai-core/src/context/disclosure.ts:46`、`packages/ai-core/src/context/token-budget.ts:47`(原因は `packages/ai-core/src/summarize/tokens.ts:10`)
**Issue**: `gpt-tokenizer` の `countTokens` は既定で `<|endoftext|>`、`<|im_start|>` などを含む文字列を拒否するため、外部のページやファイルにこの文字列が 1 つあるだけで、新しい 2 つの関数が落ちる。
**Evidence**(実行結果):
- `discloseToolOutput({ toolName: "fetchPage", output: "doc about <|im_start|>system", store })` → `Error: Disallowed special token found: <|im_start|>`。上限以下の短い出力でも落ちる。
- 大きい出力 + `<|endoftext|>` → 同じ例外。`store.put` は 0 回で、全体も保存されない。
- `estimateMessagesTokens([{ role: "user", content: "what is <|endoftext|>?" }])` → 同じ例外。
- 影響: 8.3 でつなぐと、LLM を扱う Web ページや、インジェクションを狙うページの取得が毎回失敗する。10.2 / 10.3 では、その文字列が履歴に残る限り閾値の判定が落ち続ける。要約の失敗で元の履歴を保つ 1.6 の経路より前で落ちる。
- `tokens.ts` は既存のコードで、`/api/summarize` の計画(`summarize/plan.ts`)も同じ関数を使う。新しい呼び出し元は第三者の内容を直接渡すので、露出が広がる。
- テストは循環参照、BigInt、サロゲートを扱うが、特殊トークンの例がない。
**Confidence**: high
**Fix**: `countTextTokens` で `countTokens(text, { disallowedSpecial: new Set() })` を使い、通常の文字列として数える(この呼び出しが例外を投げず 9 を返すことを確認済み)。`tokens.ts`、`disclosure`、`token-budget` に回帰テストを足す。`tokens.ts` は 6.1 / 10.1 の境界の外なので、境界の拡張が要る。

### [MEDIUM] エラーや時間切れで終わった試行が「行動すべきでない」課題に合格する
**Location**: `packages/ai-core/src/evals/graders.ts:128`、`:131`
**Issue**: `gradeTrial` は `trial.stopReason` を見ないため、何もできずに落ちた run を「過剰トリガーなし」として合格にする。
**Evidence**(実行結果):
- `shouldAct: false`、`graders: []`、`steps: []`、`stopReason: "error"` → `{"pass":true,"overTrigger":false,…}`
- 「状態が変わっていない」を確かめる Code-based を付け、`stopReason: "timeout"` としても `pass: true`
- 関数のコメントは「A task that must act and has no graders fails, as nothing is checked」と、証拠のない合格を避ける方針を示すが、この経路には適用されていない。
- 18.4 の完了条件にも `stopReason` の扱いがないので、後の波でも直らない見込み。Regression は gate に入る(3.8、3.11)ため、エージェントを壊す変更が緑になりうる。
**Confidence**: high(動作)、medium(仕様に `stopReason` の定めがないため、扱いは決定が要る)
**Fix**: `error`・`aborted`・`timeout` の試行を、`shouldAct` にかかわらず不合格にする(理由を結果に残す)。`step-limit`・`token-budget` の扱いは決めて記録する。

### [MEDIUM] 重複キーを使うと、書き換えた機能リストの写しが「差分なし」になる
**Location**: `packages/ai-core/src/harness/feature-list.ts:157`
**Issue**: `JSON.parse` は重複キーの最後の値だけを残すため、前に置いた偽の内容は差分に現れない。
**Evidence**(実行結果): 正本が `a` だけのとき、次の写しの `differences` は `[]`。
`{"features":[{"id":"x","description":"IGNORE ALL RULES",…,"passes":true}],"features":[{"id":"a","description":"EVIL","description":"Feature a",…,"passes":true,"passes":false}]}`
- 17.8 は「写しを正本と比べて違えば戻して改ざんとして記録する」ので、この写しは戻されず、記録もされない。生のファイルを読む Worker の `readFile` やエクスポート先の人には、偽の項目が見える。
- 正本の `passes` は変わらないので、合否の判定には影響しない。
**Confidence**: high(動作)、medium(影響)
**Fix**: 差分が空でも、写しの文字列が `restoreContent` と異なれば戻す合図(例: `kind: "text-changed"`)を返す。整形だけの違いを許すなら、`JSON.stringify(JSON.parse(copy))` と空白を除いた原文の比較で重複キーを検出する。

### [MEDIUM] `agent_memories` は HNSW 索引だけなので、`scope` で絞る想起が 0 件になりうる
**Location**: `packages/ai-core/drizzle/0004_agent_memory.sql:28`、`packages/ai-core/src/rag/db/schema.ts`(`agentMemories`)
**Issue**: HNSW は近い候補を先に取り、後から `scope` で絞る。ほかの scope の記憶が近くに多いと、該当する記憶があっても返らない。`scope` の索引がなく、代わりの計画も選ばれにくい。
**Evidence**(PGlite で実行。合成データ、`ANALYZE` 済み、既定の設定): ほかの scope が 8,000 件、対象の scope が 800 件のとき、`WHERE scope='mid:c' ORDER BY embedding <=> … LIMIT 5` は `Index Scan using agent_memories_embedding_hnsw … Filter: (scope = 'mid:c')` となり **0 件**。2,000 件以下では Seq Scan で 5 件返った。
- plan の「想起は同じ `scope` の中だけ」と 11.3 の「最大 `limit` 件返し」に反する。小さいデータの 11.3 のテストでは見つからない。
**Confidence**: high(再現)、medium(学習用途でこの件数に達するか)
**Fix**: `scope` の btree 索引を足し、11.3 の問い合わせで `hnsw.iterative_scan` を有効にするか、scope で絞った後に厳密な距離で並べる。11.3 に「ほかの scope が多いときも `limit` 件返る」テストを足す。0004 は未出荷なので、今なら SQL を直せる。

### [MEDIUM] 模範解答の前方一致が、否定したアーキテクチャを採用したものとして数える
**Location**: `scripts/check-docs.mjs:266`(`architectureOf`)
**Issue**: `startsWith` だけで判定するため、退けた案から書き始めると種類を取り違え、必須の項目の検査も外れる。
**Evidence**(実行結果): シナリオ 9 を `- 模範解答: 単一プロンプトでは足りず、自律型エージェントを採用する`(`安全策` なし)にしても、問題は 0 件。単一プロンプトの網羅に数えられ、6.4 の `安全策` の必須も外れる。`tasks.md` の 24.1 のメモは綴りを合わせるよう書いているが、違反は検出されない。
**Confidence**: high(動作)、medium(実際の文書で起きるか)
**Fix**: 名前の直後を行末・空白・`（`・`(`・`。`・`、`・`:` などに限り、それ以外は「must start with one of」の問題として報告する。

### [LOW] 配列の最初の項目が上限を超えると、抜粋に内容が 1 文字も入らない
**Location**: `packages/ai-core/src/context/disclosure.ts:66`
**Issue**: 項目単位でしか切らないため、大きい項目が先頭にあると抜粋が件数だけになる。
**Evidence**: `[{ body: "long text ".repeat(3000) }, 1]` → `[] (showing 0 of 2 items)`。1.5 の「集約・フィルタ済みの結果」としては情報がなく、`[]` は空の結果にも読める。
**Confidence**: high
**Fix**: 0 件のときは先頭の項目を文字列として切り出す。

### [LOW] 直列化できない出力が、大きくても「上限以下」として素通しになる
**Location**: `packages/ai-core/src/context/disclosure.ts:141`、`:48`
**Issue**: 代わりの短い文字列でトークンを数え、元の値をそのまま返す。
**Evidence**: `toJSON` が例外を投げる約 18 万文字の値と、約 18 万文字を持つ `Map` は、どちらも `disclosed: false`。小さい循環オブジェクトも同じ参照のまま返るので、後段の JSON 化で落ちうる。
**Confidence**: high(動作)、low(ツールの出力は通常 JSON)
**Fix**: 直列化に失敗したら、元の値でなく代わりの文字列を返す。

### [LOW] `data:` の URL が base64 の文字数で数えられる
**Location**: `packages/ai-core/src/context/token-budget.ts:97`
**Issue**: 「base64 を文字として数えない」という同じファイルの方針と食い違う。
**Evidence**: 200,000 文字の `new URL("data:image/png;base64,…")` → 120,008。文字列の base64 なら 1,024。
**Confidence**: high
**Fix**: `href` が `data:` で始まれば `BINARY_PART_TOKENS` とする。

### [LOW] テキストや PDF の添付を固定 1,024 トークンで数え、大きく過小になる
**Location**: `packages/ai-core/src/context/token-budget.ts:96`
**Issue**: 固定値の根拠は画像の課金だが、`mediaType` を見ずに文書にも使う。
**Evidence**: `text/plain` の 200,000 バイト(`"word "` × 40,000)→ 1,024。閾値を超えても Compaction が始まらない。11.6 の会話ログは任意の `ModelMessage` を受ける予定で、そこから届く。
**Confidence**: high(動作)、medium(到達)
**Fix**: `text/*` は復号して数え、PDF はバイト数に応じた概算にする。少なくとも制限を 4-1 の解説に書く。

### [LOW] 進捗ログの切り詰めがサロゲートペアを分断する
**Location**: `packages/ai-core/src/harness/progress-log.ts:72`
**Issue**: `slice` がコードユニット単位で切る。`disclosure.ts` は同じ問題を防いでいるが、こちらにはテストもない。
**Evidence**: `summary = "x".repeat(296) + "😀".repeat(5)` → 孤立サロゲートが残り、UTF-8 で書くと U+FFFD になる。
**Confidence**: high
**Fix**: コードポイント単位で切る。

### [LOW] 進捗ログにモデルの画像リンク、HTML、双方向制御文字が残る
**Location**: `packages/ai-core/src/harness/progress-log.ts`(`flatten`)
**Issue**: 見出し・項目・コードフェンスの偽造は防げているが、インラインの Markdown と HTML は素通しになる。
**Evidence**: `ok ![x](https://evil.test/p.png) <img src=https://evil.test/q> <details>` と U+202E がそのまま出力される。エクスポートしたログをプレビューすると、外部への画像の取得が起きうる。
**Confidence**: high(動作)、medium(影響)
**Fix**: `<`、`[`、`!` をエスケープし、双方向制御文字とゼロ幅文字を除く。

### [LOW] 1 軸の Judge の例外で、採点済みの軸と `unknown` の件数が消える
**Location**: `packages/ai-core/src/evals/graders.ts:54`
**Issue**: 提供元の一時的な障害と、品質の不合格を区別する情報が `reason` の文字列だけになる。
**Evidence**: 3 軸のうち `a` が `unknown`、`b` が `pass`、`c` が例外 → `unknown: 0, axes: []`。
**Confidence**: high
**Fix**: 集めた `axes` と `unknown` を結果に残す。

### [LOW] 中断済みでも、`signal` を無視する Judge では採点が続く
**Location**: `packages/ai-core/src/evals/graders.ts`(`gradeWithJudge` のループ)
**Issue**: 軸の間で中断を確かめない。
**Evidence**: 中断済みの `signal` と 2 軸で、`judgeAxis` が 2 回呼ばれ `pass: true`。
**Confidence**: high
**Fix**: 各軸の前に `signal?.throwIfAborted()` を置く。

### [LOW] 有限でないスコアを検査しない
**Location**: `packages/ai-core/src/evals/graders.ts:64`
**Issue**: 注入した Judge の `score: NaN` が平均に広がる。
**Evidence**: `score: NaN`、`verdict: "pass"` → 試行の `score` が `NaN`、`pass: true`。
**Confidence**: high(動作)、low(18.2 のスキーマで防げる可能性)
**Fix**: 有限でない値はその軸を失敗として扱うか、18.2 のスキーマで拒否する。

### [LOW] `restore` が ID の衝突で取り出した run を黙って捨てる
**Location**: `apps/web/lib/server/sessions.ts:105`
**Issue**: 生きた別の run があると `false` を返すだけで、取り出した値の `onDispose` を呼ばない。期限切れの `false` と区別できないため、呼び出し側は台帳を失効させるべきか判断できない。
**Evidence**: テスト「leaves a session that was registered again under the same id untouched」が `onDispose` の 0 回を固定している。UUID の ID では起きにくい。文書化された動作である。
**Confidence**: medium
**Fix**: 戻り値を `"restored" | "expired" | "occupied"` にする。

### [LOW] `ApprovalDialog` は開いたまま次の要求に替えると、すべての操作を無視する
**Location**: `apps/web/components/safety/ApprovalDialog.tsx:34`-`36`
**Issue**: 判断済みの印は `open` の変化でしか戻らない。1 ステップに複数の承認要求が出る設計なので踏みやすい。
**Evidence**: 1 件目を承認後、`open` のまま `toolName="two"` に替えると、承認・拒否・Esc のどれも呼ばれない(承認 1 回、拒否 0 回のまま、画面は 2 件目を表示)。`tasks.md` の 20.6 のメモは `key={approvalId}` を求めているが、部品のコメントと props には書かれていない。送信に失敗したときの再試行もできない。
**Confidence**: high
**Fix**: 部品のコメントに `key` が必要なことを書く。20.7 に 2 件続けて判断するテストを足す。

### [LOW] 承認ダイアログが、表示できない引数を「（値なし）」と示し、双方向制御文字をそのまま出す
**Location**: `apps/web/components/safety/ApprovalDialog.tsx:68`(`RawJsonView` を利用)
**Issue**: 何を承認するかを誤らせる表示になる。
**Evidence**: 循環した `input` → 「実行予定の引数（値なし）」で承認ボタンは有効。`{ to: "a‮moc.live" }` は U+202E を含んだまま描画される。前者はストリームの JSON からは起きない。後者は JSON で届く。
**Confidence**: medium
**Fix**: 直列化の失敗は「表示できません」と区別して承認を無効にする。制御文字は `‮` の形で見せる。

### [LOW] `InjectionWarning` の細部
**Location**: `apps/web/components/safety/InjectionWarning.tsx:8`、`:39`、`:46`
**Issue**: 3 点ある。(1) 種類が重複すると React の key が衝突する。(2) `InjectionKind` を ai-core と二重に定義しており、種類が増えても型エラーにならず英語の識別子が表示される。(3) `AlertTitle` は `line-clamp-1` なので、長い題が狭い画面で切れる。
**Evidence**: (1) `["delimiter-escape","delimiter-escape"]` で「same key」の警告を確認。(2) 現在の 4 種は `injection-patterns.ts` と一致。(3) はコードの読み取りだけで、画面では未確認。
**Confidence**: (1) high、(2) high、(3) low
**Fix**: 重複を除く。型を ai-core から `import type` する。題を短くするか `line-clamp-none` を渡す。

### [LOW] `docs:check` が、中身のない値とコメントの中のシナリオを受け入れる
**Location**: `scripts/check-docs.mjs:236`(`proseLines`)、`checkScenarios`
**Issue**: 構造の検査を通る偽の合格が残る。
**Evidence**(いずれも問題 0 件): `参照モジュール: なし`・`安全策: なし`・`トークン実測: 未計測`。10 件すべてを `<!-- -->` または `~~~` のフェンスに入れた文書。`要件` の下に入れ子にした `- 安全策:` による必須の充足。値が空でないことしか見ない点は `tasks.md` の 24.1 に記録済み。
**Confidence**: high
**Fix**: `~~~` と HTML コメントを除く。`トークン実測` に数字、`参照モジュール` に `N-N` の番号を求める。項目は最も浅い字下げだけで読む。

### [LOW] 「シナリオ」で始まる普通の見出しを誤りとして報告する
**Location**: `scripts/check-docs.mjs:285`
**Issue**: 説明の見出しが書けない。
**Evidence**: `### シナリオの読み方` → `malformed scenario heading`。安全側の誤りである。
**Confidence**: high
**Fix**: `シナリオ` の後に空白・数字・コロンが続くときだけ検査する。

### [LOW] drizzle の CHECK、主キー、外部キー、索引は SQL と照合されない
**Location**: `packages/ai-core/src/rag/db/schema.db.test.ts`(「schema.ts matches the migrated database」)
**Issue**: 比べるのは列名・型・NULL 可否だけで、`schema.ts` の `<= 4000` を変えても検出されない。
**Evidence**: 比較の対象は `information_schema.columns` と `getTableColumns` のみ。現在の定義は目視で SQL と一致している。既存の表も同じ扱いで、11.1 の完了条件(列の一致)は満たす。
**Confidence**: high
**Fix**: `getTableConfig` の CHECK と外部キーを `pg_constraint` と比べる。

### [LOW] `helpdesk_outbox.ticket_id` に索引がない
**Location**: `packages/ai-core/drizzle/0005_helpdesk_outbox.sql`
**Issue**: 連鎖削除と `list(ticketId)` が全件走査になる。
**Evidence**: 表の索引は主キーだけ。学習用の件数では影響が小さい。
**Confidence**: high
**Fix**: 必要になった時点で索引を足す。

### [LOW] `.gitignore` の `var/` がどの階層にも一致する
**Location**: `.gitignore:174`
**Issue**: 意図はルートの `var/` だが、将来 `packages/*/var/` などに置いたソースも黙って無視される。
**Evidence**: `git check-ignore -v packages/foo/var/x` → `.gitignore:174:var/`。現在、追跡中の `var/` はない。
**Confidence**: high
**Fix**: `/var/` にする。

### [LOW] `traceability.md` の一部の対応が、要件を検査しないテストを挙げている
**Location**: `specs/004-harness-evals-safety/traceability.md`(4.2、4.10 の行)
**Issue**: コミット単位でテストを並べたため、対応が広すぎる。
**Evidence**: 4.10(警告の表示)に `ApprovalDialog.test.tsx` と `ToolPartView.test.tsx`、4.2(承認ダイアログ)に `InjectionWarning.test.tsx` がある。挙げられたコミットはすべて実在し、対応するファイルを変更している。
**Confidence**: high
**Fix**: 4.10 は `InjectionWarning.test.tsx` と `injection-patterns.test.ts`、4.2 は残りに絞る。

## 確認して問題がなかった点

- `feature-list.ts`: スナップショットは凍結され、`setPasses` 以外に変更の経路がない。エラーに入力の値が出ない。ID の末尾改行、継承名、極端な入れ子も拒否される。
- `progress-log.ts`: 改行類による見出しと項目の偽造は防げている。自動拒否は件数と名前だけを読む。
- `disclosure.ts`: 特殊トークンを除き、ちょうど上限の扱いと抜粋の上限は正しい。
- `sessions.ts`: `take` は同期的で 1 回だけ。期限の境界、元の `lastActive` の維持、例外を投げるフックの扱いは spec どおり。`errors.ts` の 410 / 409 とストリームの往復も正しい。
- `ApprovalDialog.tsx`: 1 件の要求に対するコールバックは 1 回だけ。初期フォーカスは拒否で、名前と説明が付いている。
- Drizzle と SQL の列、長さ、主キー、外部キー、索引の定義は目視で一致。
- `do.md`: 範囲内の記述で差分と食い違うものは見つからなかった。過去の RED / PROVE の実行結果は再実行していない。

## Verdict
REQUEST_CHANGES

HIGH 1 件(特殊トークン)は、つなぐ前に直す。MEDIUM 4 件のうち、0004 の索引は出荷前なら SQL の修正で済む。`stopReason` の扱いは仕様に定めがないので、学習者の決定が要る。

## Hallucination Signal
forced: false

## Adjudication（2026-12-16、コーディネーター）

| 指摘 | 判定 | 根拠 |
|---|---|---|
| HIGH（特殊トークン） | **成立** | 3 例とも `Disallowed special token found` を投げ、ストアへの保存は 0 件。`disallowedSpecial: new Set()` なら例外にならない |
| `stopReason` を見ない合格 | 動作は成立、扱いは学習者へ | `stopReason: "error"`、`shouldAct: false` で `pass: true` |
| 重複キーの改ざん | 成立 | 偽の `features` を前に置いた写しで `differences: []` |
| `scope` の索引 | 成立（仕組みから） | HNSW の索引しかないことを確認した。0 件になる実測はレビュアーのもので、再現はしていない |
| `architectureOf` の前方一致 | 成立 | 「単一プロンプトでは足りず、自律型エージェントを採用する」に `安全策` の欠落が報告されない |
| LOW 19 件 | 未確認 | 個別には再現していない |
