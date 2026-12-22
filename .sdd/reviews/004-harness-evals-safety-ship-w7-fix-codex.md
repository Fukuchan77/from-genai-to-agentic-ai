HEAD: 59205cc92c9c3fc3d2066f61378c943ed95188fd

## Critique
### [HIGH] リンク検査後の差し替えで、承認済みのパスと実際の書込み先が再びずれる
**Location**: packages/ai-core/src/files/operations.ts:655-661
**Issue**: `refuseLinks` の検査と `writeFile`／`unlink` が別のファイルシステム操作なので、その間に最終ファイルまたは途中のディレクトリを symlink に差し替えられると、承認時のパスと異なる対象を変更できます。
**Evidence**: `await context.refuseLinks(root, input.path, existing.value);` の後に `await writeFile(existing.value, input.content);` が実行され、削除側も `await context.refuseLinks(root, input.path, real);` の後に `await unlink(real);` を実行しています。task 13.1 は「`writeFile` と `deleteFile` は、許可ルートより下でシンボリックリンクを通るパスを拒否」することを完了条件にしており、同時変更は Zero-Tolerance List の必須エッジケースです（`/Users/k-fukuda/.agents/skills/adversarial-review/SKILL.md:20`）。
**Confidence**: high
**Proof**: 最後の `lstat` 完了直後にテスト用バリアを置き、別プロセスで `root/dir` を外部ファイルを指す symlink に置換してからバリアを解放する回帰テストを追加する。現実装では `writeFile` が置換後のリンクをたどり、承認された `root/dir/file` と異なる外部ファイルを書き換えられます。
**Fix**: パス文字列の検査後に操作する方式をやめ、許可ルートから各コンポーネントを no-follow の descriptor-relative 操作でたどって変更する。Node の現行 API だけでこの原子性を提供できないなら、変更中に外部のファイルシステム変更者が存在しないという脅威モデルを明文化して承認を得るか、OS 側の安全な操作を提供する隔離サービスへ移す。再 `lstat` だけでは競合を解消しません。

### [HIGH] GitHub issue 作成は依然として timeout 後に作成完了し得る
**Location**: packages/ai-core/src/safety/github-issue.ts:188-195
**Issue**: `createGithubIssueTool` は不可逆な MCP 呼出しを `runIrreversible` で保護していないため、タイムアウトを返した後に GitHub 側で issue が作成され、利用者に再試行を促す結果になり得ます。
**Evidence**: 外側の実装は `return callRegistryTool(inner, parsed.data, context);` であり、`runIrreversible` を呼びません。一方、共通実行器は abort 時に `raceWithAbort` から timeout outcome を返します（`packages/ai-core/src/aci/define-tool.ts:352-372`）。`pdca/do.md:10` 自身も「GitHub の issue 作成（13.4）は `runIrreversible` を使っておらず、作成中の時間切れでは同じずれが起こりうる」と記録しています。これは Req 4.15 が承認対象とする破壊的アクションです。
**Confidence**: high
**Proof**: issue 作成要求を受け取った後に解決する deferred MCP ツールを registry に登録し、外側の tool timeout を先に発火させる。呼出し側が timeout outcome を受け取った後で deferred を成功させ、issue 作成の副作用が完了することを確認する。
**Fix**: GitHub の実際の不可逆境界まで `runIrreversible` 相当の実行規則を伝播させる。単に外側を包むだけでなく、内部の `converted.execute` も timeout 時に実リクエストの結果を待つようにし、送信済み・失敗・未開始を区別する回帰テストを task 13.4 に追加する。

### [LOW] 開始済み送信は永久に未完了のまま run を保持できる（prior: user-approved direction）
**Location**: packages/ai-core/src/aci/define-tool.ts:356-361
**Issue**: `runIrreversible` が開始済みの `execution` を無期限に await するため、`Mailbox.send` が永久に解決しない場合、停止・timeout 後も当該ツール呼出しは完了しません。
**Evidence**: abort 後に `return { ok: true, data: await execution };` を実行し、`runIrreversible` のコメントも「Nothing else bounds the wait」と明記しています（`packages/ai-core/src/aci/define-tool.ts:319-325`）。これは task 13.3 の「待ち時間の上限はない」という承認済み設計と、`pdca/do.md:10` の既知の制約に一致します。
**Confidence**: high
**Proof**: `mailbox.send` を解決しない deferred promise にし、開始を確認してから timeout と caller abort を発火させる。呼出し promise が依然 pending であることを確認する。
**Fix**: この修正には契約変更が必要です。永続 outbox と状態照会を導入し、期限到達時には「再試行不可・結果照会中」の状態を返せるようにするか、送信基盤に確実な上限と idempotency key を持たせる follow-up を明示的に承認してください。

## Verdict
REQUEST_CHANGES

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| HIGH: a swap between the link check and the change | stands for `writeFile`, fixed; residual window for `deleteFile` documented | Reproduced by swapping a directory for a link just before `open`: both the overwrite and the create went through. `writeFile` now compares the open file with the checked path before changing a byte (the same shape as `harness/export.ts`). Node has no removal relative to an open directory, so `deleteFile` keeps the window; it needs another local process that changes the tree at that moment, since no file tool creates links or moves directories. |
| HIGH: `createGithubIssueTool` can finish after a timeout | stands, outside this fix's diff | Code of task 13.4, shipped in wave 6 (`1fbeab3`) and unchanged here. `callRegistryTool` runs under the abort signal of the outer call and an inner limit. Goes to the user as a follow-up. |
| LOW: a begun send has no upper bound | stands (accepted) | The direction the user approved; recorded in `pdca/do.md` and the doc comment of `runIrreversible`. |
