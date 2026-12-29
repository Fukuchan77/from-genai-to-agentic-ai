HEAD: 031b75144b2a16de55ef9eded2586220065c1f3e
codex unavailable: 401

# 004-harness-evals-safety — 第 1 波の修正だけの敵対的再レビュー

- 日付: 2026-12-16
- 対象: worktree `004-harness-evals-safety-integration` の `git diff f81ffa5...HEAD`（7 コミット、17 ファイル）
- 先行レビュー: `004-harness-evals-safety-ship-w1-a-2026-12-16.md`、`004-harness-evals-safety-ship-w1-b-2026-12-16.md`
- 実施者: 著者と同じモデル系列（Claude）。Codex による別系列のレビューの代わりにはならない。

## Risk trigger への回答

- **既存テストの変更（200 万文字の時間の上限を 3 秒から 8 秒へ）**: 弱体化ではない。同じ入力は、修正前 31 ms、修正後 39 ms で終わる。200 万文字で 2 乗になれば 8 秒を大きく超えるので、検出力は残る。ほかの既存テストは追加だけで、期待値の変更はない。
- **修正した HIGH**: 解消した。新しい例外も、通常の文字列の数え違いもない。

## 確かめ方

- 修正前（`f81ffa5`）と修正後の `sanitize.ts` を並べて同じ入力を通し、結果を micromark（`allowDangerousProtocol: true`、GFM 脚注あり）、marked、jsdom で判定した。
- 無作為に組んだ入力で修正前後を比べた。Markdown は 25 万件で、新たに残った 17 件のうち表示した 6 件はすべて下の指摘 1 と同じ形だった。HTML は 12 万件で、新たに残った入力は 0 件。
- 新しいテストを、修正前のコードの複製（リポジトリの外）で実行した。
- 修正後の焦点を絞ったテスト: 10 ファイル、533 件が成功。

## 元の指摘の判定

| 指摘 | 判定 | 根拠 |
|---|---|---|
| HIGH（特殊トークン） | 解消 | `discloseToolOutput` は小さい出力を通し、大きい出力で `put` を 1 回呼ぶ。`estimateMessagesTokens` は 11 を返す。通常の文字列 6 種の数は既定の呼び出しと同じ |
| A1（引用符の中の `>`） | 一部だけ解消 | 元の入力は除去される。`=` で始まる属性名を使うと同じ抜け道が残る（指摘 2） |
| A2（`<Svg><A><animate>`） | 解消 | `<Svg>` と `<animate>` が消える。残る `<A>` に属性はない |
| A3（参照定義の 3 形） | 解消 | 3 形とも、どちらのレンダラーでも実行可能なリンクにならない |
| A4（CR だけの改行） | 解消 | 2 形とも同じ |
| A5（長いオートリンク） | 元の入力は解消、退行あり | 2,100 文字の形は除去される。空白類の扱いで新しい抜け道ができた（指摘 1） |
| A6（2 乗時間） | 解消 | 7.5 万 / 15 万文字で、修正前 333 / 1,326 ms、修正後 10 / 11 ms。30 万文字で 19 ms |
| A7（構造化出力の URL） | 一部だけ解消 | 元の入力は空になる。タグを前に置くと残る（指摘 4）。日本語の題名を消す退行がある（指摘 3） |
| A8（失効した run への発行） | 解消 | `issue` が `invalid-request` を投げる。別の run は影響を受けない |
| B `stopReason` | 解消 | `error`、`aborted`、`timeout` は不合格で、`runFailure` に理由が残る。`completed` と `step-limit` は従来どおり |
| B 重複キー | 解消 | 元の写しは `unparsable`。空の `features` を隠す形と `__proto__` も検出する。引用符、コロン、改行を含む正しい写し 6 種に誤判定はない |
| B `scope` 索引 | 解消 | SQL と `schema.ts` の両方にあり、テストが btree を確かめる。問い合わせ側は 11.3 で扱う（承認済み） |
| B `architectureOf` | 一部だけ解消 | 元の入力は報告される。名前を鉤括弧か太字で囲むと、元と同じ取り違えが起きる（指摘 6） |

## Critique

### [MEDIUM] 1. 空白類を含む実行可能なオートリンクが残る（退行）
**Location**: packages/ai-core/src/safety/sanitize.ts の `AUTOLINK_END`（`removeExecutableAutolinks`）
**Issue**: 終わりの判定が `\s` になり、CommonMark がオートリンクの中に許す U+00A0、U+3000、U+FEFF、U+2028 で探索を打ち切る。
**Evidence**: `const AUTOLINK_END = /[<>\s]/;`。再現: `sanitizeText("<javascript:alert(1)// x>")` は、修正前が `{ value: "", removed: ["javascript-link"] }`、修正後は無変更で `removed: []`。micromark は `href="javascript:` を出す。`<data:text/html, x>` も同じ。marked はリンクにしない。
**Confidence**: high
**Fix**: 打ち切る文字を `<`、`>`、ASCII の制御文字、空白に限る（`/[<>\x00-\x20\x7f]/`）。4 文字をテストに加える。
**区分**: この差分による退行。`apps/web` に Markdown の出力先がないので、今すぐ XSS には至らない。

### [MEDIUM] 2. `=` で始まる属性名を使うと、引用符の中の `>` の後のハンドラが残る（A1 の残り）
**Location**: packages/ai-core/src/safety/sanitize.ts の `attributeEnds`
**Issue**: 属性名の前にある `=` を、HTML の規則（属性名の 1 文字目）でなく値の始まりと読むため、引用符の開閉がブラウザと逆になる。
**Evidence**: `else if (char === "=") { between = beforeValue; … }`。再現: `sanitizeText('<x-w =" a=">" onclick=window.hit=1>hi')` は無変更で `removed: []`。jsdom で `click()` するとハンドラが実行された。`<x-w a/=" b=">" onclick=…>` も実行された。`<x-w a=b =" c=">" …>`、64 文字を超えるタグ名、`<x<=" a=">" …>` でも、DOM に `onclick` が残る。
**Confidence**: high
**Fix**: 「属性名の前」と「属性名の中か後」を別の状態にし、前者の `=` は名前の文字として扱う。タグ名が 64 文字で切れた場合と `<` で切れた場合は、タグ名の本当の終わりから始める。
**区分**: 修正前からある。修正が不完全。

### [MEDIUM] 3. 構造化出力で、空白のない日本語の題名が空文字になる（退行）
**Location**: packages/ai-core/src/safety/sanitize.ts の `executableUrlKind`
**Issue**: 「空白があれば文章」という判定は、単語を空白で区切らない日本語では働かない。`schemeKindAt` が NFKC で全角コロンを `:` に畳むため、URL になりえない文字列も消える。
**Evidence**: `sanitizeStructured` に渡した結果（修正前はすべて無変更）:
- `"JavaScript：動的なWebページを作る言語"` → `""`、`["javascript-link"]`
- `"JavaScript:完全ガイド"` → `""`
- `"Data：売上,利益"` → `""`、`["data-link"]`
- `"data:3件,4件"` → `""`

テストの日本語の例は `"data:3件"` だけで、コンマがないため偶然に通る。承認済みの決定は「実行可能な URL だけの文字列」を空にすることで、全角コロンの題名はこれに当たらない。
**Confidence**: high
**Fix**: 値の全体を見る判定では、コロンを ASCII の `:` に限る。半角コロンの日本語の題名をどう扱うかは、安全側に倒すなら説明に書く。上の例をテストに加える。
**区分**: この差分による退行。

### [MEDIUM] 4. タグを前に置くと、構造化出力に実行可能な URL が残る（A7 の残り）
**Location**: packages/ai-core/src/safety/sanitize.ts の `sanitizeValue`
**Issue**: URL の判定をサニタイズの前に 1 回だけ行うので、タグの除去で現れた URL を見ない。
**Evidence**: `sanitizeStructured(z.object({ t: z.string() }), { t: "<b>javascript:alert(1)" })` → `{ t: "javascript:alert(1)" }`、`removed: ["html-tag"]`。`"</a>data:text/html,x"` も `"data:text/html,x"` になる。返った値をもう一度通すと空になるので、結果が不動点でもない。
**Confidence**: high
**Fix**: `sanitizeText` の結果にも `executableUrlKind` を適用する。2 例をテストに加える。
**区分**: 修正前からある。修正が不完全。

### [MEDIUM] 5. 引用符の中に `>` があるコードの後が、末尾まで消える（退行）
**Location**: packages/ai-core/src/safety/sanitize.ts の `removeHtmlTags`（`tagEnds[nameEnd]`、`limit`）
**Issue**: `i<n` をタグの候補と読み、引用符の中の `>` を飛ばすようになった。後ろに `>` がないと範囲が本文の末尾まで広がり、離れた場所の `onclick=` などで全体を消す。
**Evidence**: 次の入力は、修正前は無変更、修正後は `"ループの例:\n\nfor (let i=0;i"` だけが残る。

```
ループの例:

for (let i=0;i<n;i++) { out += ">"; }

ボタンには onclick="save()" を付けます。

結論: この方法で動きます。
```

`` <https://example.com/?q="x> は検索。\nonline=1 の説明。結論。 `` も、修正前は無変更、修正後は空文字になる。修正前も、`>` がまったくない本文では同じ切り捨てが起きていた。
**Confidence**: high（動作）、medium（頻度）
**Fix**: タグが閉じない場合（`close === -1`）は、`VALID_TAG_NAME` に合う名前だけを末尾まで除く。`n;i++)` はこれで外れる。オートリンクの形は、引用符を読む前に最初の `>` で判定する。
**区分**: この差分による退行。

### [MEDIUM] 6. 鉤括弧か太字で囲んだ名前では、退けたアーキテクチャを採用と数える（B の残り）
**Location**: scripts/check-docs.mjs の `architectureOf`
**Issue**: 名前の直後に `」`、`』`、`*`、`` ` `` を許すので、囲みの後に続く否定を見ない。
**Evidence**: シナリオ 9 の模範解答を次の形にしても、そのシナリオの問題は 0 件で、`安全策` の必須も外れる。
- `「単一プロンプト」では足りず、自律型エージェントを採用する`
- `**単一プロンプト**では足りず、自律型エージェントを採用する`

関数は先頭の `「` と `*` を自分で取り除くので、想定した書き方である。
**Confidence**: high（動作）、medium（実際の文書で起きるか）
**Fix**: 閉じる記号を読み飛ばした後に、行末、空白、句読点、括弧、コロンのどれかを求める。2 例をテストに加える。
**区分**: 修正前からある。修正が不完全。

### [LOW] 7. `set`、`use`、`svg`、`math` を加えたため、型やコードの一部が消える
**Location**: packages/ai-core/src/safety/sanitize.ts の `KNOWN_ELEMENTS`、`ALWAYS_REMOVED_ELEMENTS`
**Issue**: 一般的な識別子と同じ名前なので、空白が続く形と、`Svg`、`Math` の裸の形が消える。
**Evidence**: `Promise<Set | null>` → `Promise`。`std::vector<Math>` → `std::vector`。`Array<Svg>` → `Array`。修正前はどれも無変更。`Map | null` など既知の名前では以前から同じ。
**Confidence**: high
**Fix**: 受け入れるなら、関数の説明の「代償」に書き加える。
**区分**: この差分による退行（先行レビューの修正案どおり）。

### [LOW] 8. 引用符か `=` を含むタグ名では、`=` の前に空白があるハンドラが残る
**Location**: packages/ai-core/src/safety/sanitize.ts の `VALID_TAG_NAME`
**Issue**: ブラウザはこの名前もタグとして読むが、空白付きのハンドラの検査から外れる。
**Evidence**: `<x-w= onx =y>b` と `<b" onx =y>` は無変更で、jsdom の DOM に `onx` 属性が残る。説明には、コードを守るための意図した条件と書かれている。
**Confidence**: high
**Fix**: 限界として説明に書くか、名前に引用符か `=` を含む場合だけ検査に加える。
**区分**: 修正前からある。

### [LOW] 9. 題名の時間のテストの上限に余裕が少ない
**Location**: packages/ai-core/src/safety/sanitize.test.ts（"stays linear for link titles that share one far closing character or have none"）
**Issue**: 2 乗のままのコードが 11.8 秒、上限が 8 秒なので、1.5 倍ほど速い機械では 2 乗に戻っても通る。
**Evidence**: 修正前のコードの複製で 11,801 ms で失敗。修正後の同じ形の入力は、30 万文字で 1 種あたり約 20 ms。
**Confidence**: high
**Fix**: 入力を 60 万文字以上にする。2 乗なら 4 倍になる。

### [LOW] 10. 約 1,200 万文字の 1 つの文字列で、正規表現のスタックがあふれる
**Location**: packages/ai-core/src/harness/feature-list.ts の `JSON_STRING`、packages/ai-core/src/safety/sanitize.ts の `LABEL_TEXT`
**Issue**: 繰り返しが文字数分のスタックを使う。
**Evidence**: 説明が 1,200 万文字の機能リストでは、正本から作った `restoreContent` 自身が `unparsable` になる（800 万文字では正常）。`sanitizeText("[" + "a".repeat(12e6))` は `RangeError` を投げる。
**Confidence**: high（動作）、low（到達）
**Fix**: 機能リストの説明に長さの上限を設ける。サニタイザーは入力の長さの上限を呼び出し側の契約に書く。
**区分**: 機能リストはこの差分から、サニタイザーは修正前からある。

### [LOW] 11. 失効した run の ID がプロセスの終わりまで増え続ける
**Location**: packages/ai-core/src/safety/approval-ledger.ts の `expiredRuns`
**Issue**: 承認を 1 件も求めなかった run の ID も残り、消す手段がない。
**Evidence**: `expiredRuns.add(runId)` だけで、削除はない。項目を消さない既存の設計と同じ性質で、1 件は小さい。
**Confidence**: high
**Fix**: 先行レビュー A の 14（run ごとの索引）と一緒に扱う。

### [LOW] 12. 正しい模範解答の一部の区切りを誤りとして報告する
**Location**: scripts/check-docs.mjs の `architectureOf`
**Issue**: 許す区切りに `；`、`;`、`！`、`/`、`＋` がない。
**Evidence**: `ルーティング; 理由`、`ルーティング！`、`ルーティング/並列化`、`ルーティング＋並列化` は「must start with one of」になる。安全側の誤りで、文面から直し方は分かる。
**Confidence**: high
**Fix**: 必要なら区切りを加える。変えないなら、書式を演習の書き方に 1 行書く。

## テストの検査

- 新しいテストを修正前のコードで実行すると、ai-core で 25 件、`check-docs` で 1 件が失敗した。修正した挙動ごとに、少なくとも 1 件が赤になる。空の検査はない。
- 修正前でも緑になる新しいテスト（安全な値を残す例、閉じない引用符の時間など）は、誤検出と新しいコードの退行を防ぐもので、役割に合う。
- 既存のテストで弱くなったものはない。

## 確かめて問題がなかった点

- **時間**: `attributeEnds`、`TitleCloser`、新しい `REFERENCE_DEFINITION`、オートリンクの走査を、27 種の繰り返し入力で 7.5 万、15 万、30 万文字まで測った。修正後は最大 20 ms で、2 乗の伸びはない。
- **`TitleCloser` の記憶**: リンクは前から順に読まれ、題名の開始位置がエスケープの途中に来ることはないので、以前の結果を使い回しても答えは変わらない。
- **タグの範囲**: 新しい終わりは常に最初の `>` 以降なので、修正前に見つかったハンドラを見逃すことはない。
- **重複キーの数え方**: スキーマが未知のキーを拒否し、全キーを必須とするので、隠れた値があれば数は必ず増える。
- **トークン**: `disallowedSpecial` を空にすると検査だけが外れ、許可する特殊トークンは増えない。

## Verdict
REQUEST_CHANGES

MEDIUM 6 件、LOW 6 件。CRITICAL と HIGH はない。退行の 1、3、5 を先に直すのがよい。2、4、6 は、元の指摘の修正が途中で止まっているもの。どれも小さな編集で閉じられる。

## Hallucination Signal
forced: false

## Adjudication（2026-12-16、コーディネーター）

| 指摘 | 判定 | 根拠 |
|---|---|---|
| M1〜M6 | 成立、修正済み | 報告の入力を失敗するテストにしてから直した（`730b9a8`、`95446c1`）。Codex の 2 回目の再審査で解消 |
| LOW 7（`Promise<Set | null>` など） | 一部修正 | `set` と `use` を既知の要素から外した。裸の `<Svg>` と `<Math>` は除去のまま |
| ほかの LOW | フォローアップ | 個別には再現していない |
