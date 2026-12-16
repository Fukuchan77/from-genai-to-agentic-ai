HEAD: 95446c10508ee99377cd76f4d06d4986c1c2c4d4

Codex の再審査（`031b751...95446c1` だけ。2 回目の修正）。

### [MEDIUM] 正規化するファイルシステムで正当な Unicode ファイル名の export が拒否される
**Location**: packages/ai-core/src/harness/export.ts:155  
**Issue**: 作成したファイルの `realpath()` を入力されたファイル名を含む文字列と完全一致比較しているため、ファイル名を Unicode 正規化するファイルシステムで安全な export が `symlink` と誤判定されます。  
**Evidence**: `return real === expected && opened.dev === atPath.dev && opened.ino === atPath.ino;` および `join(realDirectory, fileName)`  
**Confidence**: high  
**Proof**: 正規化するボリュームで `fileName` に NFC の `"café.bundle"` を渡すと、`open()` は成功しても、`realpath(target)` が NFD の `cafe\u0301.bundle` を返せます。一方 `expected` は NFC を保持するため `real !== expected` となり、ペイロードを書かずに `invalid-request: symlink` を返します。空ファイルだけが残り、正当な export が失敗します。  
**Fix**: ファイル名を含む `realpath(target)` 文字列を比較せず、`realpath(dirname(target)) === realDirectory` で親ディレクトリを確認しつつ、現在の `lstat(target)` と `handle.stat()` の `dev` / `ino` 比較で開いたファイル同一性を確認してください。Unicode 正規化された basename を返す `realpath` をモックした回帰テストも追加してください。

## Verdict

**REQUEST_CHANGES**

既存の M1〜M6 と export race の判定です（テスト／gate は依頼どおり実行していません）。

| Finding | 判定 |
|---|---|
| M1: Unicode 空白を含む executable autolink | **resolved** |
| M2: `=` から始まる属性名の後に handler が残る | **resolved** |
| M3: 日本語の題名を structured sanitizer が空にする | **resolved** |
| M4: タグ除去後に現れた executable URL | **resolved** |
| M5: 引用符内の `>` を含むコード／リンクの後方テキスト削除 | **resolved** |
| M6: 引用・太字で囲んだ却下アーキテクチャの誤認 | **resolved** |
| 以前の HIGH: check と `open()` の間のディレクトリ→symlink 置換 | **resolved** — `open("wx")` 後、書込み前に handle とパス上の inode および解決先を照合し、不一致時に handle を閉じています。 |

新規テストは、対象だった既存実装では失敗する入力を使っているため、M1〜M6 と symlink race の修正確認としては非自明です。ただし、上記の Unicode 正規化ファイル名の誤拒否はカバーされていません。

## Adjudication（2026-12-16、コーディネーター）

| 指摘 | 判定 | 根拠 |
|---|---|---|
| M1〜M6、HIGH（差し替え） | 解消 | Codex の判定と、修正を戻すと落ちるテスト |
| Unicode のファイル名の拒否 | 成立、引き継ぎ | 唯一の呼び出し元（未実装の 17.10）のファイル名は `harness-<timestamp>.bundle` で ASCII だけ。起きても書かない側に倒れる |
