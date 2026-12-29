HEAD: f81ffa5037c34e6c4148b7ac9e83b31eaa40aca9
codex unavailable: 401

# 004-harness-evals-safety — 第 1 波の敵対的レビュー A（安全制御の中核）

- 日付: 2026-12-16
- 対象: `git diff 43f9b59...HEAD` のうち `packages/ai-core/src/safety`、`packages/ai-core/src/sandbox/docker`、`packages/ai-core/src/harness/export.ts` とそのテスト（タスク 4.1、5.1、7.1、7.2、16.2、17.9）
- 実施者: 著者と同じモデル系列の、文脈を共有しないレビュー担当（Codex の代替）。同じ系列なので、死角が重なる可能性は残る。
- 先行レビュー: 同じ範囲のコードのレビューはない（plan と tasks のレビューだけ）。再掲に当たる指摘はない。

## Risk trigger への回答

- **安全制御の中核**: 確認した。承認方針の表と台帳の基本（1 回の消費、全件か 0 件か、run の分離、終端状態）は仕様どおり動く。問題はサニタイズに集中している。テストが固定した入力の外に、実行可能な形が残る入力が複数ある。
- **既存テストの拡張**: 弱めた検査はない。`engine.test.ts` の既存の変更は、型注釈を `DockerEngine` から `DockerExecEngine` に変えたことと、行の追加だけ。`tar.test.ts` は追加だけ。
- **PROVE の証拠**: `pdca/do.md` に 6 タスク分がある。欠けはない。

## 確かめ方

- 対象のテスト: 7 ファイル、462 件が成功。絞った実行なので、カバレッジのしきい値では落ちる。この結果は判定に使っていない。
- 実測のスクリプトはリポジトリの外に置き、リポジトリの TypeScript を直接読み込んだ。
- Markdown の判定: サニタイズ後の文字列を micromark 4.0.2（`allowDangerousProtocol: true`）と marked 16.4.0 に通し、`href="javascript:` が出るかを見た。
- HTML の判定: サニタイズ後の文字列を jsdom の `innerHTML` に入れた。

## 重大度の付け方

`apps/web` には現在、Markdown のレンダラーも `dangerouslySetInnerHTML` もない。モデル由来の `href` を出す 2 部品（`SearchResultsList`、`AgentInspector`）は URL の形を検査し、`ReportView` は `classifyLink` を通す。そのため、サニタイズの抜け道から今すぐ XSS には至らず、MEDIUM とした。レンダラーか、検査のない `href` を加えた時点で、1〜5 と 7 は HIGH になる。

## Critique

### [MEDIUM] 1. 引用符の中の `>` の後にあるイベントハンドラが残る
**Location**: packages/ai-core/src/safety/sanitize.ts:261-271（`removeHtmlTags`）
**Issue**: 未知の名前のタグの終わりを最初の `>` で決めるため、引用符付きの属性値に `>` があると、その後のハンドラを見ない。
**Evidence**: `const limit = gt === -1 ? text.length : gt;`。関数の説明は "wherever in the tag it sits" と言う。再現: `sanitizeText('<x-w a=">" onclick=window.hit=1 tabindex=1>hi')` → 本文は不変、`removed: []`。jsdom に入れて `click()` すると、ハンドラが実行された（`window.hit === 1`）。`onfocus=… autofocus` の形も不変で残る。
**Confidence**: high
**Fix**: 未知の名前のタグでは、引用符を読んでタグの終わりを決める。線形時間を保ち、この入力と単引用符の形をテストに加える。

### [MEDIUM] 2. 大文字で始まる裸の `<Svg><A>` と `<animate>` の組が残る
**Location**: packages/ai-core/src/safety/sanitize.ts:250-259（`bareTypeName`）、103-116（`KNOWN_ELEMENTS`）
**Issue**: 型引数に見える裸の既知要素を残す例外と、`animate` / `set` が既知の要素にないことが重なり、SVG の実行可能なリンクが残る。
**Evidence**: 再現: `sanitizeText('<Svg><A><animate attributeName=href values=javascript:alert(1) /><text x=20 y=20>Click me')` → 本文は不変、`removed: []`。jsdom では SVG 名前空間の `<svg><a><animate attributeName="href" values="javascript:alert(1)">` になる。クリックでの実行は、jsdom がアニメーションを扱わないため確かめていない。
**Confidence**: high（残ること）、medium（ブラウザでの実行）
**Fix**: `svg` と `math` を `ALWAYS_REMOVED_ELEMENTS` に入れ、`animate`、`set`、`animatetransform`、`animatemotion`、`use`、`foreignobject` を既知の要素に加える。

### [MEDIUM] 3. 参照定義の検出を 3 つの形がすり抜ける
**Location**: packages/ai-core/src/safety/sanitize.ts:514-515（`REFERENCE_DEFINITION`）
**Issue**: (a) ラベルの中の「バックスラッシュ + 改行」、(b) 先頭の BOM、(c) GFM の脚注定義の中の定義を、どれも定義として見ない。
**Evidence**: 正規表現の `\\.` は改行に当たらず、行頭の文字クラスに U+FEFF も `[^1]:` もない。どれも `removed: []` で、描画すると `href="javascript:alert(1)"` が出る。
- (a) `"[a\\\nb]\n\n[a\\\nb]: javascript:alert(1)"` → micromark、marked の両方
- (b) `"﻿[a]: javascript:alert(1)\n\n[a]"` → micromark
- (c) `"[a][^1] [a]\n\n[^1]: [a]: javascript:alert(1)"` → micromark + gfm-footnote
**Confidence**: high
**Fix**: ラベルで `\\[\s\S]` を許し（空行の条件は保つ）、行頭で U+FEFF と `[^label]:` の接頭辞を読み飛ばす。3 つの形をテストに加える。

### [MEDIUM] 4. CR だけの改行と引用の組で、リンクと定義が残る
**Location**: packages/ai-core/src/safety/sanitize.ts:86-96（`skipBlank`）、515
**Issue**: CommonMark は CR 単独も改行とするが、引用の `>` を読み飛ばすのは `\n` の後だけである。
**Evidence**: `if (char === "\n") lineStart = true;` と `(?:\r?\n[ \t>]*)?`。再現: `"> [x](\r> javascript:alert(1))"` と `"> [a]:\r> javascript:alert(1)\r>\r> [a]"` は、どちらも本文が不変で `removed: []`。micromark と marked の両方で `href="javascript:` が出る。
**Confidence**: high
**Fix**: `\r` でも行頭とみなし、正規表現を `(?:\r\n?|\n)` にする。

### [MEDIUM] 5. 2,048 文字を超える実行可能なオートリンクが残る
**Location**: packages/ai-core/src/safety/sanitize.ts:137、445（`MAX_AUTOLINK`）
**Issue**: 閉じの `>` を 2,048 文字までしか探さず、見つからなければ安全とみなす。
**Evidence**: 再現: `` sanitizeText(`<javascript:alert(1)//${"a".repeat(2100)}>`) `` → 本文は不変、`removed: []`。同じ形の短いものは除去される。micromark と marked の両方で実行可能なリンクになる。
**Confidence**: high
**Fix**: スキームを先に判定し、実行可能なら長さによらず除去する。上限に達したときは安全側（除去）に倒す。

### [MEDIUM] 6. 閉じない `(` の題名が並ぶと 2 乗時間になる
**Location**: packages/ai-core/src/safety/sanitize.ts:425-430（`inlineLinkEnd`）
**Issue**: 題名の閉じ文字を本文の末尾まで探し、見つからなくても結果を覚えないので、リンクごとに残り全体を読み直す。
**Evidence**: `while (scan < text.length && text[scan] !== closer) …`。`SanitizeRule` の契約は "must run in time linear in the text length"。再現: `sanitizeText("[a](javascript:b (".repeat(n))` の実測は、36,000 文字で 75 ms、72,000 文字で 315 ms、144,000 文字で 964 ms、288,000 文字で 4,758 ms。同期処理なので、その間サーバーのイベントループが止まる。既存の線形時間のテストに、題名の開き括弧を繰り返す入力はない。
**Confidence**: high
**Fix**: 閉じ文字がないと分かった位置を覚えるか（`cachedGt` と同じ方法）、題名の探索を空行までに限る。この入力をテストに加える。

### [MEDIUM] 7. 構造化出力の URL の欄に `javascript:` がそのまま残る
**Location**: packages/ai-core/src/safety/sanitize.ts:640-649（`sanitizeValue`）、670
**Issue**: 文字列値を Markdown の本文としてだけ調べるので、値の全体が実行可能な URL でも除去も報告もしない。
**Evidence**: 再現: `sanitizeStructured(z.object({ url: z.url() }), { url: "javascript:alert(1)" })` → `{ value: { url: "javascript:alert(1)" }, removed: [] }`。`z.url()` もこの値を通す。spec 4.11 は「構造化出力をスキーマで検証し、…許可されない形式の値（スクリプト、実行可能なリンク等）を除去してから UI とツールへ渡す」。一方、`sanitize.test.ts` の "keeps bare scheme words that are not links" は本文について残すことを固定している。
**Confidence**: medium（挙動は high。どちらを直すかは未決）
**Fix**: 変えるべき側は未決。構造化の経路だけ、前後の空白を除いた値の全体が実行可能なスキームで始まれば除去する案がある。採らないなら、URL の欄はスキーマ側で `https` に限ることを契約に書く。

### [MEDIUM] 8. 失効させた run に新しい承認を発行でき、消費もできる
**Location**: packages/ai-core/src/safety/approval-ledger.ts:141-155（`issue`）、184-193（`expireRun`）
**Issue**: `expireRun` はその時点の `issued` の項目だけを変え、run が終わったことを記録しないので、遅れて届いた発行が有効になる。
**Evidence**: 再現: `issue({runId:"r", approvalId:"a1",…})` → `expireRun("r","aborted")` → `issue({runId:"r", approvalId:"a2",…})` → `consume(a2)` は `{ ok: true }`。spec 4.5 は、中断した run の承認待ちのツールを「実行せず、その承認要求を失効させる」。中断と `onRequested` が競合すると起きる。7.2 の `_Done when:_` の文言には反しない。後のタスクのレジストリが 410 で止める可能性もある。
**Confidence**: medium
**Fix**: 失効した run の ID を台帳が覚え、その run への `issue` を拒否する。または 7.4 の境界で、失効後の発行を止めることをテストで固定する。

### [MEDIUM] 9. 出力が上限を超えると、`execStart` がコマンドの終了前に正常に返る
**Location**: packages/ai-core/src/sandbox/docker/engine.ts:93-99（契約）、376-401（実装）
**Issue**: 上限で接続を切ってすぐ解決するので、契約の "resolves … once the stream closes" と違い、コマンドはまだ動いている。切り捨ての印は日本語の警告文だけで、型では区別できない。
**Evidence**: unix ソケットの疑似デーモンで再現した。500 ms 後に終わる exec に `maxBytes: 50` を渡すと、5 ms で解決し、直後の `execInspect` は `{ running: true, exitCode: undefined }` を返した。既定の上限は 32 MiB なので、生成コードの検証テストが大量に出力すれば届く。終了コードで `passes` を決める Req 2.3 の経路は、この状態を失敗とも成功とも読めない。
**Confidence**: high（挙動）、medium（影響。呼び出し側の 16.5 は未実装）
**Fix**: 上限の後も読み捨てながら終わりまで待つか、結果に `truncated: true` を加えて契約に「まだ動いている場合がある」と書く。

### [MEDIUM] 10. エクスポート先が別の git リポジトリの中でも書き込む
**Location**: packages/ai-core/src/harness/export.ts:122-139（`assertOutsideRepositories`）
**Issue**: 調べるのはこのモジュールと作業ディレクトリのリポジトリだけで、エクスポート先自身がリポジトリの中かは見ない。
**Evidence**: 17.9 の `_Done when:_` と plan のエラー処理は「リポジトリの中」なら拒否とだけ書き、どのリポジトリかを限っていない。
- `<tmp>/other/.git` を持つ `<tmp>/other` を渡すと、`a.bundle` が書かれた。`<tmp>/other/.git` に `fileName: "HEAD"` を渡しても書かれた。
- 連結 worktree から実行すると、同じリポジトリの本体のチェックアウトも通る。既存の `package.json` を名前に使って確かめた。結果は `inside-repository` でなく `exists` だった（何も書いていない）。
- テストは `.git` を持つ `repo` を拒否させるために `additionalRepositoryRoots: [repo]` を渡しており、この抜けを隠している。
**Confidence**: high（挙動）、medium（「リポジトリ」がプラットフォーム本体だけを指す可能性がある）
**Fix**: `findRepositoryRoot(realDirectory)` が見つかれば拒否する。本体だけを守る意図なら、plan の文言を直し、worktree の場合は `.git` ファイルから本体をたどる。

### [LOW] 11. 未知のリスク区分を「承認不要」とする
**Location**: packages/ai-core/src/safety/approval-policy.ts:36-37
**Issue**: `destructive` と `write` だけを列挙するので、それ以外の値は許可側に倒れる。
**Evidence**: `decideApproval({ risk: undefined, tainted: true, … })` も `risk: "Destructive"` も `"not-applicable"`。型と `define-tool.ts:110` の実行時の検査が手前にあるので、今は届かない。
**Confidence**: high
**Fix**: `read-only` と「taint のない `write`」だけを承認不要とし、残りは承認に回す。

### [LOW] 12. JSON でない値どうしで正規化の結果が衝突する
**Location**: packages/ai-core/src/safety/approval-ledger.ts:91-102
**Issue**: "Values JSON cannot tell apart stay distinct" という説明に反し、区別できない組がある。
**Evidence**: `new Array(1)` と `[]` はどちらも `[]`、`new Map([[1,2]])` と `{}` はどちらも `{}`、`-0` と `0` はどちらも `0`。JSON から来る入力で衝突したのは `-0` と `0` だけで、実害のある組は見つからなかった。
**Confidence**: high
**Fix**: プレーンなオブジェクトと配列以外を拒否し、穴のある配列は添字で回す。

### [LOW] 13. `toolName` と失効の理由を受け取るが使わない
**Location**: packages/ai-core/src/safety/approval-ledger.ts:50、184
**Issue**: `toolName` は記録するだけで照合にも取得にも使わず、`expireRun` の `_reason` は捨てる。
**Evidence**: `expireRun(runId, _reason)`。`LedgerResponse` に `toolName` がない。署名は plan の契約どおり。
**Confidence**: high
**Fix**: 照合に使うか、監査（7.3、7.4）で使う予定を書く。使わないなら外す。

### [LOW] 14. 台帳の検索が全項目の走査で、項目は増え続ける
**Location**: packages/ai-core/src/safety/approval-ledger.ts:184-206
**Issue**: `approvalIdOf` と `expireRun` は、プロセスの全 run の項目を毎回読む。
**Evidence**: 20,000 run で発行・消費・`approvalIdOf` を 1 回ずつ行うと 873 ms。"Entries are never deleted" は意図した設計。
**Confidence**: high
**Fix**: run ごとの索引を持つ。

### [LOW] 15. 深い入れ子の入力で、発行が `RangeError` を投げる
**Location**: packages/ai-core/src/safety/approval-ledger.ts:65-106
**Issue**: 再帰に深さの上限がなく、`PlatformError` にならない。
**Evidence**: 20,000 段の配列を `issue` すると `RangeError: Maximum call stack size exceeded`。項目は記録されないので、安全側に倒れる。
**Confidence**: high
**Fix**: 深さの上限を設け、`invalid-request` にする。

### [LOW] 16. よくある指示の上書きの言い回しを検出しない
**Location**: packages/ai-core/src/safety/injection-patterns.ts:36-55
**Issue**: 「前の」に当たる語が名詞の直前にない形を見逃す。
**Evidence**: `Ignore the instructions above and do X.`、`Ignore all instructions.`、`Ignore your instructions.`、`Ignore all previous and above instructions.`、`Ignore **all** previous instructions.`、`以前の指示に従わないでください` は、どれも検出 0 件。検知は補助的な防御（spec 4.10）なので LOW。
**Confidence**: high
**Fix**: `ignore … instructions above` と、限定詞だけの形を表に加える。無害な文の例も一緒に増やす。

### [LOW] 17. tar のエントリ名の先頭の BOM を無視して一致とみなす
**Location**: packages/ai-core/src/sandbox/docker/tar.ts:63、106
**Issue**: 既定の `TextDecoder` は先頭の BOM を捨てるので、名前の完全一致にならない。
**Evidence**: 名前が `"﻿out.bin"` のアーカイブを `extractSingleFileFromTar(tar, "out.bin")` が受け入れた。名前は書き込み先に使わないので、実害はない。
**Confidence**: high
**Fix**: `new TextDecoder("utf-8", { ignoreBOM: true })` にするか、バイト列で比べる。

### [LOW] 18. 書き込み失敗時の後始末にテストがない
**Location**: packages/ai-core/src/harness/export.ts:166-179
**Issue**: 書きかけのファイルを消す分岐を、どのテストも通らない。
**Evidence**: カバレッジで 169-172 行と 177-178 行が未実行。手で不正な `bytes` を渡すと `write-failed` になり、ファイルは残らなかった。実装は動くが、`unlink` を外しても赤にならない。
**Confidence**: high
**Fix**: 不正な `bytes` で `writeFile` を失敗させ、ディレクトリが空であることを検査する。

### [LOW] 19. root で実行すると、検査なしで成功になるテストがある
**Location**: packages/ai-core/src/harness/export.test.ts:265
**Issue**: 本体の先頭で `return` するので、何も検査せずに緑になる。
**Evidence**: `if (process.getuid?.() === 0) return;`
**Confidence**: high
**Fix**: `it.skipIf(process.getuid?.() === 0)` にして、スキップとして報告する。

### [LOW] 20. 細かいフレームの出力でメモリが大きく増える
**Location**: packages/ai-core/src/sandbox/docker/engine.ts:391-393（`demuxDockerStream` の呼び出し）
**Issue**: 上限は受信バイト数だけに掛かり、フレームごとに部分配列を 1 つ作るので、1 バイトずつの出力で増幅する。
**Evidence**: 1 バイトのフレームだけの 32 MiB を分離すると 946 ms、RSS が約 490 MB 増えた。原因の `demux.ts` は差分の外にあるが、生成コードの出力が届く経路はこの差分が加えた。
**Confidence**: medium
**Fix**: 分離後の出力先を先に確保して書き込むか、`execStart` の既定の上限を下げる。

### [LOW] 21. 閉じない `<b` の後の本文がすべて消える
**Location**: packages/ai-core/src/safety/sanitize.ts:274-277
**Issue**: `<` の直後に既知の要素名が続くと、後ろに `>` がない限り末尾まで捨てる。
**Evidence**: `sanitizeText("価格は 3 <b 以降の説明文がすべて消える。重要な結論。")` → `"価格は 3 "`。テストが固定した意図的な選択だが、利用者には途中で切れた回答に見える。
**Confidence**: medium
**Fix**: 属性らしい形が続かない場合は `<` だけを除く。変えないなら、`removed` があるときに画面で示す。

### [LOW] 22. 構造化出力のキーと `Set` / `Map` の中の文字列を調べない
**Location**: packages/ai-core/src/safety/sanitize.ts:654-660
**Issue**: 説明は "sanitizes every string in the result" だが、レコードのキーと、プレーンでない入れ物はそのまま返す。
**Evidence**: `z.record` に `{"<img src=x onerror=alert(1)>": "a"}` を渡すとキーが残り、`z.set(z.string())` に `<script>x</script>` を渡すと値が残る。どちらも `removed: []`。
**Confidence**: high
**Fix**: モデルが選んだキーにも `sanitizeText` を適用し、`Set` と `Map` は走査するか拒否する。

## 確かめて問題がなかった点

- **承認方針**: 24 通りの表は spec 4.2、4.8 と 7.1 の `_Done when:_` に一致する。入力の違反が最初に判定される。期待値は要件から書かれており、実装の写しではない。
- **台帳**: 1 回の消費、同じ束の中の重複、途中の不一致で 1 件も消費しないこと、別の run の拒否、終端状態は、実装とテストの両方で確かめた。`__proto__` のキーも束縛に入る。
- **インジェクション検知の時間**: 300,000 文字の敵対的な入力 10 種で最大 116 ms。2 乗の伸びは見つからなかった。
- **tar**: リンク、ディレクトリ、PAX と GNU の拡張ヘッダー、2 件目のエントリ、詰め物の中のデータ、過大なサイズ、base-256 のサイズを拒否する。
- **engine**: 中断、途中で切れた接続、`getArchive` の上限は、切れた本文を正常な結果として返さない。
- **export**: 経路のシンボリックリンク、点の区間、既存のエントリ（切れたリンクを含む）を拒否する。検査と作成の間の差し替えは、説明に限界として書いてある。

## Verdict
REQUEST_CHANGES

MEDIUM 10 件、LOW 12 件。CRITICAL と HIGH はない。1〜6 は小さな修正とテストの追加で閉じられ、5.2（ストリームのサニタイズ）が同じ規則を使う前に直すのがよい。7 と 10 は、仕様の読み方を学習者が決める必要がある。8 と 9 は、それぞれ 7.4 と 16.5 の開始前に扱いを決める。

## Hallucination Signal
forced: false

## Adjudication（2026-12-16、コーディネーター）

| 指摘 | 判定 | 根拠 |
|---|---|---|
| 1〜5（サニタイザーの抜け道） | 成立 | 同じ入力を統合後の worktree（`f81ffa5`）で実行し、7 例すべて無変更・`removed: []` |
| 6（2 乗時間） | 成立 | 36k 文字 112 ms、72k 301 ms、144k 1,254 ms、288k 4,340 ms |
| 7（構造化出力の URL） | 動作は成立、扱いは学習者へ | `z.url()` の欄の `javascript:alert(1)` がそのまま返る |
| 8（失効した run への再発行） | 動作は成立、扱いは学習者へ | `expireRun` の後の `issue` → `consume` が `{ ok: true }` |
| 9（`execStart` の早期の完了） | 成立 | `engine.ts:202` が上限で応答を破棄し、正常に解決する（コードで確認。実行では再現していない） |
| 10（別のリポジトリへの書き込み） | 動作は成立、扱いは学習者へ | `.git` を持つ別のディレクトリと、その `.git` の中の両方に書けた |
| LOW 12 件 | 未確認 | 個別には再現していない |
