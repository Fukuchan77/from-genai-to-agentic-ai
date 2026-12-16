# Do フェーズ: harness-evals-safety

## 実装ログ

### 2026-12-16 第 1 波の出荷の判定: **GO**（1 回目は NO-GO）

- **1 回目: NO-GO**。gate は緑だったが、審査で HIGH 1 件が成立した（`countTokens` が `<|endoftext|>` などを拒否し、`discloseToolOutput` と `estimateMessagesTokens` が例外を投げる）。
  学習者の承認を得て `tokens.ts` を境界に加え、MEDIUM 12 件とあわせて直した（コミット 7 件）。
- **修正の再審査**: HIGH は解消。一方、1 回目の修正が不具合を 3 件持ち込んでいた（日本語の題名が空になる、Unicode の空白を含む自動リンクが残る、コードの引用符から後ろが消える）。
  直し切れていない指摘も 3 件あった。復旧した Codex は、エクスポート先の差し替えを HIGH と判定した。6 件と HIGH を直した（コミット 3 件）。
- **2 回目の再審査（Codex）**: 対象の 7 件はすべて解消。新しい指摘は MEDIUM 1 件で、引き継ぐ（下のフォローアップ）。CRITICAL と HIGH は残っていない。
- **最終の gate（クリーンな worktree、`95446c1`）**: `mise run gate` exit 0。root 484、ai-core 4,338 passed / 4 skipped、eval-suite 40 passed / 12 skipped、web 1,770、`docs:check` 14 文書 / 247 参照。
- **Postgres（使い捨ての空の DB）**: `scope` の索引を加えた `0004` で `*.pg.test.ts` 18 passed / 0 skipped。
- **PROVE（修正分）**: 修正を 1 つずつ戻す変異 36 件をすべて検出した。途中で 1 件（引用符のない値の後の属性）が検出されず、テストを足した。
- **サニタイザーと HTML パーサーの突き合わせ**: ランダムなタグ 15,000 例のうち、jsdom で実行可能なハンドラを持つ 3,305 例を無害化し、残ったものは 0 例。
- 報告: `.sdd/reviews/004-harness-evals-safety-ship-w1-*-2026-12-16.md`。Codex は初めに 401 で使えず、`sdd-reviewer` で代えた。復旧後に全体と修正の差分を Codex にも審査させた。

### 2026-12-15〜16 第 1 波（18 タスク、`/sdd-fleet`）

- 対象: 1.1、1.2、4.1、5.1、6.1、7.1、7.2、10.1、11.1、16.1、16.2、17.1、17.4、17.9、18.1、20.1、20.6、24.1。12.1 は 12.2 と一緒に確定する（下記）。
- 方法: タスクごとの worktree とブランチで実装し、各ブランチの gate が緑で、コーディネーターが差分を読んだものだけを統合した。境界の外の変更は 0 件。
- 基準（`43f9b59`）の gate は手元のチェックアウトでは赤だった。gitignore 済みの Stryker のレポート `reports/mutation/mutation.html` を spec 参照の検査が拾うためで、変更とは関係ない。
  統合後（`f81ffa5`）も、手元のチェックアウトでは同じ 1 件だけが落ちる。
- **統合後の gate（クリーンな worktree、`f81ffa5`）**: `mise run gate` exit 0。root 477（うち expected fail 1）、ai-core 4,304 passed / 4 skipped、eval-suite 40 passed / 12 skipped、
  web 1,770 passed、`docs:check` 14 文書 / 247 参照。
- **Postgres（使い捨ての空の DB、11.1 のブランチ）**: `*.pg.test.ts` 18 passed / 0 skipped。学習者の既存のボリュームでは、照合順序の版の不一致（2.36 と 2.41）で
  テスト用 DB を作れずに落ちる。環境の問題で、変更とは関係ない。
- 並列実行の負荷で、触っていないテスト（`summarize/pipeline.test.ts`、`marketing/council.test.ts`）が 5 秒の時間切れになることがあった（5.1 と 6.1）。どちらも再実行で緑になった。

### 決定と逸脱

- **11.1 の境界**: `client.pg.test.ts` の期待値が新しいマイグレーションで古くなるため、学習者の承認を得て境界に加えた。
- **5.1 の抜け道**: コーディネーターの試験で、`javascript:` の定義とイベントハンドラが残る入力が 6 件見つかった。学習者の判断で先に直し、6 件をそのままテストに加えた。
- **12.1 の保留**: 注釈の写像を直すと `writeFile` が `write` になり、`mcp/connect.test.ts` と、Web の `mcp/chat`・`mcp/servers` のルートのテスト 4 件と fixture が古くなる。
  学習者の判断で 12.2 と一緒に確定する。`app/api/mcp/servers/route.test.ts` と `e2e/fixtures/mcp-servers.json` はどのタスクの境界にもないので、12.2 の開始時に境界を決める必要がある。
- **18.1**: 全軸が `unknown` の試行を不合格にした（仕様に定めがない）。
- **1.1**: 憲章の改正は承認済みの plan と ADR-12 の決定だけを書いた。

## テストの証拠

`_Prove:_` の変異は 1 つずつ当て、失敗を確かめて戻した。RED が「モジュールなし」のタスクは、変異の実行が主張ごとの失敗を示す。

| タスク | RED | PROVE（変異 → 観測した失敗の例） |
|---|---|---|
| 1.1、1.2、16.1 | なし（`_Prove:_ none`） | 1.2 は `pnpm why` で各 1 版。16.1 は文字列の `exec` が型エラーになることを使い捨てのファイルで確認 |
| 4.1 | モジュールなし | 種類ごとのパターンを外す → `expected [] to include 'delimiter-escape'` など。抜粋 200 文字 → `to have a length of 80 but got 200`。「system」だけで当てる → 無害な文 6 件が失敗。27 パターンを 1 つずつ無効にしてすべて検出 |
| 5.1 | モジュールなし。修正時は新しいテスト 10 件が失敗 | スキームを表から外す → `expected [] to deeply equal ['javascript-link']`。全スキームを実行可能とする → `https:` のテストが失敗。`strip` なし、トップレベルだけ、解析失敗で入力を返す → 各テストが失敗。`inspectText` は文字列を書き戻せないので「種類でなく本文を返す」で代えた。修正分は 11 変異をすべて検出 |
| 6.1 | モジュールなし | `<=` を `<` に → ちょうど上限のテストが失敗。常に預ける / 預けない → 各 5 件。上限の 2 倍 → `expected 4000 to be less than or equal to 2000` |
| 7.1 | モジュールなし | 6 変異で 3〜9 行が失敗（例: `expected 'not-applicable' to deeply equal { type: 'denied', … }`） |
| 7.2 | モジュールなし | 16 変異をすべて検出（正規化、`runId`、二重消費、入力の照合、失効、全件か 0 件か、消費済みだけ） |
| 10.1 | モジュールなし | 既定 0.8 → `expected 0.8 to be 0.7`。範囲の検査なし → 8 件。`tool` を除く → `expected +0 to be 3122` |
| 11.1 | 表が未定義で収集に失敗 | CHECK を外す → `expected the statement to be rejected, but it succeeded`。主キーを `key` だけ → 23505。`CASCADE` なし → 23503。索引なし、`approval_id` なし → 各テストが失敗 |
| 16.2 | tar 57 件、engine 61 件が失敗 | `sh -c` → `Cmd` の一致が失敗。分離なし → 10 件。終了コード 0 固定 → `exitCode: 3` を期待。名前、種別、複数エントリの検査なし → 10、13、5 件 |
| 17.1 | モジュールなし | 14 変異をすべて検出（`passes: true` を受け入れる → `expected [true,false,true] to equal [false,false,false]` など） |
| 17.4 | モジュールなし | 各行を出さない → 該当のテストが失敗。自動拒否に入力を足す → `not to contain 'victim@example.com'` |
| 17.9 | モジュールなし | 相対パス → `expected 'not-found' to be 'relative'`。リポジトリの判定なし → 4 件。リンクの検査なし → 3 件。`w` で開く → 4 件 |
| 18.1 | モジュールなし | `state` を見ない、最初の軸だけ、`unknown` を不合格に数える、件数を返さない、過剰トリガーを見ない → 各テストが失敗（計 13 変異） |
| 20.1 | 25 件中 12 件が失敗 | 削除しない、`onDispose` を呼ぶ、現在時刻で戻す、期限切れを戻す、404 / 400 → 各テストが失敗。「期限切れを `onDispose` なしで捨てる」はワーカーが別の変異で代えていたので、コーディネーターが当て直した → `expected "vi.fn()" to be called 1 times, but got 0 times` |
| 20.6 | 3 ファイルが失敗 | 引数を表示しない、承認で `onDeny`、Esc で何も呼ばない、出所を表示しない、ラベルを落とす → 各テストが失敗 |
| 24.1 | 81 件中 33 件が失敗 | 必須トピック、共通項目、`安全策`、`トークン実測`、10 件、種類の網羅 → 各テストが失敗 |

## フォローアップ

審査で成立し、後のタスクへ引き継ぐもの:

- 2.1: `TOOL_OUTPUT_MAX_TOKENS` を正の整数に限る（`discloseToolOutput` は負数と `NaN` を検査しない）。
- 11.3: ほかの scope の記憶が多いときも `limit` 件返ることをテストする。
- 16.5: 出力が上限を超えたときの `execStart` の早期の完了の扱いを決める。
- 17.10: プラットフォーム以外の git リポジトリへの書き出しを許すかを決める。
- 17.9: Unicode のファイル名を正規化するファイルシステムでは、正当な書き出しを拒否しうる。今の呼び出し元のファイル名は ASCII だけなので起きない。
- 20.7: `ApprovalDialog` に `key={approvalId}` を付ける。20.4: `restore` が `false` を返したとき、取り出した run を失効させる。
- 24.5: `docs:check` が `~~~` のフェンスと HTML コメントの中を数えないようにする。
- LOW の一覧は各報告にある。個別には再現していない。

この波の前からあるもの:

- 17.9: 大文字と小文字を変えたパスは `fs/promises` の `realpath` が直すので拒否されるが、それを固定するテストがない。
- 1.1: `scripts/no-spec-references.test.mjs` は gitignore 済みの `reports/` を走査する（この波の前からの問題）。`packages/eval-suite/reports/` が使われる前に直す。
