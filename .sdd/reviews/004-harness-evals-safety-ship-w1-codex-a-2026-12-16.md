HEAD: 031b75144b2a16de55ef9eded2586220065c1f3e

Codex の審査（範囲 A: 安全、サンドボックス、書き出し）。1 回目の修正を含む。

## Critique
### [HIGH] 検査後のディレクトリ差し替えで、シンボリックリンク拒否を迂回できる
**Location**: `packages/ai-core/src/harness/export.ts:155-163`
**Issue**: パス上の symlink 検査とファイル作成が別操作のため、その間に export directory を symlink に差し替えると、許可されていないホストパスへ書き込めます。  
**Evidence**: `assertPlainDirectory(exportDir)` の後に `open(target, "wx", 0o600)` をパス文字列で実行しており、コメント自身も「directory swapped for a link in that gap」を認めています。これは Requirement 2.9 の「指定したエクスポート先以外のホスト上のパスへの書き込みを拒否」と、憲章 Principle 6 の被害範囲最小化に反します。  
**Confidence**: high  
**Proof**: `/tmp/export` の検査完了後かつ `open` 前に、並行プロセスが `/tmp/export` を `/tmp/export-old` に rename し、`/tmp/export -> /sensitive-target` の symlink を作ると、`writeExport({ exportDir: "/tmp/export", fileName: "bundle", ... })` は `/sensitive-target/bundle` を新規作成できます。  
**Fix**: 信頼できる親ディレクトリ FD から各セグメントを `openat` + `O_NOFOLLOW` で辿り、最終ファイルもその FD 相対で作成するネイティブな安全ラッパーを使う。これが使えない環境では、書き込み先をサービス管理下の非差し替え可能な export root に制限する。

### [LOW] tar の先頭 BOM が期待ファイル名との不一致を隠す (prior: 未確認)
**Location**: `packages/ai-core/src/sandbox/docker/tar.ts:106-110`
**Issue**: `TextDecoder` によるデコードが UTF-8 BOM を取り除くため、実際の tar エントリ名が要求名と異なっても一致として受理されます。  
**Evidence**: `readText()` は `new TextDecoder()` でヘッダー名を文字列化し、`extractSingleFileFromTar()` はその結果だけを `expectedName` と比較しています。C13 と task 16.2 は「パスの不一致・名前の不一致を拒否」と定めています。  
**Confidence**: high  
**Proof**: tar ヘッダーの name bytes を `EF BB BF 6F 75 74 2E 62 69 6E`（`\uFEFFout.bin`）にし、正しい checksum・regular-file type・終端ブロックを付けると、`extractSingleFileFromTar(archive, "out.bin")` が内容を返します。本来は `name` 拒否でなければなりません。  
**Fix**: 名前を文字列比較せず、UTF-8 エンコードした `expectedName` とヘッダーの NUL 終端前の生バイトを厳密比較する。少なくとも BOM を保持する decoder を使い、BOM 付き名前を拒否するテストを追加する。

### [LOW] 非 JSON 値で異なる承認入力が同じ digest になりうる (prior: 未確認)
**Location**: `packages/ai-core/src/safety/approval-ledger.ts:77-80`
**Issue**: `undefined`、function、symbol を同じ `"undefined"` と直列化するため、`unknown` として受理した異なる入力を同一の承認済み入力として消費できます。  
**Evidence**: `case "undefined": case "function": case "symbol": return "undefined";`。task 7.2 は入力を SHA-256 で束縛し、Requirement 4.3 は承認された引数と一致する場合だけ実行することを求めています。  
**Confidence**: high  
**Proof**: `issue({ ..., input: [undefined] })` の後に `consume({ ..., input: [() => undefined] })` を呼ぶと、どちらも `"[undefined]"` となるため `{ ok: true }` を返します。  
**Fix**: 承認対象を厳密な JSON 値へ制限して非 JSON 値を `issue` 時に拒否するか、型ごとに衝突しないタグ付き表現で canonicalize する。function・symbol・undefined の配列要素を含む不一致テストを加える。

### [LOW] 深すぎる承認入力が未分類の `RangeError` で承認処理を落とす (prior: 未確認)
**Location**: `packages/ai-core/src/safety/approval-ledger.ts:94-105`
**Issue**: `canonicalJson` が深さ上限なしで再帰するため、十分に深い入力は安全な拒否ではなく call-stack overflow を起こします。  
**Evidence**: 配列では `object.map((item) => serialize(item, ancestors))`、オブジェクトでは `serialize(member, ancestors)` を再帰呼び出ししていますが、深さ検査はありません。`LedgerIssue.input` は `unknown` です。  
**Confidence**: high  
**Proof**: `let value: unknown = "x"; for (let i = 0; i < 20_000; i += 1) value = [value];` を `issue({ ..., input: value })` に渡すと、実装依存の深さで `RangeError: Maximum call stack size exceeded` になります。  
**Fix**: 明示的なスタックで canonicalize するか、入力深さ・ノード数の上限を設けて `PlatformError("invalid-request", ...)` として拒否し、台帳状態が変わらないことをテストする。

### [LOW] root では書き込み失敗テストが無検証で成功する (prior: 未確認)
**Location**: `packages/ai-core/src/harness/export.test.ts:263-275`
**Issue**: root 実行時にテスト本体がそのまま `return` するため、write failure と部分書き込み後の cleanup を検証せずに緑になります。  
**Evidence**: `if (process.getuid?.() === 0) return;`。これは adversarial-review の Zero-Tolerance List の fake pass に該当し、憲章 Principle 3 は非空虚なテストを要求しています。  
**Confidence**: high  
**Proof**: root で当該テストを実行すると `writeExport`、`expectRefused`、および `readdir` の assertion が一度も実行されずに成功します。また、現在のテストは `handle.writeFile()` または `handle.close()` が作成後に失敗する分岐も通しません。  
**Fix**: `open`/file-handle 操作を注入可能にして、root・非 root を問わず create 後の `writeFile` failure と `close` failure を模擬し、partial file の削除と payload 非露出を検証する。

## Verdict
REQUEST_CHANGES

## Adjudication（2026-12-16、コーディネーター）

| 指摘 | 判定 | 根拠 |
|---|---|---|
| HIGH（検査後の差し替え） | 成立、修正済み | `open` の直前に差し替えるテストで、別の場所に書くことを確認した。`4bffd1d` で書く前に照合し直す |
| LOW 4 件 | フォローアップ | 個別には再現していない |
