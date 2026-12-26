# Do フェーズ: harness-evals-safety

## 実装ログ

### 2026-12-26 第 18 波の出荷の判定: **GO**（4 タスク: 20.2、20.8、20.9、21.2）

- 審査: Codex は使えなかった（提供元のエラーページが返り、終了コード 1）。`sdd-reviewer`（同じ系統のモデル）がタスクごとに審査した（`-ship-w18-a.md`〜`-d.md`）。**4 タスクとも別系統のモデルの審査を受けていない**。すべて APPROVE_WITH_NOTES で、CRITICAL と HIGH はない（MEDIUM は 20.2 と 20.8 と 20.9 に 2 件ずつ、21.2 に 4 件）。
- 学習者の決定: 境界の中の MEDIUM は出荷の前に直す。承認待ちの run の `modelId` は Web のレジストリに持つ。サニタイズの 2 件（不等号の後が消える、引用の検査の順序）は 5.3 と 19.4 にする。検出の記録はスパンに残す（14.8）。
- 20.2 の修正（`93b28cb`）: 失効しても、すでに出した拒否は `denied`、承認済みで実行しなかったものは専用の理由で残る。失効済みの run は重ねて記録しない。レジストリの値は `{ pending, modelId }`。
- 20.8 の修正（`a80cf55`）: `/api/rag/agent` の引用（題名、見出し、抜粋）もサニタイズする。
- 21.2 の修正（`b2058e9`）: 手順のない回答、余分なファイル、誤った状態、読んでいないチケット、古い `feature_list.json` を不合格にする。モデルが答えた後に落ちた run は、トークンを持つ `error` の試行になる。
- 修正の RED: web 6 件、eval-suite 14 件失敗。PROVE: 12 件の変異（拒否を `expired` にする、承認済みを `idle` にする、二重に記録する、引用を素のまま送る、読み取りの検査を外す、解決済みを認める、余分なファイルを認める、空の回答を認める、古い一覧を認める、トークンを捨てる、中断を `error` にする、準備の失敗を run と見なす）はすべて失敗した。
- 再審査（`-fix.md`）は APPROVE_WITH_NOTES。ハーネスの一覧の検査が、リセット直後の書き込み漏れを見逃していた。エージェントが最初に受け取った一覧も採点するように直し、審査役の 2 つの変異（リセット後に書かない、一度も書かない）で課題が落ちることを確かめた。**この直しは再審査を受けていない**。
- E2E: 統合直後は 7 件失敗。6 件は RAG の回答の差分が 1 個になったため（`cbe6930`、境界の拡張は学習者が承認）。残る 1 件はダーク配色のコントラスト検査で、別の画面でも 2 回起きた。配色の切り替え直後に、色の遷移の途中を測っていた。学習者の指示で、測る前に遷移を止めた（`818a118`。遷移を中間で止めるテストは、修正前に両エンジンで失敗）。変更前のコードでの 66 回では再現していない。
- 検証: 最終のコードで `gate` の 7 段階を個別に実行し、緑（root 591 件・うち想定内の失敗 1、ai-core 6915 件・skipped 4、web 1888 件、eval-suite 113 件・skipped 12。`test` はキャッシュなし）。E2E は 496 件緑（Chromium と WebKit。Firefox は未実行）。E2E の後に変えたのは eval-suite と仕様の記録だけ。`spec-refs.sh` の違反なし。

後のタスクへ引き継ぐもの（第 18 波）:

- 20.2 → 20.3: 保存は `getPendingRuns().create(runId, () => ({ pending, modelId }))`。保存の前に中断されていたら `expirePendingRun(pending, "aborted")`。
- 20.2 → 20.4: 判断の途中は `take` → `recordDecision` → `restore`。`restore` が `false` のときは失効と監査が済んでいる。再開は保持した `modelId` でモデルを解決する。
- 20.2 → 20.5: `take` した run を `expirePendingRun(pending, "aborted")` に渡す。`dispose` は `idle` と記録する。
- 20.2 → 20.3、20.4 のテスト: `APPROVAL_AUDIT_PATH` と `MCP_FS_ROOT` を一時ディレクトリにする。既定のままだと、承認した削除が本物の `workspace/` に届く。
- 20.8、20.9 → 20.10: 警告は `data-injection-warning`（`{ kinds, source }`）。20.9 の警告だけ `id` を持つ。比較の JSON は `injectionWarnings`。
- 21.2 → 21.6、21.7: 実モデルは `createTaskExecutor({ modelFor, clock })` で渡す。素の Node では `harness-regression-reset` だけが動かない。

フォローアップ（LOW）:

- 20.2: 失効の監査の書き込みに失敗すると、どこにも知らせずに記録が失われる。GitHub の接続に一度失敗すると、再起動まで issue のツールが使えず、画面の文はそれを言わない。書き込み用の設定を読み取り用のレジストリに混ぜても、失敗するテストがない。
- 20.8: 警告の待ち行列をリクエスト間で共有しても、失敗するテストがない。`start` の後に警告を送る順序は `agent/tools` でしかテストしていない。手で作ったリクエストの、`{ok:true,data}` でない履歴のツール結果は、区切られずにモデルに届く。
- 20.9: RAG の結果と途中経過は、項目を選ばずに送る。要件の聞き取りの 1 回目（`/api/requirements/sessions`）はサニタイズされない（plan の対象外）。サニタイズで空になった分析の回答も成功として送る。
- 21.2: 途中で落ちた試行は、すべてのツール呼び出しを `destructive` と記録し、エラーの原因を残さない。状態の採点は否定文を解釈しない。別のチケットの読み取りも「読んだ」と数える。`durationMs` はデータベースの起動を含む。

### 2026-12-26 第 18 波の実装（`/sdd-autopilot` の wave、`/sdd-fleet` で 20.2・20.8・20.9・21.2）

以下の RED と PROVE は worker の報告による。

- 20.2（`05785d4`）: 新しいテスト 25 件。RED: モジュールがなく収集に失敗、`platform` は 12 件失敗。PROVE: `onDispose` を渡さない → 3 件失敗; 失効を記録しない → 5 件失敗; 毎回新しいゲートを作る → 8 件失敗; 固定の `secret` を渡す → 1 件失敗; 差し込みを無視する → 2 件失敗; トークンなしで接続する → 2 件失敗（ネットワーク遮断）。
- 20.8（`ca0ea36`）: 新しいテスト 17 件。RED: 16 件失敗。PROVE: `agent/tools` に `safety` を渡さない → 7 件失敗; `onWarning` を書き込みに繋がない → 6 件失敗; 比較の JSON に `injectionWarnings` を入れない → 3 件失敗; `mcp/chat` のサニタイズを外す → 1 件失敗; 知識ベース検索の宣言を外す → 1 件失敗（道具の定義を一時的に書き換えて確認）。fixture は `mcp-compare.json` と `rag-agent-search.sse` だけが変わった。
- 20.9（`1bd4e05`）: 新しいテスト 56 件。RED: 42 件失敗。PROVE: 警告を写さない → 12 件失敗; レポートを通さない → 2 件失敗; カードを通さない → 4 件失敗; `rag-stream` のサニタイズを外す → 9 件失敗。2 本の `route.ts` は変更不要だった。
- 21.2（`d34d5c6`）: 新しいテスト 52 件。RED: モジュールなしで収集に失敗。PROVE: 回帰から `shouldAct: false` を外す → 6 件失敗; 区分表を無視する → 6 件失敗; 表にない課題を黙って捨てる → 1 件失敗。外部状態の検証は 21.3 に送る。

### 2026-12-26 第 17 波の出荷の判定: **GO**（1 タスク: 15.6）

- 審査: Codex は使えなかった（提供元のエラーページが返る）。`sdd-reviewer`（同じ系統のモデル）が審査した（`-ship-w17.md`）。**別系統のモデルの審査は受けていない**。APPROVE_WITH_NOTES（LOW 4 件）。記録の誤り 2 件は直した。残る 2 件は下のフォローアップ。
- 検証: 下の実装の記録の `gate` と同じコードを出荷した。記録の修正後にも `gate` を実行し、緑。今回の差分に `spec-refs.sh` の違反なし。
- コミット: `069a6e3`。

後のタスクへ引き継ぐもの（第 17 波）:

- 15.6 → 20.3、20.4: スキーマは `safetyRunRequestSchema` と `safetyApprovalRequestSchema`、上限は `SAFETY_REQUEST_LIMITS`。`prompt` の前後の空白は削らずに渡る。
- 15.6 → 20.7 ほかの画面: `@platform/ai-core/safety` からは `import type` だけを使う（サーバー専用）。

フォローアップ（LOW）:

- `safety/index.test.ts` は、`SAFETY_REQUEST_LIMITS` と `SanitizeValidationError` の公開の欠落と、内部の値の公開を検出しない。公開名の全体の一覧と比べれば閉じる。
- 開始のスキーマが `prompt` の空白を削るように変わっても、失敗するテストがない。

### 2026-12-26 第 17 波の実装（`/sdd-autopilot` の wave、`/sdd-impl` で 15.6）

- 決定: `prompt` は既存の領域と同じく、文字数（コードポイント）で数え、空白だけの依頼も拒否する。公開 API には、plan が C7〜C9、C11、C12 の公開と定めたものと、後のルートと評価が使うものを入れた。`createApprovalLedger`、`canonicalJson`、`SANITIZE_RULES`、残り予算の計算は内部のまま（台帳は `ApprovalGate.ledger` から使う）。
- 境界: 公開 API の再公開を検査する `safety/index.test.ts` を加えた（tasks.md の規約が境界に含めるもの）。既存のテストの変更はない。`risk-triggers.sh` の該当なし。
- RED: `request-schema.test.ts` はモジュールなしで収集に失敗、`index.test.ts` は 18 件失敗。新しいテスト 49 件（31 と 18）。
- PROVE: 承認を `z.object` にする → 4 件失敗; 開始を `z.object` にする → 4 件失敗; `prompt` の上限を外す → 1 件失敗; `approvalId` の上限を外す → 1 件失敗。ほかに 5 件の変異（空の `approvalId` を許す、UTF-16 の単位で数える、空白だけを許す、`readOnly` を型変換する、公開を 1 つ落とす）もすべて失敗した。スキーマの失敗はどれも `expected true to be false`（`safeParse` の成否）で、「UTF-16 の単位で数える」だけは逆の `expected false to be true`、「公開を落とす」は `expected 'undefined' to be 'function'`。
- 検証: `mise run gate` exit 0（root 591 件、ai-core 6915 件・skipped 4、eval-suite 46 件・skipped 12、web 1787 件、`docs:check` 14 文書・248 参照。キャッシュなし）。ai-core は 6866 件から 49 件増えた。

### 2026-12-26 第 16 波の出荷の判定: **GO**（2 タスク: 15.5、19.3）

- 審査: Codex は使えなかった（提供元が 525 SSL handshake failed を返し、終了コード 1）。`sdd-reviewer`（同じ系統のモデル）がタスクごとに審査した（`-ship-w16-a.md`、`-b.md`）。**2 タスクとも別系統のモデルの審査を受けていない**。どちらも APPROVE_WITH_NOTES（15.5 は MEDIUM 1 件と LOW 5 件、19.3 は LOW 6 件）。
- 15.5 の修正（`3ed6b60`、学習者の決定）: 上限を使い切った run で、承認した呼び出しが「拒否」の部品で閉じ、画面の表示が誤り、SDK の検証でも不正だった。理由の付いた `tool-output-error` で閉じる。RED 6 件、PROVE: 承認した呼び出しも拒否で閉じる → 6 件失敗; 拒否した呼び出しもエラーで閉じる → 2 件失敗; 再開でツールの時間上限を 1,000 ms に縮める → 1 件失敗（審査で弱いと分かったテストを直した）。再審査（`-a-fix.md`）は APPROVE_WITH_NOTES。
- 検証: 最終のコードで `gate` の 7 段階を個別に実行し、緑（root 590 件・想定内の失敗 1、ai-core 6866 件・skipped 4、eval-suite 46 件・skipped 12、web 1787 件。`test` はキャッシュなし）。`spec-refs.sh` の違反なし。統合直後の 1 回目の `gate` は、`safety/sanitize.test.ts` の処理時間の比のテスト 1 件で赤になった。このファイルは今回の差分になく、単独の実行と、負荷の低いときの全体の実行では緑だった。
- コミット: `6e13fd5`（19.3）、`61aa952`（15.5）、`3ed6b60`（修正）。

後のタスクへ引き継ぐもの（第 16 波）:

- 15.5 → 20.4: `resumeSafetyRun` には run 全体の上限を渡す。`resumed` でもすぐに `finished` になることがある。このときの監査（`expired` / `denied`）は `resumeSafetyRun` が書くので、ルートで重ねて書かない。
- 15.5 → 20.4、20.7: 実行しなかった理由は、素の文字列で `errorText` に入る。Web の `parseStreamErrorText` は、既知のコードを持つ JSON 以外を固定の文に置き換えるので、ルートで写さないと理由は画面に出ない。
- 15.5 → 20.7: 安全設計の画面では `lastAssistantMessageIsCompleteWithToolCalls` を使わない。エラーの部品を完了と数え、余分なリクエストを送る。
- 19.3 → 20.9: `injection-warning` が最初の `plan` より前に出ることがある。出所に `knowledge-base-titles` と `helpdesk-task:<id>` が増えた。
- 19.3 → 文書: `docs/modules/3-2-helpdesk-agent.md` に、計画のサニタイズと区切りの説明がない。

フォローアップ（LOW）:

- 再計画の理由（`reason`）は、検査する前の文言のまま、区切りの外で再計画のプロンプトに入る。`safeReason` と同じ検査を先に通せば閉じる。最初に直すとよい。
- タスクの ID は、サニタイズで変わらない異常な値（API キーの形、`<plan>`、末尾のゼロ幅文字）を受け入れる。見えない文字だけの説明も、空の検査を通る。
- `external-content.ts` の区切りは、U+2010 のハイフンで書いた閉じタグを書き換えない（以前からの挙動）。
- `helpdesk/run.ts` のコメントは、取り込むものとして検索結果しか挙げていない。再計画で、マークアップを消すとラベルも消える認証情報を拒否するテストがない。
- 再開にだけ不正な上限（0、NaN、端数）を渡すと、設定エラーにならず、使い切った上限として終わるか丸められる。
- 終了時に観測者へ 2 回渡しても、失敗するテストがない。

### 2026-12-26 第 16 波の実装（`/sdd-autopilot` の wave、`/sdd-fleet` で 15.5 と 19.3 を並列）

15.5（`61aa952`）:

- 学習者の決定: 境界に `pending-run.ts`、`pending-run.test.ts`、`plan.md` を加え、`PendingRun` にトークンの内訳と `toolsCalled` を持たせる。
- 既存のテストの変更: `usedTokens` の形が変わったための書き換えだけ（`agent.test.ts` 4 か所、`pending-run.test.ts` の fixture と 4 か所）。合計の値は同じ。
- RED: 40 件失敗。新しいテスト 36 件。
- PROVE: 上限を初期値のまま渡す → 4 件失敗; 使い切りの分岐を外す → 10 件失敗（`ConfigError`）; 1 件の判断で再開する → 4 件失敗; 区間ごとに `onRunEnd` を呼ぶ → 3 件失敗; `traceParent` を渡さない → エージェントを作る経路で 2 件、使い切りの経路で 1 件失敗。ほかに 9 件の変異（合算しない、使い切りでも `approved` と記録する、など）もすべて失敗した。

19.3（`6e13fd5`）:

- 既存のテストの変更: 取り込みの記録のテストは、題名と要約の分だけ期待値が増えた。記録が壊れたときのテストは、検索結果の経路を試し続けるために題名を空にした（期待値は同じ。題名の場合は新しいテストで扱う）。
- RED: 38 件失敗。新しいテスト 43 件。
- PROVE: 最初の計画を通さない → 10 件失敗; 再計画を通さない → 7 件失敗; サニタイズで変わる ID を受け入れる → 9 件失敗; 題名を素の行で入れる → 12 件失敗; 要約を素の行で入れる → 再計画で 3 件、回答で 3 件失敗; 題名を検査せずに包む → 9 件失敗。ほかに 9 件の変異（警告の配送を待たない、重複を除かない、など）もすべて失敗した。

### 2026-12-26 第 15 波の出荷の判定: **GO**（1 タスク: 15.4）

- 審査: Codex は使えなかった（提供元のエラーページが返り、終了コード 1）。`sdd-reviewer`（同じ系統のモデル）が審査した。**別系統のモデルの審査は受けていない**。1 回目（`-ship-w15.md`）は REQUEST_CHANGES（MEDIUM 1 件、LOW 6 件）、修正の再審査（`-ship-w15-fix.md`）は APPROVE_WITH_NOTES（LOW 3 件）。
- 修正: 復号できない署名では SDK が別の例外を投げ、監査に `rejected` が残らなかった。形の合わない署名を空にして渡し、SDK に署名の不一致として拒ませる。RED 3 件、PROVE: 形の検査を外す → 3 件失敗; 署名の失敗を記録しない → 8 件失敗。
- 再審査の LOW 1 と LOW 2 も直した（署名のない要求は変えない。内容の壊れたメッセージでも例外を投げない）。RED 2 件。この 2 つのガードは再審査を受けていない。
- 検証: 最終のコードで `gate` の 7 段階を個別に実行し、緑（root 590 件・想定内の失敗 1、ai-core 6786 件・skipped 4、eval-suite 46 件・skipped 12、web 1787 件、`docs:check` 248 件。`test` はキャッシュなし）。`spec-refs.sh` の違反なし。
- コミット: `1528a2b`（台帳）、`f7f5083`（再開）。

後のタスクへ引き継ぐもの（第 15 波）:

- 15.4 → 20.4: `rejected` と `expired` の監査は `resumeSafetyRun` が書く。ルートが記録するのは、自分で拒む応答（判断の途中の未知・重複の ID、存在しない run）だけにする。両方で書くと二重になる。
- 15.4 → 20.4: `consumed` で拒まれた run は、レジストリに戻しても再開できない。

フォローアップ（LOW）:

- 同じステップの 2 つの呼び出しが同じ ID と同じ入力を持ち、先を承認し後を拒否すると、返信が拒否した承認の ID で記録される（変更前の台帳では正しく記録された）。直すには、台帳が承認と拒否を区別して持つ必要がある。
- 保持したメッセージの破損のうち、拒否した呼び出しの署名、`inputSchemaInput`、兄弟の呼び出しを指す要求、JSON にできない入力では、`rejected` が残らないか、正しく承認された兄弟の呼び出しが実行される。再開の前に自前で全件を検査すれば閉じる。

### 2026-12-26 第 15 波の実装（`/sdd-autopilot` の wave、15.4 の 1 タスク）

- 学習者の決定（第 14 波のチェックポイント）: 照合の不一致は投げずに返す。`approvalIdOf` の修正を 15.4 に含める（境界に `approval-ledger.ts` と `approval-ledger.test.ts` を加えた）。
- 実装: `resumeSafetyRun` は `resumed` / `rejected`（理由つき）/ `expired` を返す。不一致と失効は監査に記録し、何も実行・消費しない。判断がそろわない呼び出しだけは `PlatformError` を投げる。SDK が保持したメッセージの署名、承認要求、呼び出しの欠落を拒んだときは、run が `error` で終わり、監査に `rejected`（`signature-mismatch` / `request-not-found`）が残る。`approvalIdOf` は最後に消費した承認の ID を返す。
- 既存のテストの変更: 15.3 の「再開しない応答」のテストは、例外の期待を戻り値の期待に書き換えた（学習者の決定による契約の変更）。ほかの再開のテストは、戻り値から run を取り出すヘルパーを通すだけで、期待値は変えていない。
- RED: 38 件失敗（うち再開のテスト全体は、戻り値の形が変わるため）。SCAN: 変更前は関連 2 ファイルが緑。
- PROVE（control は 128 件成功）: 照合の結果を無視して再開する → 4 件失敗; `rejected` を記録しない → 5 件失敗; `expired` を記録しない → 1 件失敗; 失効を `rejected` で記録する → 1 件失敗; 不一致の判断を `pending` に書く → 4 件失敗; 1 件ずつ `consume` する → 1 件失敗; 署名の失敗を拒否として続ける → 1 件失敗; 署名の失敗を記録しない → 5 件失敗; `expired` を一致とする → 1 件失敗; 未知の応答を読み飛ばす → 2 件失敗; 2 回目の応答を読み飛ばす → 2 件失敗; 監査の書き込みの失敗を投げる → 1 件失敗; 重なった ID で最初の承認を返す → 2 件失敗。

### 2026-12-26 第 14 波の出荷の判定: **GO**（3 タスク: 15.3、19.2、22.2）

- 審査: Codex は使えなかった（提供元のエラーページが返り、終了コード 1）。`sdd-reviewer` がタスクごとに審査した（`-ship-w14-a.md`〜`-c.md`）。**3 タスクとも別系統のモデルの審査を受けていない**。15.3 と 19.2 は APPROVE_WITH_NOTES、22.2 は REQUEST_CHANGES（MEDIUM 2 件）。CRITICAL と HIGH はない。
- 22.2 の修正（`95238e5`）: `AI_RECORD=1` だと、ハーネスの実行がこのリポジトリにカセットを書き、2.9 に反する。要件ファイルを読む前、Docker を調べる前に拒否する。再審査（`-c-fix.md`）は APPROVE_WITH_NOTES で、指摘は閉じた。
- 修正の RED: 2 件失敗。PROVE: 拒否を外す → 1 件失敗; トークンの上限を 1e9 にする → 1 件失敗; 時間の上限を 1e9 にする → 1 件失敗。
- 検証: `gate` の 7 段階をすべて実行し、緑（`test` をほかの 6 段階と並行に実行した。root 590 件・想定内の失敗 1、ai-core 6772 件・skipped 4、eval-suite 46 件・skipped 12、web 1787 件、`docs:check` 248 件）。修正の後に走らせたテストは root だけで、ほかの 3 つは、変更がないので統合時（`d67bed8`）のキャッシュなしの結果を Turborepo が再利用した。`spec-refs.sh --base ee1ecd1` の違反なし。

学習者の判断を待つもの:

- 15.3（20.4 の前）: 1 つの run の中でツール呼び出しの ID が重なると、承認した返信が、先に拒否した承認の ID で記録される（審査役が再現した）。未承認の操作は実行されない。直す場所は `approval-ledger.ts` の `approvalIdOf` で、どの残りのタスクの境界にもない。
- 15.4 の開始時: 台帳の不一致を、投げるか（今の 15.3）、`rejected` として返すか（15.4 の文面）。
- 19.2（20.9 の前）: 計画の文言がサニタイズされずに保存・表示される。`runHelpdesk` で 1 回通すか、20.9 の境界に `web/app/api/helpdesk/tickets/[id]/route.ts` と `web/lib/server/helpdesk-json.ts` を加えるか。
- 19.2: 文書の題名とタスクの要約が、外部コンテンツの区切りの外で計画・再計画・回答のプロンプトに届く。包むか、例外として plan に書くか。
- 22.2: `max-sessions` の終了コードを 0 のままにするか、別の値にするか。
- 第 13 波から: 途中のエラーで終わったセッションを書き出すか。ほかの git リポジトリへの書き出しを許すか。Next.js 自身のスパンを送るか。

フォローアップ（MEDIUM）:

- 8.3: インジェクションの検査が `aci/tool-set.ts` で JSON にした文字列を読むので、改行で分かれた文言や抜粋の先頭の文言では警告が出ない（この波より前からある）。
- 22.2 → 22.3: コマンドをプロセスとして起動する自動検査がない。22.3 の `_Done when:_` に足した。

フォローアップ（LOW）は各報告にある。

### 2026-12-26 第 14 波の実装: **統合済み**（`/sdd-autopilot` の wave、15.3・19.2・22.2 の 3 タスク）

- 境界: 22.2 の worker は、ワークスペースの実装を手元の Docker に繋ぐ関数がなくて止まった。学習者の承認（2026-12-26）で `sandbox/docker/local.ts` と `local.test.ts` を境界に加えた。以下の RED と PROVE は worker の報告による。
- 15.3（`93132fc`）: 新しいテスト 30 件。RED: 27 件失敗（`resumeSafetyRun` がない）。PROVE: 入力を書き換えて再開する → 17 件失敗（書き換えが `execute` まで届く変異では 12 件）; 再開の前にも実行する → 19 件失敗; 拒否を `approved: true` で送る → 7 件失敗; 拒否で run を終える → 6 件失敗; `approved` / `denied` を記録しない → 6 件失敗; サニタイズしない → 1 件失敗。
- 19.2（`cc41b8c`）: 新しいテスト 16 件。RED: 13 件失敗。PROVE: `safety` を渡さない → 8 件失敗; `injection-warning` を流さない → 5 件失敗; `sanitizeText` を外す → 5 件失敗。
- 22.2（`5959179`）: 新しいテスト 61 件。RED: `./run.ts` がなく、組み立ての関数は 7 件失敗。PROVE: スキーマを通さない → 13 件失敗; 不正な引数で 0 → 24 件失敗; 既定のイメージ名を使う → 1 件失敗; 使えなくても 0 → 2 件失敗; 案内を出さない → 2 件失敗; 報告を出さない → 11 件失敗; `SIGINT` を登録しない → 3 件失敗; `SIGINT` で中断しない → 1 件失敗; `startTracing` を呼ばない → 2 件失敗。実プロセスでは、不正な引数、未知のオプション、Docker なしの 3 通りが理由か案内を出して 1 で終わった。
- 実 Docker、実モデル、`mise run` 越しの Ctrl-C は確かめていない。

後のタスクへ引き継ぐもの（第 14 波）:

- 15.3 → 15.4: 不一致で `rejected` / `expired` を監査に書いていない。未知や重複の ID は台帳の前に `recordDecision` が止める。壊れた署名は、run が `error` で終わるだけで監査に残らない。
- 15.3 → 15.5: 再開の区間は上限を初期値のまま使い、残り 0 でも始める。`pending.traceParent` を `withRunSpan` に渡していない。終了の要約は再開の区間だけ。`PendingRun` はトークンの内訳と `toolsCalled` を持たず、`pending-run.ts` は 15.5 の境界にない。
- 15.3 → 20.3、20.4、20.7: 再開のストリームは前のストリームの呼び出しへのツール結果で始まり、`messageId` がない。画面は止まったメッセージの続きとして読む。
- 19.2 → 20.9: `domain-stream.ts` の `createHelpdeskStreamer` は `injection-warning` を黙って落とす。
- 22.2 → 22.3: 起動は `node --env-file-if-exists=.env.local scripts/harness/run.ts`。Docker のある実端末で `mise run harness:run` の Ctrl-C を 1 回確かめる。

### 2026-12-24 第 13 波の出荷後の修正（ハーネスの 4 件と `model-routing`、学習者の指示）

- 学習者の指示: 17.10、17.6、16.5 の MEDIUM 4 件と 14.5 の MEDIUM 1 件を直して再審査する。
- 修正（`043fd1e`、`ececee8`）: 合格済みの機能ごとに別の clone で検証する（clone はすべて生成コードを動かす前に作る）。書き込めないエクスポート先は起動前に拒否する。合格のコミットの前に全機能の検証テストを正本に戻して改ざんを記録し、コマンドの `HOME` を外す。`writeFile` のファイルはコマンドの実行ユーザーの所有にする（1 回限りのサンドボックスは root のまま）。`model-routing` の全体、分類、回答にスパンを付ける。
- RED: 実装の前に 58 件失敗（多くは clone の置き場所を変えたテスト）。PROVE: 22 件の変異をすべて検出した。
- 実 Docker: 別の機能のテストが作ったファイルに頼る機能は合格から外れ、正しい実装は `all-passed` になる。変えられたテストと `HOME` の中身は履歴に入らない。`provider.container.test.ts` の 16 件はイメージがなく skip。
- 再審査: Codex は使えなかった。`sdd-reviewer`（同じ系統のモデル）が審査した。Docker とスパン（`-ship-w13-e-fix.md`）は APPROVE_WITH_NOTES。ハーネスの 1 回目（`-b-fix-r3.md`）は REQUEST_CHANGES: コミットから外した `/work/home` がプロジェクトの `home/` と重なり、正しい実装が書き出しから消えた。`HOME` を `/work/.home` に変えて、2 回目（`-b-fix-r4.md`）は APPROVE_WITH_NOTES。
- 検証: `mise run gate` が緑（root 536 件、ai-core 6717 件・skipped 4、eval-suite 46 件・skipped 12、web 1787 件）。その後に変えたのは specs と審査の記録だけ。
- イメージは作り直していない。Dockerfile のホームの指定も変えたが、実行時は環境変数 `HOME` が決める。
- フォローアップ（LOW）: git のフラグで隠した変更済みのテストが途中のコミットに入る（最後のコミットで直る）。clone の容量。`HOME` の下にコミットのない git リポジトリがあると機能のコミットが失敗する。検証用コンテナの有効期限と、`routeByDifficulty` の中断の 2 点にテストがない。

### 2026-12-24 第 13 波の出荷後の修正（22.1、学習者の判断）

- 学習者の判断: `context:compact` のメモは会話ログごとに分ける（審査 `-ship-w13-d.md` の MEDIUM を解消）。
- 実装（`ae78740`）: scope を会話の内容の SHA-256 から作る。同じ会話を次に実行すると前回のメモを読む。`local` / `live` でデータベースを使うときは、メモリが残ることを出力に書く。
- RED: 1 件失敗。PROVE（control は 52 件成功）: scope を固定に戻す → 1 件失敗（別のログのメモが読める）; 実行ごとに変える → 1 件失敗（同じログのメモが読めない）; 出力の説明を外す → 1 件失敗。素の Node での起動も確かめた（`mock`）。
- 検証: `mise run gate` が緑（root 536 件、ほかの件数は変わらない）。この変更は独立した審査を受けていない。
- 以前の scope（`context-compact`）で保存したメモは、もう読まれない。消してはいない。

### 2026-12-24 第 13 波の出荷後の修正（15.2、学習者の指示）

- 学習者の指示: 15.2 の MEDIUM 2 件を直して再審査する。
- 修正（`ecc77aa`）: 承認を発行する直前に、間に待ちを挟まず中断と cancel を確かめ、`aborted` で終える。承認を求めたステップが `stop` / `tool-calls` 以外の理由で終わったら、発行せずに `error` で終える（SDK が残りの呼び出しを実行しないため。破壊的な呼び出しだけのステップも同じ扱い）。cancel した run が `completed` と報告される LOW も解消した。plan のエラー処理に追記した。
- RED: 5 件失敗（終了理由 3 種、中断、cancel）。最初の再現テストを当て直すと、使える承認が残った回数が 40 回中 20 回から 0 回になった。
- PROVE（control は 48 件成功）: 13 件の変異をすべて検出した。確認を外す → 2 件失敗; reader だけ、または caller だけを見る → 各 1 件失敗; 確認を待ちの前に移す（2 通り）、確認の後に待つ → 各 2 件失敗; 要約をそのまま返す → 2 件失敗; 終了理由を見ない → 3 件失敗; `length` か `other` を許す → 各 1 件失敗; `stop` を許さない → 1 件失敗; `completed` で終える、エラーの部品を送らない → 各 3 件失敗。確認の位置の変異は、最初のテストでは検出できなかった（Node のストリームは `process.nextTick` で進むため、隙間に入らなかった）。run が自分のストリームを読み終えた時点を起点にして直した。
- 再審査: `sdd-reviewer`（同じ系統のモデル。`-ship-w13-a-fix.md`）が修正の差分だけを審査し、APPROVE_WITH_NOTES（LOW 3 件）。2 件はコメントと plan の言い回しで、直した。
- 検証: `mise run gate` が緑（root 535 件、ai-core 6697 件・skipped 4、eval-suite 46 件・skipped 12、web 1787 件、`docs:check` 248 件）。その後に変えたのはコメントと plan の文だけで、`src/safety` の 678 件と型検査を通し直した。`spec-refs.sh` の違反なし。
- 引き継ぎ（20.3）: `PendingRun` を保存する前に `request.signal` を確かめ、中断済みなら台帳の項目を失効させる。発行の直前に中断した run のストリームは、中断の印なしに普通に終わるので、`data-safety-run` で状態を伝える。

### 2026-12-24 第 13 波の出荷の判定: **GO**（5 タスク: 14.5、15.2、17.10、20.11、22.1）

- 審査: Codex は使えなかった（HTTP 525）。`sdd-reviewer` が 4 つの範囲に分けて審査した（`-ship-w13-a.md`〜`-d.md`）。**5 タスクとも別系統のモデルの審査を受けていない**。17.10 は HIGH 2 件で差し戻し、ほかに HIGH はない。
- 学習者の判断（2026-12-24）: 17.10 の HIGH 2 件を直して再審査する。終了前の検証は 2 つ目のコンテナで行う。
- 17.10 の HIGH（どちらも実 Docker で再現）: 最後のコミットの中身を確かめず、変えられた検証テストや進捗ログが書き出される。作業ディレクトリで合否を決めるので、実装のない書き出しでも `all-passed` になる。
- 修正（`d5b0361`）: 書き出す bundle を先にホストへ読み取り、検証のたびに新しく作るコンテナに clone する。生成コードを動かす前に正本と SHA-256 で比べ、合格済みの機能をそこで検証する。失敗した機能は `false` に戻し、理由を進捗ログの次の候補に書く。コミットはグローバル設定、属性、残ったインデックスとロックを使わない。
- 1 回目の修正は同じコンテナの中に clone したため、`/work` への絶対パスと親ディレクトリの `node_modules` を通して作業用のファイルに届いた。再審査（`-b-fix.md`）で HIGH が 1 件残り、2 つ目のコンテナに変えた。2 回目の再審査（`-b-fix-r2.md`）は APPROVE_WITH_NOTES。
- RED: 1 回目は 8 件失敗。2 回目は、テストを先に直して 40 件以上が失敗（ほとんどは bundle の確認に 2 つ目のワークスペースを使っていないため）。
- PROVE（`run-harness.test.ts`。control は git の外にコピーしたことによる 1 件だけ失敗）: 23 件の変異をすべて検出した。主なもの: 作業用のコンテナで確かめる; 正本と違う検証テストを走らせる; 照合しない; 照合の時間切れを合否とみなす; git の環境変数を渡さない; ロックを残す; clone の失敗を無視する; 32 MiB を超えても 1 回で書く; bundle を読み直して書き出す; 理由を書かない; 確認用のコンテナを破棄しない; 退行の後の bundle を確かめない。改ざんの記録、機能リストの書き戻し、書き出し直前の中断の 3 件は最初は検出できず、テストを直すか足した。
- 実 Docker: 台本モデルで `runHarness` を通し、フィルタ、フック、ロック、`.gitignore`、リンク、絶対パスの import、無視された `node_modules`、裏で動くプロセス、各時点の中断を確かめた。コンテナは残っていない。
- 検証: `mise run gate` が緑（キャッシュなし。root 535 件、ai-core 6691 件・skipped 4、eval-suite 46 件・skipped 12、web 1787 件、`docs:check` 248 件）。`spec-refs.sh --base ee1ecd1` の違反なし。境界の違反なし。
- 審査の副作用: 審査役が複製の中で `pnpm exec` を使い、チェックアウトの `node_modules` のリンク 454 本と起動スクリプト 128 個が一時ディレクトリを指した。`pnpm install --frozen-lockfile --offline --force` とリンクの張り直しで戻し、上の gate はその後に実行した。以後、審査役には `pnpm` を使わせない。

学習者の判断を待つもの:

- 22.1 のメモリの scope は、会話ログごとに分けると決まった（上の記録）。
- 17.10: 途中のモデルやワークスペースのエラー、2 つ目のコンテナの作成の失敗で、終わったセッションの成果が失われる。書き出すか。
- 17.10: プラットフォーム以外の git リポジトリへの書き出しを許すか（今は許す）。
- 20.11: Next.js 自身のスパンも送るか。`TRACE_RECORD_CONTENT=false` でも URL のクエリ文字列が属性に入る。

フォローアップ（MEDIUM）:

- 15.2: 再現した MEDIUM 2 件は、同じ日に直した（`ecc77aa`。上の記録）。
- 17.10、17.6、16.5、14.5 の次の 4 項目は、同じ日に直した（上の記録）。
- 17.10: 1 回の確認の中で全機能が 1 つの clone を共有する（別の機能のテストが作ったファイルで合格しうる。plan に制約として書いた）。書き込めないエクスポート先が最後まで分からない。
- 17.6: `markFeaturePassing` の `git add -A` が、未完成のファイルや変えられたテストを履歴に入れる。
- 16.5: `writeFile` のファイルが root 所有の 0644 になり、コンテナ内のコマンドが上書きできない。
- 14.5: `routeByDifficulty`（`workflows/model-tier.ts`）にスパンがなく、1 回の実行が 2 つのトレースになる。
- 22.1（同じ日に直した。`gate` の段 `check:cli-start` と、`createModelSummarizer(model, entry)`）: コマンドをプロセスとして起動する自動テストがない（`no-dynamic-eval` が `node:child_process` を禁じる）。要約の `num_ctx` を `createModelSummarizer` でなく CLI が渡している。

フォローアップ（LOW）: 17.10 は、コミットされた `eol=crlf` で正しい書き出しを退行とみなす。テストの clone の代役が実物より緩く、`runHarness` のコンテナテストがない。ほかは各報告にある。

### 2026-12-24 第 13 波の実装: **統合済み**（`/sdd-autopilot` の wave、14.5・15.2・17.10・20.11・22.1 の 5 タスク）

- 境界: 5 タスクとも、枝の変更ファイルは `tasks.md` の `_Boundary:_` に収まっている。以下の RED と PROVE は worker の報告による。
- 14.5（`5dfdf1a`）: RED: 13 件失敗。PROVE: プロンプトチェーンの `withSpan` を外す → 3 件失敗; 計画の段の `withSpan` を外す → 失敗; 無効時に `fn` を呼ばない → 123 件失敗。同期で例外を投げる worker は、関数の説明どおり失敗の結果になった（前は run ごと拒否）。
- 15.2（`6fc7a6e`）: RED: モジュールなし。PROVE: ツール数の検査を外す → 1 件失敗; `approval` を渡さない → 39 件失敗（結合の検査が先に `ConfigError` を出す。検査も外すと 16 件失敗）; `taint: false` → 3 件失敗; 発行を記録しない → 5 件失敗; 承認要求の部品を落とす → 4 件失敗; `mode` を渡さない → 1 件失敗; 別の `RunSafety` → 2 件失敗; サニタイズしない → 1 件失敗; issue ツールの欠落で例外 → 2 件失敗; `withRunSpan` を外す → 2 件失敗。
- 17.10（`7b4ca0f`）: RED: 65 件失敗。PROVE: `disabled` でも作る → 2 件失敗; `git init` を外す → 32 件失敗; 全項目が `true` でも続ける → 7 件失敗; 再検証を外す → 4 件失敗; 退行でも終了する → 1 件失敗; 書き出し前のコミットを外す → 7 件失敗; 上限を `>` にする → 3 件失敗; `remaining` を数えない → 4 件失敗; `autoDenied` を空にする → 1 件失敗; セッションごとに書き出す → 28 件失敗; 中断でも書き出す → 1 件失敗; `close` を呼ばない → 5 件失敗; セッションの `withRunSpan` を外す → 2 件失敗; traceparent を渡さない → 1 件失敗; Initializer の 2 回を 1 つで包む → 3 件失敗; 別の ID → 各 1 件失敗; `maxSessions` に 0 → 2 件失敗; 公開しない → 1 件失敗。
- 20.11（`89e0d90`）: RED: 8 件失敗。PROVE: `startTracing` を呼ばない → 8 件失敗; 毎回起動する → 3 件失敗; 無効時に有効の設定を渡す → 1 件失敗。`next build` が通り、起動したサーバーが疑似の収集先に送ることを確かめた。
- 22.1（`fe328e8`）: RED: モジュールなし。PROVE: 引数を検証しない → 13 件失敗; ログを検証しない → 8 件失敗; 終了コード 0 → 32 件失敗; 理由を出さない → 32 件失敗; `--memory` を無視する → 7 件失敗; DB を渡さない → 6 件失敗; 削減率の列を落とす → 1 件失敗; 重要な値を出さない → 3 件失敗; `startTracing` を呼ばない → 2 件失敗。
- 実際の Ollama と Langfuse では確かめていない。

後のタスクへ引き継ぐもの（第 13 波。worker の報告による）:

- 15.2 → 15.3〜15.5: 再開は `runSegment` に `initiallyTainted`、`traceParent`、残りの上限を渡して組む。`used*` は区間だけの値。`PendingRun` はトークンの合計しか持たない。
- 15.2 → 20.3、20.4: `runId` と `data-safety-run` はルートで足す。ストリームを包むなら cancel を伝える。`Math.random` を固定する fixture は、生成ごとに新しいゲートを使う。
- 17.10 → 22.2: エクスポート先の拒否、不正な上限、モデルやワークスペースのエラー、書き出しの失敗は reject になるので、CLI が捕まえて終了コード 1 にする。`DOCKER_HOST` が空だと `probeDockerEnvironment` が Rancher Desktop のソケットを見つけない。コンテナは最大 2 つ同時に動く。
- 22.1 → 22.3: `node --env-file-if-exists=.env.local scripts/context/compact-log.ts` で起動する。小さいログでは `--ratio` が要る。
- 20.11 → 後のテスト: `resetTracingStartForTesting` で起動の状態を戻す。

### 2026-12-24 第 12 波の出荷後の修正（14.4、学習者の判断）

- 学習者の判断: 停止理由が `error` の run はルートスパンもエラー状態にする。17.10 の各セッションは、外側の traceparent を渡した `withRunSpan` で包む。`withSpan` の説明に、属性へ本文を入れない注意を足す（下の判定の MEDIUM を解消）。
- 実装: 観測者がエラー文なしで状態を設定する。RED: 1 件失敗（`expected { code: +0 } to deeply equal { code: 2 }`）。PROVE: 状態を設定しない → 1 件失敗; 常に設定する → 5 件失敗; 状態にエラー文を入れる → 1 件失敗; エラー文を属性に入れる → 1 件失敗; エラー文をイベントに入れる → 1 件失敗。
- 再審査: Codex は再び HTTP 525 で使えず、前回と同じ `sdd-reviewer` が修正の差分だけを審査した（`-ship-w12-fix.md`）。APPROVE_WITH_NOTES（LOW 6 件）。このうちテストの弱さ、plan の C17 の記述、この記録の 3 件を直した。**14.4 は別系統のモデルの審査を受けていない**。
- 検証: 修正後の `mise run gate` が緑（ai-core 6522 件・skipped 4、ほかの件数は変わらない）。
- 学習者の判断（2026-12-24、17.10）: Initializer の各 run も個別の `withRunSpan` で包む（最大 2 回 run するので、同じ観測者だと 2 回目が 1 回目を上書きする）。トレースのセッション ID は `runHarness` が 1 つ作り、全区間で使う。承認ゲートの `runId` は変えない。run の繰り返しは `runInitializer` の中にあるため、17.10 の境界に `initializer.ts` と `initializer.test.ts` を加えた。
- フォローアップ（LOW）: `traceParent` の説明が再開だけを述べ、外側の run の中で使う場合に触れていない。

### 2026-12-24 第 12 波の出荷の判定: **GO**（1 タスク: 14.4）

- 検証: `mise run gate` が緑（件数は下の実装の記録のとおり。その後コードは変えていない）。`spec-refs.sh --base ee1ecd1` の違反なし。境界の違反なし。
- 審査: Codex は使えなかった（1 回目はマシンのスリープの後に応答が止まり、2 回目は接続先が HTTP 525）。代わりに `sdd-reviewer` が審査した（`-ship-w12.md`）。実装と同じ系統のモデルなので、別系統の審査は受けていない。裁定後 APPROVE_WITH_NOTES。
- フォローアップ（MEDIUM、14.5 の前）: `withSpan` の属性に独自のキーで本文を入れると、`recordContent: false` でも送信される。説明は名前についてしか注意していない。
- フォローアップ（LOW）:
  - 15.2 の前: `fn` がストリームを読み終えるまで待つ必要があることを、関数の説明に書く。
  - 15.5: 観測者は、作られた run のスパンが終わっていてもそこへ書くので、再開した区間に持ち越すと属性が失われる。
  - 中断と時間切れの `exception.type` が `20`、`23` になる（`DOMException` の番号が名前より優先される）。例外の記録自体が失敗すると、元のエラーが置き換わる。
  - テスト: 呼び出し元がトレース中で `traceParent` が読めない場合の検査がない（壊しても 22 件とも緑）。実際の中断と、観測者を共有する並行の run を直接は検査していない。未登録のときの観測者のテストに、常に真の検査が 1 つある。
- 学習者の判断を待つもの: `error` で終わった run のルートスパンをエラー状態にするか。17.10 の各セッションを `withSpan` と `withRunSpan` のどちらで包むか（`withRunSpan` は `withSpan` の子にならない。この規則は plan の C17 に書かれていない）。

### 2026-12-23 第 12 波の実装: **完了**（`/sdd-autopilot` の wave、14.4 の 1 タスク。`/sdd-impl`）

- 範囲: 依存がそろっている未完了のタスクは 14.4 だけ。残りはすべて 14.4 を直接か間接に待つ。
- 境界: `observability/span.ts`、`span.test.ts`、`index.ts`、`index.test.ts` に収まっている（`risk-triggers.sh` の該当なし）。
- RED: `span.test.ts` はモジュールなし、`index.test.ts` は 5 件失敗。
- PROVE（control は `src/observability` の 149 件成功。1 つずつ当てて戻した）: コンテキストを有効にしない → 6 件失敗（トレース ID の不一致）; 未登録で例外を投げる → 1 件失敗（`no provider`）; 例外を握りつぶす → 7 件失敗（`promise resolved "undefined" instead of rejecting`）; 例外を記録しない → 6 件失敗; `langfuse.session.id` を付けない → 3 件失敗; `traceParent` を無視する → 2 件失敗（トレース ID が変わる）; `fn` に `undefined` を渡す → 4 件失敗; 停止理由を属性にしない → 3 件失敗; `index.ts` から `withRunSpan` を外す → 1 件失敗。
- 計画にない変異も検出した: 観測者がアクティブなスパンに書く → 3 件失敗; 作られた run を覚えない → 1 件失敗; 作られた run だけを見る → 1 件失敗; 呼び出し元のトレースに入る → 1 件失敗; 停止後に元の親の traceparent を返す → 1 件失敗; スパンを終えない → 18 件失敗。
- 検証: `mise run gate` が緑（root 484 件、ai-core 6516 件・skipped 4（基準 6488 件 + 新規 28 件）、eval-suite 46 件・skipped 12、web 1776 件）。`spec-refs.sh --base ee1ecd1` の違反なし。
- 実際のトレース収集先（Langfuse）では確かめていない。

後のタスクへ引き継ぐもの（第 12 波）:

- 14.4 → 15.2、17.10: `withRunSpan` の `fn` は、ストリームを読み終えて run が確定するまで待つ Promise を返す。先に返すとスパンが終わり、後から書く属性が失われる。
- 14.4 → 17.10: 観測者は最も近い `withRunSpan` のスパンに書く。1 つのスパンの中で複数の run に渡すと、後の run が前の run の属性を上書きする。セッションごとに分けるなら、外側の traceparent を渡した `withRunSpan` で包む。

### 2026-12-23 第 11 波の再出荷の判定: **GO**（4 タスク: 9.4、11.6、14.7、21.1）

- 学習者の判断（2026-12-23）: 会話ログのツール結果を外部コンテンツとして扱う。回答のないターンには、生成した回答を履歴に入れる（plan の C4 と 11.6 に追記）。
- 修正（`f3d1bce`）: ログのツール結果（assistant のメッセージの中のものを含む）で taint を立てる。ログにある以前の要約も、ツール結果を置き換えた可能性があるので同じ扱いにした（学習者に示した範囲より広い）。未回答のターンはログの返信を渡してから回答させる。ルートの未知のフィールドを拒否する。偽の承認のテストは拒否を明示して検査する。
- RED: 9 件失敗。PROVE（control は 98 件成功）: 区切りの印だけで判定する → 5 件失敗; 先頭の要約を見ない → 1 件失敗（最初は検出できず、テストを足した）; `tool` のメッセージを見ない → 2 件失敗; 要約を見ない → 2 件失敗; assistant の中の結果を見ない → 1 件失敗; 生成した回答を捨てる → 5 件失敗; ログの返信を run に渡さない → 5 件失敗; エージェント自身のメモリの結果でも taint を立てる → 1 件失敗; role だけで回答済みとする → 1 件失敗; ルートの未知のフィールドを許す → 1 件失敗。
- 再審査（Codex、修正の差分だけ、2 回）: 1 回目（`-ship-w11-fix-codex.md`）は REQUEST_CHANGES。assistant の中のツール結果で終わるターンの扱いを直し、ログの `readNotes` / `recall` を例外にする提案は却下した。2 回目（`-fix-r2-codex.md`）は APPROVE。
- 検証: `mise run gate` が緑（root 484 件、ai-core 6488 件・skipped 4、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 248 件）。`spec-refs.sh --base ee1ecd1` の違反なし。境界の違反なし。1 回目の gate は、触っていない `safety/sanitize.test.ts` の時間の比の検査だけで落ちた（審査と並行に走らせた負荷による。単独の 2 回目で緑）。
- 学習者の判断を待つもの: `eval:accept` の移し先（21.2 と 21.7 の前）。素の Node で `@platform/ai-core/sandbox` を読み込めない点の対処（21.2 の前）。
- Ollama では確かめていない。

### 2026-12-23 第 11 波の出荷の判定: **NO-GO**（4 タスク: 9.4、11.6、14.7、21.1）

- 検証: 統合後の `mise run gate` は緑（件数は下の実装の記録のとおり）。`spec-refs.sh --base ee1ecd1` の違反なし。境界の違反なし。
- 審査（Codex、3 つの範囲に分けて並行）: `-ship-w11-b-codex.md`（9.4）と `-c-`（14.7、21.1）は APPROVE で指摘なし。`-a-`（11.6）は裁定後 REQUEST_CHANGES。
  - HIGH（11.6、`context/conversation.ts`）: 成立。会話ログのツール結果に `<external-content` の印がないと taint が立たず、その後の `writeNote` が拒否されない（一時テストで再現）。要件 4.8 はツール結果を外部コンテンツに含める。plan は会話ログの扱いを定めていないため、学習者の判断を待つ。
  - LOW（11.6）: ツール呼び出しだけで回答の文がないターンを回答済みと数え、生成した回答を履歴に入れない。どちらにするかは学習者の判断を待つ。
  - LOW（11.6）: 会話ログのルートの未知のフィールドを、拒否せずに捨てる。偽の承認のテストが例外をすべて握りつぶす。
- 11.6 は未完了のまま。ほかの 3 タスクに指摘はなく完了のままにするが、出荷は済んでいない。

### 2026-12-23 第 11 波の実装: **統合済み**（`/sdd-autopilot` の wave、9.4・11.6・14.7・21.1 の 4 タスク。11.6 は審査の指摘が残り未完了）

- 境界: 4 タスクとも、枝の変更ファイルは `tasks.md` の `_Boundary:_` に収まっている。以下の RED と PROVE は worker の報告による。
- **worker どうしの干渉**: 共有の scratchpad にあった 9.4 の `prove.py` を、11.6 の worker が自分のものと取り違えて実行し、9.4 の worktree に変異が一時的に入った。9.4 は差分を確認し、PROVE と gate を取り直した（下は取り直した結果）。以後、一時ファイルはタスクごとのサブディレクトリに置く。
- 9.4: ストリームのエラーでの確定（`9a5a1c8`）。RED: 16 件失敗。PROVE: `onStepError` を空にする → 15 件失敗; 直接の読み取りだけで確定する → 7 件失敗; サマリの `steps` を 0 にする → 4 件失敗; 確定済みの検査を外す → 20 件失敗; 元のエラーの文をサマリに入れる → 18 件失敗; エラーを握りつぶす → 17 件失敗; 中断の後のエラーで `error` にする → 8 件失敗（確定済みの検査と中断の優先の 2 か所を変えて当てた）。値のないエラー（`undefined`）が `completed` になる不具合も直した。
- 11.6: `runConversation`、`compactLogArgsSchema`、`conversationLogSchema`、`context` の公開 API（`7df24a0`）。RED: モジュールなし、`index.test.ts` は 17 件失敗。PROVE: ターンの間で圧縮しない → 8 件失敗; `short-term` だけにする → 7 件失敗; 承認ゲートを渡さない → 10 件失敗; `failed` の記録を捨てる → 2 件失敗; 件数で切り詰める → 組のテストが失敗; `ratio` の上限を外す → 2 件失敗; `memory` を任意の文字列にする → 5 件失敗; 要素を検証しない → 7 件失敗（役割のない要素は組の検査も拒否するので、両方を外して確かめた）; `compactMessages` を公開しない → 失敗。
- 14.7: 名前とリンクの除去（`78a152b`）。RED: 39 件失敗。PROVE: スパン名をそのまま渡す → 2 件失敗; イベント名をそのまま渡す → 4 件失敗; 属性のないイベントをそのまま返す → 2 件失敗; リンクをそのまま渡す → 33 件失敗; リンクの本文を残す → 16 件失敗; 記録しないとき名前の除去を飛ばす → 3 件失敗; リンクごと落とす → 34 件失敗; 元の属性を書き換える → 1 件失敗。
- 21.1: `src/` の型検査とテスト、`tasks/manifest.json`（`{}`）、`baselines/capability-history.json`（`4030f59`）。`_Prove:_` は none。一時ファイルで、変更前は `src/` の型エラーと失敗するテストを見逃し、変更後は両方を検出することを確かめた。`package.json` は変更不要だった。
- 検証: 統合後の `mise run gate` が緑（root 484 件、ai-core 6477 件・skipped 4（基準 6307 件 + 新規 170 件）、eval-suite 46 件・skipped 12、web 1776 件）。`spec-refs.sh --base ee1ecd1` の違反なし。

後のタスクへ引き継ぐもの（第 11 波。worker の報告で、コーディネーターは再現していない）:

- 9.4 → 15.2: `guarded.abortSignal` を渡し、ストリームを最後まで読む。
- 11.6 → 22.1: 会話用の `mock` のシナリオがない（`fixtures/scenarios` は 22.1 の境界の外）。`createModelSummarizer` は `num_ctx` を送らないので、`local` では長い要約の入力が切り詰められうる。
- 21.1 → 21.7: 素の Node は `ai-core` の拡張子なしの import を解決できない。`scripts/seed-samples.ts` のフックが各 CLI に要る。
- 21.1 → 21.2、21.7、22.2: `@platform/ai-core/testing`（`vitest` を import する）と `@platform/ai-core/sandbox`（`sandbox/mock.ts` が属性なしで JSON を import する）は、フックがあっても素の Node で失敗する。ハーネスの課題を CLI で動かす前に対処を決める。
- 21.1 → 21.7、22.3: `pnpm --filter ... exec` は `packages/eval-suite` で動くので、ルートからの相対パスがずれる。

### 2026-12-23 第 10 波の出荷の判定: **GO**（3 タスク: 11.5、14.6、18.8）

- 検証: 統合後の `mise run gate` が緑（root 484 件、ai-core 6307 件・skipped 4（基準 6234 件 + 新規 73 件）、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 248 件）。`spec-refs.sh --base ee1ecd1` の違反なし。境界の違反なし。
- 審査（Codex、3 つの範囲に分けて並行）: `-ship-w10-a-codex.md`（11.5）、`-b-`（14.6）、`-c-`（18.8）は、どれも裁定後 APPROVE_WITH_NOTES。MEDIUM 6 件は成立し、5 件を LOW に下げた（理由は各報告の Adjudication）。残る MEDIUM は 14.1 のプロセッサがスパン名・イベント名・リンクの属性を除去しない点で、第 3 波からのフォローアップ。
- フォローアップ（LOW）: 14.6 の、自由文を入れた `Error.name` が残る点。18.8 に関わる、`runEvalSuite` が課題の ID・件数と Trial の形をスキーマと同じには検査しない点、レポートの集計と Trial の整合を検査しない点。
- 学習者の判断（2026-12-23）:
  - `GuardedAgent.done` の不具合を直す 9.4 を足した（15.2 の前）。プロバイダのストリーム自体がエラーになると、`agent.stream()` を直接読んでも `createAgentUIStream` でも、`done` と `onRunEnd` が期限切れか中断まで来ない（出荷済みのコード。一時テストで再現）。`done` を待つ既存のコードは `generate()` を使うので影響しない。
  - plan の C4 の `deps` に `onRecord` と `signal` を書いた。
  - 残っていた MEDIUM（スパン名・イベント名・リンクの属性）は、第 10 波を承認する前に扱いを決めた。直すタスク 14.7 を 14.4 の前に足した（plan の C17 に追記）。コードはまだ直していない。
- 学習者の判断を待つもの: `eval:accept` の移し先。引数に領域の指定がなく、候補にはグレーダーがない。21.2 と 21.7 の前に決める。
- 実際のトレース収集先、Ollama では確かめていない。

### 2026-12-23 第 10 波の実装: **完了**（`/sdd-autopilot` の wave、11.5・14.6・18.8 の 3 タスク）

- 境界: 3 タスクとも `tasks.md` の `_Boundary:_` に収まっている（枝ごとの変更ファイルを確認）。以下の RED と PROVE は worker の報告による。
- 11.5: `createAgentMemory`（`91e75fc`）。RED: モジュールなし。PROVE: `state` に `semantic` のツールを含める → 5 件失敗; 常に全ツールを返す → 6 件失敗; `embedding` の検査を外す → 1 件失敗; `prepareStep` を返さない → 9 件失敗; ノートをメッセージに埋め込みストアに書かない → 2 件失敗。
- 14.6: エラー文の除去（`a0f2d27`）。RED: 10 件失敗。PROVE: status の文を落とさない → 3 件失敗; `exception.message` を落とさない → 6 件失敗; `exception.stacktrace` を落とさない → 5 件失敗; 例外イベントごと落とす → 4 件失敗; `recordContent: true` でも落とす → 18 件失敗。
- 18.8: スキーマと `evals` の公開 API（`5604a78`、`3a68c0b`）。RED: 27 件失敗。PROVE: `--count` と `--trials` に 0 を許す → 2 件失敗; manifest の値を任意の文字列にする → 失敗; `shouldAct` の必須を外す → 3 件失敗。公開の欠落は 21 の型検査が検出する。

後のタスクへ引き継ぐもの（第 10 波）:

- 11.5 → 11.6: `context/index.ts` は `createAgentMemory`、`MEMORY_KINDS`、型を再公開する。`compactLogArgsSchema` の `memory` の語彙は `MEMORY_KINDS` を使う。
- 11.5 → 11.6、15.2: write のツールは承認ゲートと `bind` が要る。`prepareStep` と `signal` は生成時に固定される。
- 14.6 → 14.4: スパン名に自由文を入れない。`span.recordException(error)` は、`error.code` があればそれを種類にする。
- 18.8 → 21.2: 課題の ID は kebab-case にする。`runEvalSuite` は ID の形を検査しない。
- 18.8 → 21.7: 読み込みは `parseManifest`、`parseCandidateFile`、`parseReportFile`、`parseHistory` を使う（`manifestSchema` だけでは重複キーがわからない）。合成は `synthesizeEvalTasksWithReport` に `evalCandidateSchema` を渡し、`buildCandidateFile` で ID の重複を直す。レポートのファイルは `{ report, trials }` で、Trial を必ず書く。ツールの入力は認証情報を含みうるので書かない。
- 18.8 → 21.7: `EVAL_TRIALS` には上限がないが、実行器は 100 を超えると拒否する。`accept` は既存の課題との ID の衝突も検査する。

### 2026-12-23 第 9 波の出荷の判定: **GO**（5 タスク: 10.4、14.3、16.7、17.8、18.3）

- 検証: 統合後の `mise run gate` が緑（root 484 件、ai-core 6234 件・skipped 4、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 248 件）。`spec-refs.sh --base ee1ecd1` の違反なし。境界の違反なし。
- 審査（Codex、4 つの範囲に分けて並行）: `-ship-w9-a-codex.md`（10.4）、`-b-`（17.8）、`-c-`（16.7、18.3）は裁定後 APPROVE_WITH_NOTES、`-d-`（14.3）は APPROVE。
  - HIGH（17.8）: 退行の検証はセッションの開始時だけなので、最後のセッションが壊した機能も合格のまま報告される。17.8 は要件 2.2 のとおりで、問題が出るのは 17.10 から。学習者の判断で、17.10 が終了前に再検証する（plan と 17.10 に追記）。
- 学習者の判断（2026-12-23）: 要件 5.4 の「本文」にエラー文を含める。`recordContent: false` で落とす 14.6 を足した（14.4 の前）。
- フォローアップ（LOW）: 10.4 の、ツール呼び出しと結果の間にある provider の `custom` メッセージも要約される点。18.3 の、Transcript の入れ子の入力を読み手が書き換えられる点と、自動拒否された呼び出しのテスト（記録されることは一時テストで確かめた）。第 8 波の LOW のうち 10.3（`onRecord` の複製）と 25.1（`require` の走査）は直した。17.7 の重複キーは残る。
- E2B と Docker の実機、実際のトレース収集先では確かめていない。

### 2026-12-23 第 9 波の実装: **完了**（`/sdd-autopilot` の wave、10.4・14.3・16.7・17.8・18.3 の 5 タスク）

- 境界: 5 タスクとも `tasks.md` の `_Boundary:_` に収まっている（枝ごとの変更ファイルを確認）。以下の RED と PROVE は worker の報告による。
- 10.4: 同じターンの古いやり取りの要約（`a4a59f3`）。RED: 19 件失敗。PROVE: 今までの分割だけを使う → 22 件失敗; 発言も要約に入れる → 16 件失敗; やり取りの途中で切る → 19 件失敗; 2 回目の入力から前の要約を落とす → 6 件失敗; `keepRecentExchanges` を無視する → 29 件失敗。既存のテスト 2 件は、新しい規則に合わせて `keepRecentExchanges` を 1 から 2 にした。
- 14.3: 送信の失敗の警告と、再開後のスパン（`fe045e2`）。RED: 8 件失敗（親子のスパン、LLM の属性、本文の除去、停止時の送信は 14.1 と 14.2 で実装済みで、最初から緑）。PROVE: コンテキストマネージャーを登録しない → 2 件失敗; 入力トークン数を落とす → 1 件失敗; 本文の除去を `invoke_agent` の子孫に限る → 2 件失敗; 失敗をそのまま渡す → 8 件失敗; 失敗のたびに警告する → 2 件失敗; 停止で送らない → 17 件失敗（明示的な `forceFlush` はないので、`provider.shutdown()` を外して当てた）。
- 16.7: E2B の外向き通信の遮断（`d8f1c95`）。RED: 7 件失敗。PROVE: `allowInternetAccess` を渡さない → 2 件失敗。
- 17.8: `runWorkerSession`（`cf18ead`）。RED: スタブに対して 35 件失敗。PROVE: 退行の検証を run の後にする → 3 件失敗; 戻さずに記録だけする → 2 件失敗; 記録を外す → 1 件失敗; `git log` を読ませない → 3 件失敗; 1 つだけ選ぶ指示を外す → 1 件失敗; 後の比較を外す → 2 件失敗; 既定の runtime を渡す → 1 件失敗; `interactive: true` → 1 件失敗。
- 18.3: `createTranscriptObserver`（`73d52ed`）。RED: モジュールなし。PROVE: 2 ステップ目以降を捨てる → 5 件失敗; 名前だけを記録する → 14 件失敗; 区分を記録しない → 14 件失敗; `usage` を 0 にする → 5 件失敗。

後のタスクへ引き継ぐもの（第 9 波）:

- 17.8 → 17.10: `runWorkerSession({ session, featureList, scripts, progressLog, model, limits, verifyTimeoutMs, gate, clock, signal, providerOptions?, observers? })` は `{ regressed, completed, run, autoDenied }` を返す。`progressLog.beginSession()` と `recordAutoDenied` はこの関数が呼ぶ。`run` が `undefined` なら、残りの機能がなくエージェントを動かしていない。上限での停止は正常終了で、中断、モデルのエラー、ワークスペースのエラーは reject する。
- 17.8 → 17.10: コミットするのは `markFeaturePassing` の成功時だけ。書き出しの前のコミットは `feature_list.json`、`progress.md`、`tests` に限る（`git add -A` は未完成の実装も入れる）。
- 10.4 → 11.5: 前の要約だけを書き直さない規則は `compactMessages` に移した。ターン間の適用でも、直前のターンのツールのやり取りが要約されることがある。残す部分だけで閾値を超えると、以後の毎ステップで要約を呼ぶ。
- 10.4 → 21.4: 同じターンを圧縮すると、`mock` のシナリオの `stepIndex` は小さくなる。
- 14.3 → 15 系、20.11: `handle.telemetry()` は SDK の `TelemetryOptions` を返し、`createGuardedAgent` の `telemetry`（`{ functionId, recordContent }`）にはそのまま渡せない。送信先が応答しないと、`shutdown()` は送信の時間切れまで待つ。
- 18.3 → 18.8、21.2: 公開するのは `createTranscriptObserver` と `TranscriptRecord`。エラー、中断、時間切れで終わった run の途中のステップは記録に入らない。複数のエージェントの課題では、run ごとに観測者を作る。
- 16.7: E2B の既定のテンプレートに pandas、matplotlib、openpyxl、xlrd が入っているかは確かめていない。

### 2026-12-22 第 8 波の再出荷の判定: **GO**（6 タスク: 9.3、10.3、13.5、17.7、17.11、25.1）

- 検証: `mise run gate` が緑（root 484 件、ai-core 6128 件・skipped 4、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 247 件）。`spec-refs.sh --base ee1ecd1` の違反なし。境界の違反なし。1 回目の gate は、触っていない `safety/sanitize.test.ts` の時間の比の検査だけで落ちた（負荷による。2 回目で緑）。
- 修正: `0db649c`（17.11、書き戻しの絶対パス）、`d55d6cc`（17.7、実装前に成功するテストの拒否）。
- 再審査（`-ship-w8-fix-codex.md`）: 判定は REQUEST_CHANGES。元の HIGH は解消した。新しい HIGH（最初は失敗し、残した状態で次に成功するテスト）は、提案された修正（ワークスペースの復元）でも、検証を 2 回呼べば同じように成功することを確かめたので、MEDIUM に下げて制約として plan に書いた。
- フォローアップ（LOW）: 10.3 の `onRecord` に渡すメッセージの複製（10.4 で直せる）、25.1 の走査への `require` の追加、17.7 の最初の機能リストの重複キーの拒否。
- E2B と Docker の実機、GitHub の実際の接続では確かめていない。

### 2026-12-22 第 8 波の審査の指摘の修正（17.7）と、17.2 の不具合の修正（17.11）

- 方針は学習者が承認した。17.7 は実装前に成功する検証テストを不備として扱う。17.11 を足して第 8 波で直す。10.4（1 つの質問の長いツールループの要約、11.5 の前）と 16.7（E2B の外向き通信の遮断）を足した。
- 17.7: 受け入れる前に、正本にした各テストをワークスペースで 1 回実行し、成功したものを `passes-unimplemented` として同じ 1 回の再生成の対象にする。`runInitializer` に `verifyTimeoutMs` が増えた（17.10 が渡す）。RED: 6 件失敗。PROVE: テストの実行結果を見ずに受け入れる → 2 件失敗; 再生成せずに失敗を返す → 2 件失敗; テストの間の中断の検査を外す → 1 件失敗。
- 17.11: 正本の書き戻しを `/work/` の絶対パスにした。RED: 25 件失敗（スタブに Docker と同じ拒否を入れた）。PROVE: 相対パスで読む → 12 件失敗; 相対パスで書く → 26 件失敗。
- 残る制約: import に失敗して落ちるだけの、assert のないテストは、実装前には失敗し、ファイルを作ると成功する。Docker の実機では確かめていない（Docker が起動していない）。

### 2026-12-22 第 8 波の出荷の判定: **NO-GO**（5 タスク: 9.3、10.3、13.5、17.7、25.1）

- 検証: `mise run gate` は緑（root 484 件、ai-core 6122 件・skipped 4、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 247 件）。`spec-refs.sh --base ee1ecd1` の違反なし。境界の違反なし。
- 審査（Codex、2 つの範囲に分けて並行）: `-ship-w8-a-codex.md`（9.3、10.3、13.5、25.1）は裁定後 APPROVE_WITH_NOTES、`-ship-w8-b-codex.md`（17.7）は REQUEST_CHANGES。
  - HIGH（17.7、`harness/initializer.ts`）: 成立。中身のない検証テストを正本として受け入れるので、`node --test` が 0 で終わり、未実装の機能が合格になる。plan は最初のセッションの前にテストを実行すると定めていないため、直し方は学習者の判断を待つ。
  - LOW（10.3）: `onRecord` が受け取るメッセージの中身を書き換えると、送信するメッセージと入力も変わる。
  - LOW（25.1）: 走査は `require("ai")` を見つけない（今のソースにはない）。
  - LOW（17.7）: 最初の機能リストの重複キーを拒否しない（ホストの正本で上書きするので残らない）。
- 17.7 を未完了に戻した。ほかの 4 タスクに HIGH はなく完了のままにするが、出荷は済んでいない。

### 2026-12-22 第 8 波の実装: **完了**（`/sdd-autopilot` の wave、9.3・10.3・13.5・17.7・25.1 の 5 タスク）

- 境界: 5 タスクとも `tasks.md` の `_Boundary:_` に収まっている（枝ごとの変更ファイルを確認）。
- 9.3: `GuardedAgent.onError` が、存在しないツール名と不正な入力のエラーでは確定せず、固定文を返す（`8db2cb7`）。RED: 13 件失敗（`steps: 0, stopReason: "error"`）。PROVE: 名前のエラーでも確定する → 7 件失敗; 入力のエラーでも確定する → 5 件失敗; 元のエラーの文をそのまま返す → 6 件失敗; すべてのエラーで確定しない → 9 件失敗。worker の gate は 1 回目が負荷による `safety/sanitize.test.ts` の時間の検査で exit 1、2 回目で exit 0。
- 10.3: `createCompactionStep`、`composePrepareSteps`（`01976b0`）。plan の引数に `keepRecentExchanges`（既定 4）と `signal` を足した。RED: モジュールなし。PROVE: 要約せず元のメッセージを返す → 9 件失敗; `failed` を `onRecord` に渡さない → 4 件失敗; 後の関数が元のメッセージを受け取る → 1 件失敗; `activeTools` を落とす → 4 件失敗; `createGuardedAgent` に `prepareStep` を渡さない → 3 件失敗。
- 13.5: MCP の呼び出しを `runIrreversible` で包み、内側の時間の上限と中断を外した（`c4e8122`、`22f381f`）。RED: 6 件失敗。PROVE: `runIrreversible` で包まない → 8 件失敗; 内側に外側の中断シグナルを渡す → 6 件失敗; 始める前の中断の検査を外す → 2 件失敗（境界外の `aci/define-tool.ts` に一時的に掛けて戻した）。実行中の中断で待つのをやめることを検査していた 13.4 のテスト 1 件は、このタスクで逆にする挙動なので外した。
- 17.7: `runInitializer`、`INITIALIZER_PROMPT`、`WORKER_PROMPT`（`a0b9c0e`）。RED: スタブに対して 39 件失敗。PROVE: `progress.md` の存在を確かめない → 8 件失敗; `passes` の強制をやめる → 1 件失敗（強制の本体は境界外の `parseFeatureList` なので、呼び出し側で打ち消した）; 正本を記録しない → 2 件失敗; 再生成を 0 回にする → 18 件失敗; 2 回目の失敗でも成功を返す → 17 件失敗。
- 25.1: 外部コンテンツの宣言の網羅テスト（`5588cd9`）。テストだけのタスクで RED はない。PROVE: `web-search` の宣言を外す → 該当の行が失敗; ハーネスの `readFile` に `file-content` を宣言する → 該当の行が失敗; 列挙を固定の配列にする → 新しいツールを足しても本体の検査は緑のままで、「足したツールを数える」検査が失敗（計 12 件）。変異なしでツールを足す → 新しいファイル、既存のファイルとも失敗。
- 検証: 統合後の `mise run gate` が緑（root 484 件、ai-core 6122 件・skipped 4（基準 5980 件 + 新規 142 件）、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 247 件）。`spec-refs.sh --base ee1ecd1` の違反なし。

後のタスクへ引き継ぐもの（第 8 波）:

- **17.2（出荷済み）の不具合、未修正**: `harness/verification-scripts.ts` の `restore` は相対パス `tests/<id>.test.mjs` を渡すが、Docker のワークスペースは `/work/` で始まらないパスを拒否する。実際の Docker では書き戻しが必ず失敗し、`verifyFeature` と `markFeaturePassing` が `VerificationScriptError` になる。疑似ワークスペースは相対パスも受け付けるのでテストで検出できない。17.8 の前に直す。
- **10.2 / 10.3**: 1 つの質問の長いツールループは圧縮されない。1.1 の「閾値を超えた時」を満たさない場合が残る。
- **E2B の外向き通信**: `apps/web/lib/server/platform.ts` は `allowInternetAccess` を渡さず、既定の許可のまま。`runPython` の説明は「接続できない」としている。`tech.md` は M4 で再検討すると定めるが、担当のタスクがない。
- 25.1: リサーチのサブエージェントの 3 ツールは、arXiv の要旨から作った要約を区切りなしで Supervisor に返し、taint も立てない（Supervisor は読み取り専用の 3 ツールしか持たない）。`readNotes` と `recall` も宣言していない。どちらも理由を表に書いた。
- 17.7 → 17.10: `runInitializer({ requirements, session, model, limits, gate, clock, signal, providerOptions?, observers? })` は `initialized`（`featureList`、`scripts`、`runs`）か `initializer-failed`（`problems`、`runs`）を返す。中断は `signal.reason` で reject するので、`aborted` への変換は 17.10 が行う。`git init` と最初のコミットはしない（コミットがないと `git bundle create` が失敗する）。
- 17.7 → 17.8: `WORKER_PROMPT` は、機能リスト・進捗ログ・git の履歴が依頼に含まれる前提。
- 10.3 → 11.5: run の時間切れでも要約器を止めるには、呼び出し側が `signal` を合成して渡す。閾値はメッセージだけを数え、指示とツールの定義は含まない。
- 9.3 → 14.3、18.3: 失敗した呼び出しを含むステップも `onStepEnd` に届く。その `input` は生の文字列のことがあり、`toolsCalled` にはモデルが作った名前が入る。承認済みの呼び出しが再検証で失敗したときは、SDK がエラーを文字列にするため、今も `error` で早く確定する。
- 13.5: 応答しないサーバーは run を待たせ続ける（同じ集合の後のツール呼び出しも待つ）。

### 2026-12-22 第 7 波の再出荷の判定: **GO**（3 タスク: 9.2、13.1、13.3）

- 検証: `mise run gate` が緑（root 484 件、ai-core 5980 件・skipped 4、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 247 件）。`spec-refs.sh --base afe4046` の違反なし。境界は広げた後のものに収まっている。gate は Codex と同時に走らせた 2 回、触っていない `safety/sanitize.test.ts` の時間の比の検査（4 倍の入力で 9 倍までの時間を期待）だけで落ち、単独では 2 回とも緑だった。
- 修正: `dd0b716`（リンクの拒否と書く前の照合）、`packages/ai-core/src/`（`runIrreversible`）。
- 追跡表: 1.1、4.1、4.3、4.7、4.11、4.15、5.1 の Test と Commit を記入した。
- 再審査は 2 回（`-ship-w7-fix-codex.md`、`-ship-w7-fix-r2-codex.md`）。最後の判定は REJECT で、残る HIGH は差し替えの競合だけ。学習者が制約として受け入れた: `writeFile` の新規作成は差し替え先に空のファイルを残し、`deleteFile` は差し替え先の同名のファイルを消すことがある。plan の C11 とコードのコメントに書いた。
- 審査で見つかった 13.4 の同じ種類の問題（作成中の時間切れ）は、学習者の判断で新しいタスク 13.5 にし、15.2 の前に置いた。

### 2026-12-22 第 7 波の審査の指摘の修正（13.1、13.3）

- 方針は学習者が承認した。13.3 の境界に `aci/define-tool.ts` とそのテストを加えた。MEDIUM は新しいタスク 9.3 にし、14.3 と 18.3 の前に置いた。plan の C11 の戻り値を `SentReply` に直した。
- 13.1: `writeFile` と `deleteFile` が、許可ルートより下でリンクを通るパスを拒否し、実際のパスを案内する。ファイル、途中のディレクトリ、ルートへ戻るリンク、リンク先での新規作成を拒否し、ルート自体の別名は受け付ける。MCP のファイルサーバーも同じ操作を使うので同じ扱いになる。RED: 4 件失敗。PROVE: 検査の呼び出しを外す（上書き → 3 件失敗、新規作成 → 1 件失敗、削除 → 3 件失敗）; ルートより上のリンクも拒否 → 1 件失敗。
- 13.3: `runIrreversible(context, work)` を足し、送信を包んだ。始める前に止まっていれば送らず、始めた後は時間切れや停止でも結果を待って返す。RED: 6 件失敗。PROVE: 始めた後も時間切れにする → 6 件失敗; 始める前の中断の検査を外す → 4 件失敗; 送信を `runIrreversible` で包まない → 5 件失敗。
- 1 回目の再審査（`.sdd/reviews/004-harness-evals-safety-ship-w7-fix-codex.md`）の指摘: リンクの検査と変更の間にディレクトリを差し替えられる。再現したので、`writeFile` は開いたファイルを検査済みのパスと照合してから中身を変える（`harness/export.ts` と同じ形）。RED: 2 件失敗。PROVE: 照合を外す → 2 件失敗; `truncate` を外す → 2 件失敗。
- 残る制約: `deleteFile` には同じ手段が Node になく、検査と `unlink` の間に別のプロセスがディレクトリをリンクに差し替えると気付かない（ファイルのツールはリンクの作成もディレクトリの移動もできない）。
- 残る制約: 始めた送信が終わらないと、ツールの呼び出しも終わらない（実行サマリは run の時間の上限で確定する）。GitHub の issue 作成（13.4）は `runIrreversible` を使っておらず、作成中の時間切れでは同じずれが起こりうる。

### 2026-12-22 第 7 波の出荷の判定: **NO-GO**（3 タスク: 9.2、13.1、13.3）

- 検証: `mise run gate` は緑（root 484 件、ai-core 5962 件・skipped 4、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 247 件）。`spec-refs.sh --base afe4046` の違反なし。境界の違反なし。
- 審査（Codex、`.sdd/reviews/004-harness-evals-safety-ship-w7-codex.md`）: REQUEST_CHANGES。指摘は一時的なテストで再現した（テストは削除済み）。
  - HIGH（13.1、`files/operations.ts`）: 成立。`alias.txt -> actual.txt` の symlink に `writeFile` と `deleteFile` を呼ぶと、承認画面に出る引数は `alias.txt` のまま、`actual.txt` が上書き・削除される。
  - HIGH（13.3、`helpdesk/reply-tool.ts`）: 成立。`mailbox.send` の開始後に時間切れになると、ツールは `timeout`（「入力を小さくして再試行するか…」）を返し、その後で送信の記録が 1 行できる。
  - MEDIUM（9.2、`agents/guarded-agent.ts`）: 成立。以前からの不具合。UI ストリームで存在しないツール名を 1 回呼ぶと、モデルは 2 回呼ばれるのに `steps: 0`、`stopReason: "error"`、`onStepEnd` は 0 回。
  - LOW（plan の C11 の戻り値の型が `MailboxEntry` のまま）: 成立。
- 13.1 と 13.3 を未完了に戻した。コードは統合済みのまま残し、修正の方針は学習者の判断を待つ。9.2 に HIGH はなく完了のままにするが、出荷は済んでいない。追跡表は出荷のときに記入する。

### 2026-12-22 第 7 波の実装: **完了**（`/sdd-autopilot` の wave、9.2・13.1・13.3 の 3 タスク）

- 境界: 3 タスクとも `tasks.md` の `_Boundary:_` に収まっている（枝ごとの変更ファイルを確認）。
- 9.2: `createGuardedAgent` の `prepareStep`、`telemetry: { functionId, recordContent }`、各ステップの `RunObserver.onStepEnd`、`StepView`・`StepToolCall`・`TelemetrySettings` の公開（`01d98f9`）。RED: 82 件中 16 件失敗と `tsc` のエラー。PROVE: `prepareStep` を渡さない → 4 件失敗; `recordInputs` を常に `true` → 2 件失敗; 未指定でも `telemetry: { isEnabled: true }` → 1 件失敗; `onStepEnd` を最後だけ → 11 件失敗; 区分を常に `read-only` → 6 件失敗; `StepView` を `index.ts` から外す → `tsc` が TS2305。
- 13.1: 読み取り 4 ツールの `externalContent: "file-content"`、`writeFile` と `deleteFile` の説明文の更新（`7634b68`）。RED: 7 件失敗。ゲート付きの登録と承認停止は 8.2 と 9.1 で成り立っていたため RED でも緑で、変異で証明した。PROVE: `deleteFile` を `read-only` → 6 件失敗; `readFile` の宣言を外す → 3 件失敗; 方針を常に `"not-applicable"` → 3 件失敗（`ENOENT`、ファイルが消える。境界外の `safety/approval-gate.ts` に一時的に掛けて戻した）; 旧文を残す → 2 ツールとも説明文の検査が失敗。worker の gate は 1 回目が負荷（load average 51）による `safety/sanitize.test.ts` の時間の検査で exit 1、2 回目で exit 0。
- 13.3: `createSendHelpdeskReplyTool`、`createReadTicketTool` と `helpdesk/index.ts` の公開（`603067f`）。RED: `./reply-tool` がなく import で失敗、公開の検査も失敗。PROVE: 区分を `write` → 5 件失敗; `outboundTextFields` を外す → 4 件失敗; 承認 ID がなくても送る → 3 件失敗（`send` が文字列を求めるため `approvalId ?? "unapproved"` で代用）; `approvalId` に空文字 → 2 件失敗; `externalContent` を外す → 2 件失敗; 公開を外す → `index.test.ts` が失敗。
- 検証: 統合後の `mise run gate` が緑（root 484 件、ai-core 5962 件・skipped 4（基準 5878 件 + 新規 84 件）、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 通過）。`spec-refs.sh --base afe4046` の違反なし。

後のタスクへ引き継ぐもの（第 7 波）:

- 9.2（以前からの不具合、未修正）: UI ストリームの経路では、存在しないツール名の呼び出しや不正な入力が 1 件あるだけで実行サマリが `error` で早く確定する。SDK の `toUIMessageChunk` がツールのエラーも `onError` に渡し、`createGuardedAgent` の `onError` がそこで確定するため。以後のステップは `steps` と `onStepEnd` に入らない。`agent.stream()` の直接の利用では起きない。
- 9.2: 10.3 の要約の呼び出しは、run の中断シグナルを別の手段で受け取る。17.8 は `activeTools: []` を以降の毎ステップで返す。`prepareStep` は `instructions` を素の文字列で上書きできるので、使う側は上書きしない。確定後に終わったステップ（途中のエラー、中断）は観測者に届かない。`StepView` の `input` は SDK のオブジェクトそのものなので、18.3 は変更する前に複製する。`telemetry` を渡さなくても、全体に登録した統合は内容を記録する（14.3 の秘匿化が受け持つ）。
- 13.1: `deleteFile` と `writeFile` はルート内の symlink を実体へ解決してから操作するので、承認画面のパスと、消える（上書きされる）ファイルが違うことがある（実体は必ず許可ルートの内側）。`workspace/README.md` と `docs/modules/3-1-aci-and-mcp.md` の「登録しない」「004 で有効にする想定」の記述が古い。20.13 では `apps/web/app/api/mcp/compare/route.test.ts` の `createFileTools` の利用に `safety` が要る。
- 13.3: 本文は 4,000 文字まで、チケット番号は `T-` と 4 桁以上。15.x は台帳の消費が成功したときだけ再開する。`approvalIdOf` は同じ run と `toolCallId` の最も古い消費済みの承認を返すので、プロバイダーが `toolCallId` を使い回すと古い承認 ID が記録される。送信中に時間切れになると、送信自体は完了していることがある。

### 2026-12-22 第 6 波の出荷の判定: **GO**（4 タスク: 9.1、13.4、17.6、19.1）

- 検証: `mise run gate` が緑（root 484 件、ai-core 5878 件・skipped 4、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 247 件）。`spec-refs.sh --base d1d5357` の違反なし。4 タスクとも境界（9.1 と 19.1 は広げた境界）に収まっている。spec drift なし（17.6 のコミットの失敗は進捗ログの「次の候補」の行で記録、13.4 の `server-unavailable`・`tool-unavailable` は `disabled` の細目、19.1 の出所のツール名は `ingest` の `source` の範囲）。
- 追跡表: 2.3、2.4、2.5、4.1、4.2、4.3、4.7、4.8、4.10、4.11、4.12、4.15 の Test と Commit を記入した。
- 審査（Codex、`.sdd/reviews/004-harness-evals-safety-ship-w6-codex.md`）: APPROVE_WITH_NOTES。
  - LOW（コミットの失敗後の `progress.md` の書き直しの失敗を握りつぶす、`harness/tools.ts:538`）: 成立。メモリ上のログとツール結果の `committed: false` には残る。17.8 で直す。
  - LOW（9.1 の `_Prove:_` が `stepCountIs` を指す）: 成立。`tasks.md` の 9.1 の `_Prove:_` を `stepLimit` に直した。
  - HIGH（GitHub MCP のツール名が未実測）: 第 5 波と同じ理由で退けた。

### 2026-12-21 第 6 波の実装: **完了**（`/sdd-autopilot` の wave、9.1・13.4・17.6・19.1 の 4 タスク）

- 境界: 4 タスクとも `tasks.md` の `_Boundary:_` に収まっている（枝ごとの変更ファイルを確認）。9.1 と 19.1 は、最初の報告で境界外のファイルが要るとわかり、学習者の承認で境界を広げた（`abdfe1e`）。
- 13.4: `createGithubIssueTool(registry)`。区分を `destructive` に固定し、`outboundTextFields: ["title", "body"]`、入力は `method: "create"` に固定した厳格なスキーマで、`update` と update だけの欄を MCP の呼び出しの前に拒否する（`1fbeab3`）。PROVE: 写像の区分をそのまま使う → `expected 'write' to be 'destructive'` など 3 件失敗; `title` を外す → 失敗; トークンなしの早期 return を外す → `TypeError` で失敗（空のツールを返す変異ではなく早期 return の削除で代用）; `method: z.string()` → 疑似サーバーが呼ばれて失敗。worker の gate は負荷（load average 約 139）による触っていないテストの時間切れで exit 1 が 2 回。触ったテストは緑、落ちたファイルは単独で緑。統合後の gate で緑を確認した。
- 17.6: Worker の `markFeaturePassing`、`createSessionEnd`（`activeTools: []` の合図）、`createHarnessToolRuntime`（`toolTimeoutMs` を検証の上限 + 30 秒以上にする）（`9c21459`）。PROVE: 入力に `passes` → 失敗; 存在の検査を外す → 失敗; `passes` の検査を外す → 失敗; 件数の検査を外す → 2 件失敗; 検証なしで `true` → 13 件失敗; 失敗時に空の結果 → 2 件失敗; コミットの `exec` を外す → 8 件失敗; コミットの失敗で `passes` を戻す → 3 件失敗; 完了の追記を外す → 2 件失敗; `toolTimeoutMs` を 15 秒のまま → 3 件失敗; `abortSignal` を確かめない → 4 件失敗; 合図を出さない → 2 件失敗。
- 9.1: `createGuardedAgent` が `approval?: ApprovalBinding` を受け、`policy` を `toolApproval` に、`secret` を `experimental_toolApprovalSecret` に写す。write / destructive を含むツール集合に `approval` がなければ `ConfigError`、ツール集合を作ったゲート（`aci/tool-set.ts` の `gateHandleOf`、`WeakMap`）と `approval` のゲートの `.gate` か `.runId` が違えば `ConfigError`（`c36f1a1`、`bd05340`）。PROVE: `toolApproval` を渡さない → 7 件失敗; `experimental_toolApprovalSecret` を渡さない → 4 件失敗（改ざんした入力や別の鍵で再開してもツールが実行される）; `approval` の必須検査を外す → 2 件失敗; 同一性の比較を外す → 3 件失敗（`runId` の比較だけを外す → 1 件失敗、`WeakMap` への登録を外す → 5 件失敗）; `"user-approval"` を `"approved"` に写す → 4 件失敗; 停止条件から歩数の上限を外す → 既存の歩数の上限のテストが失敗（このコードの歩数の上限は `stepCountIs` ではなく `stepLimit`。境界外の `stop-conditions.ts` に一時的に掛けて戻した）。
- 19.1: arXiv の要旨の 2 ツールが `externalContent: "arxiv-abstract"` を宣言し、子の run ごとの `RunSafety` を持つ runtime の `buildToolSet` を通る。`ResearchEventKind` に `injection-warning`（種類・出所・検出の種類だけで、要旨の文面は含めない）を足し、手書きの `record` を外して記録の二重化を防いだ。境界を広げた `AgentInspector.tsx` は `KIND_LABELS` のラベル 1 行だけ（`b9f85a2`）。PROVE: `externalContent` の宣言を外す → 11 件失敗; 検出時にイベントを出さない → 2 件失敗; 手書きの `record` を残す → 2 件失敗。
- 検証: 4 タスクの統合後の `mise run gate` が緑（root 484 件、ai-core 5878 件・skipped 4（基準 5775 件 + 新規 103 件）、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 247 件）。`spec-refs.sh --base d1d5357` の違反なし。

後のタスクへ引き継ぐもの（第 6 波）:

- 13.4: 戻り値は `{ status: "ready", tool } | { status: "disabled", reason, message }`。`reason` は `token-missing`（`github` の接続がない）、`server-unavailable`、`tool-unavailable`。モデルに見せるツール名は `GITHUB_ISSUE_TOOL_NAME = "createGithubIssue"`。内部では 1 ツールの `buildToolSet` を作って呼び、致命的なエラーは外側のラッチへ投げ直す。返信ツールと違い、承認 ID がないときの拒否はない（タスクが求めていない）。`safety/index.ts` からの公開は 15.6 が行う。
- 17.6: Worker の `createHarnessTools` は `verification: { featureList, scripts, progressLog, verifyTimeoutMs, sessionEnd }` が必須（ないと `RangeError`、Initializer に渡しても `RangeError`）。`sessionEnd.prepareStep()` を 17.8 がエージェントに渡す（`createGuardedAgent` の `prepareStep` は 9.2）。17.8 はツール集合を `createHarnessToolRuntime` の runtime から作る。検証前の復元で書き換えたテストを見つけると、`markFeaturePassing` が進捗ログに `Tampering` を記録する（17.8 は二重に記録しない）。コミットの失敗は進捗ログに専用の記録がないため「次の候補」の行で残す。失敗した検証はセッションの 1 件を消費しない。セッションの前に `progressLog.beginSession()` を呼ぶ。
- 9.1: SDK は拒否した呼び出しを自動の承認要求（`isAutomatic: true`）→ `approved: false` → `tool-output-denied` として流す。`tool-approval-request` を扱う側は自動のものを飛ばす。`approval.onRequested` は未配線（15.x）。`approval` がないと `asRiskAware(tools)` を呼ぶので、`buildToolSet` で作っていないツール集合は `ConfigError` になる。`gateHandleOf` は `fatalLatchOf` と同じくモジュール単位の `WeakMap` で、`buildToolSet` と `createGuardedAgent` が同じバンドルにあるときだけ働く。ゲートを持たない（読み取り専用だけの）ツール集合と `approval` の組は受け付ける。
- 19.1: 要旨の記録の `source` は arXiv の ID からツール名に変わり、記録は論文ごとから呼び出しごとになる。`createResearchTools` の `externalContent` オプションはなくなる。子の run ごとに `RunSafety` を持つ。

### 2026-12-21 第 5 波の出荷の判定: **GO**（5 タスク: 8.3、11.4、12.3、16.6、17.5）

- 検証: `mise run gate` が緑（root 484 件、ai-core 5775 件・skipped 4、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 通過）。`spec-refs.sh --base bb6a690` の違反なし。5 タスクとも境界に収まっている。
- 追跡表: 1.4、1.5、1.7、2.6、2.10、2.13、4.1、4.7、4.8、4.10、4.11、4.15 の Test と Commit を記入した。4.15 の issue 作成ツール名は S-2 が未実測（`GITHUB_TOKEN` がない）。
- 審査（Codex、`.sdd/reviews/004-harness-evals-safety-ship-w5-codex.md`）: HIGH 2 件。
  - HIGH（書き込み用の接続の許可リストはツール名だけで、`issue_write` の `method: "update"` を止めない）: 成立。ただし接続の呼び出し元はまだない。学習者の判断で 13.4 で強制する: 13.4 の `_Done when:_` と `_Prove:_` に、`method: "create"` に固定した厳格なスキーマで `update` を MCP の呼び出しの前に拒否する条件を足した。
  - HIGH（S-2 が未実測なのにツール名を定数にしている）: 退けた。research.md の S-2 は「トークンがない環境では 12.3 も未実測と記録し、上の期待を『未検証』のまま扱う」と定めており、コードのコメントと記録はそのとおり未実測としている。

### 2026-12-21 第 5 波の実装: **完了**（`/sdd-autopilot` の wave、8.3・11.4・12.3・16.6・17.5 の 5 タスク）

- 境界: 5 タスクとも `tasks.md` の `_Boundary:_` に収まっている（統合後に枝ごとの変更ファイルを確認）。
- 8.3: 出力の開示 → 区切り → taint の順の `toModelOutput`、外部へ送る入力の `inspectInput`（`3a653e0`）。`aci/index.ts` から `asRiskAware`、`RiskAwareToolSet`、`ApprovalGateHandle` を公開した（`bind({ tools })` が `buildToolSet` の結果を受けるため）。PROVE: 開示より先に区切る → 閉じタグの切断で失敗; `ingest` を通さない → 5 件失敗; 抜粋だけ検査 → 2 件失敗; 毎回 `ingest` → 記録が 3 件で失敗; `execute` が区切った文字列を返す → 構造化の結果の検査で失敗; `inspectInput` が常に `[]` → 8 件失敗; 入力を書き換える → 失敗; `ToolRuntime` の公開を外す → `tsc` が TS2305。「承認要求の前に拒否」の変異は判定が境界外の `safety/approval-policy.ts` にあるため文字どおりには掛けられず、境界内の近い変異（write ツールの検査を飛ばす）で 6 件失敗を確認した。
- 11.4: 固定 scope のノートと長期記憶のツール `createNoteTools`・`createSemanticMemoryTools`（`352760c`）。PROVE: `writeNote` を `read-only` → 3 件失敗; 入力に `scope` を許す → 2 件失敗; `recall` が埋め込まずに固定ベクトル → 3 件失敗; ヘルパーが `buildToolSet` を経ずに `toTool` → write ツールの実行がすべて失敗。
- 12.3: 書き込み用の GitHub 接続 `githubWriteServerConfig`（`issue_write` だけを許可、`X-MCP-Readonly` を送らない）と `mcp` の公開（`b686c54`）。PROVE: 書き込み設定に `X-MCP-Readonly` → 失敗; 許可リストを空 → 失敗; トークン無しで設定を返す → 失敗; 読み取り設定から `X-MCP-Readonly` を外す → 2 件失敗; 公開を外す → 失敗。
- 16.6: `selectWorkspaceSandbox`（Docker 到達かつイメージありで `docker`、それ以外は案内付きの `disabled`）と `sandbox` の公開 API（`626afa3`）。PROVE: 両条件を `reachable` だけに → 失敗; Docker 起動の案内を空 → 失敗; `harness:build` を案内から外す → 失敗; 疑似ワークスペースの公開を外す → 失敗。
- 17.5: 役割ごとのハーネスのツール `createHarnessTools`（`readFile`、`listFiles`、`writeFile`、`runCommand`）と書き込みの制限（`132b572`）。PROVE: ホストへ書く → 8 件失敗; `readFile` に `externalContent` → 2 件失敗; `.git` の拒否を Worker だけに → 2 件失敗; `feature_list.json` の拒否を外す → 2 件失敗; `tests/` の拒否を外す → 2 件失敗; `..` の正規化を外す → 5 件失敗。
- 検証: 統合後の `mise run gate` が緑（root 484 件、ai-core 5775 件・skipped 4（基準 5642 件 + 新規 133 件）、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 通過）。`spec-refs.sh --base bb6a690` の違反なし。

後のタスクへ引き継ぐもの（第 5 波）:

- 8.3: `ToolRuntime.disclosure.store` の型は `ToolOutputStore` のままで、外部ツールには `forOrigin` を持つ `ReadableToolOutputStore` が要る（構築時の `ConfigError` で検査）。`types.ts` の持ち主が型を狭める。`tool-set.ts` の `serializeOutput` は `context/disclosure.ts` の非公開の直列化の複製。失敗の結果（`ok: false`）は区切らず taint もしない。同じステップ内の 2 つの呼び出しは互いの出力で taint されない（9.x が考慮する）。`files/tools.ts` の `createFileTools` の doc コメントは古いまま。
- 11.4: `recall` は `{ text, similarity, savedAt }` を返し、`limit` は必須。ツールは `externalContent` を宣言しない。`context/index.ts` への再公開は 11.6 が行う。
- 12.3: S-2（実際の `tools/list` の `issue_write`）は `GITHUB_TOKEN` が無く未実測。`issue_write` は `method: "update"` も持つが、設定はツール名でしか絞れない。`method` を `create` に固定する本当の制限は 13.4 側に要る。読み取りと書き込みの設定は同じサーバー ID `github` を使う。
- 16.6: ポートの型（`WorkspaceSandboxProvider` など）は `sandbox/index.ts` から再公開していない（`ports/` にある）。
- 17.5: `runCommand` の既定のタイムアウトは 10 秒。17.6 と `run-harness` は `commandTimeoutMs` を `toolTimeoutMs`（既定 15 秒）以下にする。`listFiles` は `ls -1Ap` を `exec` する。`runCommand` 経由では `feature_list.json` と `tests/` に書けるが、検証前のホストの正本からの復元が第 2 の線になる。

### 2026-12-19 第 4 波の出荷の判定: **GO**（7 タスク: 2.2、3.5、8.2、8.4、14.2、15.1、16.5）

- 検証: `mise run gate` が緑（root 484 件、ai-core 5639 件・skipped 4、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 247 件）。`spec-refs.sh --base f9081b1` の違反なし。境界は `tasks.md` に書いた拡張後のものに収まっている。
- 追跡表: 1.8、2.10、2.12、4.1、4.2、4.3、4.5、4.6、4.7、4.8、5.3、5.6 の Test と Commit を記入した。2.10 と 2.12 は実機の Docker 往復が未検証（Docker が動いていない）。
- 審査（Codex、`.sdd/reviews/004-harness-evals-safety-ship-w4-codex.md`）: HIGH 1 件と MEDIUM 1 件。
  - HIGH（8.2 の `toTool` の印と承認ゲートのハンドルを、同じプロセスのコードが偽造できる）: 学習者が現状の設計を受け入れた。印は `definedTools` と同じく `globalThis` の共有 WeakSet で、プロセス内のコードは信頼する前提。モジュール私有にすると、複数コピーの `ai-core` の間で印を共有できなくなる。
  - MEDIUM（14.2 の有効 → 無効の切り替えで既存のエクスポートが止まらない）: 成立。ただし設定は起動時に 1 回だけ読むので、今の呼び出し元では起きない。フォローアップ。

### 2026-12-19 第 4 波の実装: **完了**（`/sdd-autopilot` の wave、2.2・3.5・8.2・8.4・14.2・15.1・16.5 の 7 タスク）

- 境界: 8.2 は `mcp/connect.test.ts` を、3.5 は `patterns/role-based-cooperation.ts` と同 `.test.ts` を含むように広げた（学習者が承認、`tasks.md` は `docs(spec)` コミット `11f96d9` で記録）。統合後の全体で境界外の変更はない。
- 2.2: `turbo.json` の `test`、`test:coverage`、`//#test` の `env` に M4 の 14 変数を足した（`1156fbf`）。`_Prove:_` は「none」。
- 3.5: `createGuardedAgent` の `instructions` を `RenderedSystemPrompt` に限定し、`Role.instructions` も同じ型にした（`9e3fa40`）。PROVE: `RenderedSystemPrompt | string` に戻す → `guarded-agent.test.ts(936,3): TS2578 Unused '@ts-expect-error' directive` と `(934,30): TS2554` で型検査が落ちる（vitest は型を検査しないため、そちらは 45 件緑のまま。`_Prove:_` の「型検査が落ちる」に当たる）。
- 8.2: 区分付きの関門、読み取り専用モード、`toTool` の印（`e6d1950`）。テストの runTool ヘルパー（境界の拡張分）は `b34c40d`。PROVE: ゲートを無視 → 5 件失敗、ゲートがあっても拒否 → 25 件失敗、読み取り専用で `mode` を無視 → 5 件失敗、除外理由 → 4 件失敗、`riskOf` を常に `read-only` → 2 件失敗、承認 ID を渡さない → 2 件失敗、印なしの変換の検査を外す → 5 件失敗、読み取り専用の直接変換に印を要求 → 97 件失敗。
- 8.4: 3 ツールに `externalContent` を宣言（`540dea1`）。PROVE: Web 検索の宣言を外す → `expected undefined to be 'web-page'`、天気 → `expected undefined to be 'tool-result'`、知識ベース `rag-result` → `tool-result` に変える → `expected 'tool-result' to be 'rag-result'`。
- 14.2: `startTracing` の無効時の無動作と有効時の構成（`2fba308`）。PROVE: 8 変異をすべて検出（無効時のエクスポーター作成、`telemetry()` の戻り値、`service.name`、secret 除去の挟み込み、URL、ヘッダー、1 回だけの登録、`recordContent`）。
- 15.1: 承認待ちの run の状態、判断の記録、残り予算、停止理由（`1419417`）。PROVE: 6 変異をすべて検出（未知の ID、二重の判断、全件判定、残りトークン、承認待ちの時間、0 以下の停止理由）。
- 16.5: Docker の長寿命ワークスペース（`7bc6c7b`）。PROVE: 10 変異を疑似 Engine の単体テストで検出（イメージ名、ネットワーク、非 root、読み取り専用、`HOME`、PID 上限、ラベル、タイムアウト、1 ファイルの取り出し、中断）、イメージ無しのスキップは判定の変異で検出。
- 未検証（実機）: Docker が動いていないため、`workspace.container.test.ts` は skip のみ。実機の git / node 往復、`HOME` による `git commit`、タイムアウトの実動、ラベル削除は未確認。`mise run harness:build` と `mise run test:container` が必要。
- 検証: `mise run gate` が緑（root 484 件、ai-core 5639 件・skipped 4、eval-suite 46 件・skipped 12、web 1776 件、`docs:check` 247 件）。`spec-refs.sh --base f9081b1` の違反なし。

### 2026-12-18 12.2 の出荷の判定: **GO**（1 タスク。境界の拡張は学習者が承認）

- 対象: 12.2。境界は `tasks.md` に書いた拡張後のものに収まっている（`ai-core/mcp/connect.ts`、`adapt.ts` と各テスト、`web/components/mcp/` の 4 ファイル、`docs/modules/3-1-aci-and-mcp.md`、`.sdd/steering/tech.md`）。
- 検証: `mise run gate` が緑（ai-core 5510 件・skipped 4、web 1776 件、eval-suite 46 件、root 484 件、`docs:check` 247 件の参照）。`connect.test.ts` 40 件、`adapt.test.ts` 32 件、`McpPanel.test.tsx` 30 件、`AllowListEditor.test.tsx` 27 件が実行された。
- 追跡表: 4.1、4.7、4.8、4.14 の Test と Commit を記入した。4.14 は 12.3（書き込み用の GitHub 接続）が残るので途中。
- 審査（Codex、`.sdd/reviews/004-harness-evals-safety-ship-12.2-codex.md`）: MEDIUM 1 件が成立し、直した（モジュール文書が「許可リストに入った write / destructive は登録しない」と書き、`writeFile` を `destructive` と誤記していた）。文書を直して gate を再実行し、緑だった。実装のコミットは `1623fd2`。

### 2026-12-18 12.2 の実装: **完了**（`/sdd-impl`、境界の拡張は学習者が承認）

- 実装: `connect.ts` はすべての許可済みツールを区分付きで登録し、`toolsFor` の `risks`（既定 `["read-only"]`、範囲外の区分は `ConfigError`）で返す区分を絞る。名前の重複（`taken`）は区分によらず先着で決める。組み立て時の 20 個の上限は既定の区分だけを数え、`toolsFor` が実際に渡すツールで検査する。`adapt.ts` は全 MCP ツールに `externalContent: "mcp-response"` を付ける。
- Web: `registered` が write / destructive でも真になるため、`McpPanel.tsx` の既定の許可リストと `AllowListEditor.tsx` の選択肢を `registered` かつ `read-only` に絞った（`/api/mcp/chat` は従来どおり read-only だけを受け取る）。自作サーバーの許可リストは読み取り 4 ツールだけなので、`writeFile` と `deleteFile` は引き続き「許可リストにありません」で `registered: false` となり、実サーバー E2E と生成 fixture は変わらない（審査の指摘のうち E2E が古くなるという部分は、実際には当たらなかった）。
- テスト（RED → GREEN、`ai-core/src/mcp` 144 件、`web/components/mcp` 99 件）: 区分付きの登録、既定は read-only、`risks` ごとの絞り込み、範囲外の区分の拒否、許可リストの優先、`externalContent`、write ツールの実行、先着の名前、上限の数え方、UI の 2 件。古い「登録しない」テストは、新しい契約のテストに置き換えた（read-only だけを渡す性質は `gives an agent only the read-only tools…` が守る）。
- PROVE（`_Prove:_` の 4 変異 + UI の 2 変異、すべて検出）: write を登録時に捨てる → 6 件失敗（`expected { name: 'writer', risk: 'write', … } to match object { risk: 'write', registered: true }`）。`risks` の既定を全区分にする → 3 件失敗（`expected [ 'reader', 'writer', 'remover', … ] to deeply equal [ 'reader' ]`）。`risks` を無視する → 4 件失敗。`externalContent` を付けない → 2 件失敗（`expected undefined to be 'mcp-response'`）。`AllowListEditor` の risk の絞り込みを外す → 2 件失敗。`McpPanel` の既定の許可リストの絞り込みを外す → 1 件失敗（`expected "vi.fn()" to be called with arguments`）。ファイルは復元済み。
- 検証: `mise run gate` の結果は次の「検証」の行に記す。途中で `docs:check` が、名前を変えたテストを指す文書の参照で赤になったので、`docs/modules/3-1-aci-and-mcp.md` の参照と説明、`.sdd/steering/tech.md` を直した。
- 審査（Codex、`.sdd/reviews/004-harness-evals-safety-12.2-codex.md`）: MEDIUM 1 件が成立（UI が write / destructive を選ばせる）。学習者が境界を Web の UI まで広げる案を選び、直した。
- 検証: `mise run gate` が緑（ai-core 5510 件・skipped 4、web 1776 件、eval-suite 46 件、root 484 件、`docs:check` 247 件）。境界の拡張後の修正は 2 か所の絞り込みだけで、PROVE の変異で検出できることを確かめたので、Codex の再審査はしていない（`/sdd-ship` が作業ツリー全体を審査する）。

### 2026-12-17 12.1 の再実装: **完了**（`/sdd-impl`、保留していた worktree の差分を最新の HEAD に載せ直した）

- 元の差分は `git diff HEAD --binary` で退避してから適用した。テストだけを先に適用して RED（6 件失敗）を確かめ、次に `risk.ts` を適用して GREEN（`src/mcp/` の 7 ファイル 135 件）にした。
- 12.1 だけで `writeFile` が `write` になり、Web の MCP ルートの期待値と fixture が古くなる問題（第 1 波の「12.1 の保留」）は、同じ変更の中で解消した:
  `apps/web/app/api/mcp/chat/route.test.ts`（`writeFile` は `write`、`deleteFile` は `destructive` で拒否）、`apps/web/e2e/real-server.spec.ts`、`mise run e2e:fixtures` で再生成した 3 fixture（`mcp-chat.sse`、`mcp-chat-error.sse`、`mcp-servers.json`）。
  モジュール文書 `docs/modules/3-1-aci-and-mcp.md` の写像の表と `.sdd/steering/tech.md` も、新しい写像に合わせた。
- PROVE（`_Prove:_` の 5 変異、すべて検出）: 注釈なしを `read-only` → 6 件失敗。`readOnlyHint: "true"` を `true` と見なす → 2 件失敗。`destructiveHint` の確認を外す → `expected 'read-only' to be 'destructive'`。`write` の分岐を外す → `expected { name: 'writer', … } to match object { risk: 'write', … }`。`destructiveHint` の欠落を `false` と見なす → `expected 'write' to be 'destructive'`。ファイルは復元済み。
- 検証: `mise run gate` が緑（ai-core 5501 件、web 1774 件、eval-suite 46 件、root 484 件、`docs:check`）。途中の 1 回は `safety/sanitize.test.ts` の実行時間の比較が負荷で外れて赤になった。単独で 3 回、全体でもう 1 回流すと緑で、12.1 の変更からは届かないファイルなので、既存の不安定なテストとして扱う。
- 審査（Codex、`.sdd/reviews/004-harness-evals-safety-12.1-codex.md`）: MEDIUM 1 件（境界の外の変更）は学習者の判断へ回した。LOW 1 件（文書の表の write 行）は成立したので直した。
- 学習者の判断（2026-12-17、`/sdd-ship` の引数で承認）: 12.1 の `_Boundary:_` に `web/app/api/mcp/chat/route.test.ts`、`web/e2e/real-server.spec.ts`、`web/e2e/fixtures/mcp-chat.sse`、`mcp-chat-error.sse`、`mcp-servers.json`、`docs/modules/3-1-aci-and-mcp.md`、`.sdd/steering/tech.md` を加えた。`tasks.md`（境界と承認の記録）と `plan.md` のファイル計画に反映済み。

### 2026-12-17 12.1 の出荷の判定: **GO**（1 タスク。境界の拡張は学習者が承認）

- 対象: 12.1。12.2 を待たずに 12.1 だけで gate が緑になるよう、Web のテストと fixture、文書、steering を同じ変更に含めた（上の再実装の記録のとおり）。
- 検証: `mise run gate` が緑（ai-core 5501 件実行・失敗 0・skipped 4、web 1774 件、eval-suite 46 件、root 484 件、`docs:check` の 247 件のテスト参照）。`risk.test.ts` 24 件、`connect.test.ts` 32 件、`app/api/mcp/chat/route.test.ts` 18 件がいずれも実行された。`spec-refs.sh --base main` は指摘なし。
- 境界: 学習者の承認で拡張した 7 ファイルを含めて、変更はすべて 12.1 の境界の内側にある。

### 2026-12-17 第 3 波の再出荷の判定: **GO**（12 タスク。6.2 の修正を含む）

- 対象: 2.1、3.2、3.3、3.4、6.2、7.4、8.1、10.2、14.1、16.4、17.3、18.5。12.1 は 12.2 と一緒に確定するので、引き続き未チェック。
- gate: 統合した `372a964` に、その時点の未コミットの差分（6.2 のコード 2 ファイルと、tasks.md・traceability.md・do.md の 3 ファイル）を当てたクリーンな worktree（`/private/tmp` 配下）で `mise run gate` を実行した。
  traceability.md の 6.2 の行と、この判定の項は gate の後に書いたので、gate は見ていない。gate の入力に `specs/` はない（`check-docs.mjs`、`no-spec-references`、`check-repo-rules` は `specs/` を読まない）ので、結果は変わらない。
  ログを読んで赤がないことを確かめた（終了コードは `echo` のものを使っていない）。
  root 484 passed、ai-core 5,491 passed / 4 skipped（196 ファイル。`tool-output-store.test.ts` は 26 件が実行された）、eval-suite 46 passed / 12 skipped、web 1,774 passed、`docs:check` 14 文書 / 247 参照。
  skipped は `*.local.test.ts`（Ollama が必要）で、理由つきで報告される。
- `spec-refs.sh --base b681a00` は 0 件。
- 6.2 の Test と Commit: `tool-output-store.test.ts` と `b59643e` を、要件 1.5、4.7、4.8 の行に足した。
- フォローアップ（出荷の審査の MEDIUM 2 件、LOW 1 件。下の第 3 波のフォローアップに続く）: 14.1 のプロセッサが span name・event name・link の属性を除去しない、`\uXXXX` の非正規な escape の秘密値が残る、7.4 の注入した署名鍵に最小長がない。
  どれも成立と判定済み（`.sdd/reviews/004-harness-evals-safety-ship-w3-codex-2026-12-17.md`）。どのタスクで直すかは、学習者が決める。

### 2026-12-17 6.2 の再実装: **完了**（第 3 波の審査の HIGH を解消）

- 原因: `createReadToolOutputTool(store)` を `safety` なしで作ると、外部コンテンツだった出力の断片を区切るだけで `RunSafety.ingest` を通さず、taint が立たなかった。
- 修正（`tool-output-store.ts`）: `safety` を必須にし、省いた場合（`undefined`、`null`、`options` なし、型を迂回した呼び出し）は作成時に `ConfigError`。区切りだけを返す分岐を消し、出所のある断片は常に `safety.ingest` を通す。
- テスト: 「`RunSafety` なしでも区切る」というテストを、「`RunSafety` なしでは作れず、あれば区切って taint が立つ」に置き換えた（弱めていない。ガードを外すと落ちる）。ほかのテストは `safety` を渡すだけの変更。
- RED: 新しいテストが `expected function to throw an error, but it didn't` で落ちた。
- PROVE（1 つずつ当てて戻した）: `offset` を無視 → 6 件。`ingest` を通さず手で区切る → 6 件。`source` を `readToolOutput` にする → 3 件。見つからない handle で例外 → 3 件。作成時のガードを外す → 1 件。
- リスクトリガー: `test-modified`（既存テストの書き換え）。境界の外の差分は、この回のログ・tasks.md・traceability.md・`.sdd/reviews/` の記録だけ。依存の追加なし。
- 審査（Codex、読み取り専用、`.sdd/reviews/004-harness-evals-safety-6.2-codex.md`）: 指摘なし、APPROVE。
- gate: クリーンな worktree（`372a964` に差分を当てたもの）で `mise run gate` exit 0。root 484、ai-core 5,491 passed / 4 skipped、eval-suite 46 passed / 12 skipped、web 1,774、`docs:check` 14 文書 / 247 参照。
- メインのチェックアウトの gate は、これまでと同じく `reports/mutation/mutation.html`（未追跡、gitignore 済み）で root の `no-spec-references` が赤くなる。そのファイルは消していない。
  最初の worktree は `/tmp` のシンボリックリンク越しのパスだったため、`count-tsc` が 0 files と誤判定して赤くなった（`/private/tmp` で作り直すと緑）。コードとは無関係。
- 呼び出し側は製品コードにまだない。8.3 が実行の `safety` を渡す。

### 2026-12-17 第 3 波の出荷の判定: **NO-GO**（12 タスク、`/sdd-fleet`。審査で HIGH 1 件）

- 対象: 2.1、3.2、3.3、3.4、6.2、7.4、8.1、10.2、14.1、16.4、17.3、18.5。12.1 は 12.2 と一緒に確定するので、引き続き未チェック。
- 方法: タスクごとの worktree とブランチ（同時 3 本）。コーディネーターが各ブランチの変更ファイルを `_Boundary:_` と照合し、境界の外の変更が 0 件であることを確かめてから統合した。
  3.4 は、3.2 と 3.3 が書くテンプレートを使うルートがあるため、tasks.md の `_Depends:_` に載っていない順序依存があった。ワーカーは自分の境界で終えられる mcp/compare だけを先に済ませて止まり、
  3.2 と 3.3 の統合後に feature ブランチを worktree へマージ（rebase ではない）して、残りの 3 ルートを仕上げた。
- **統合後の gate（クリーンな worktree、`372a964`）**: `mise run gate` exit 0。root 484 passed、ai-core 5,491 passed / 4 skipped、eval-suite 46 passed / 12 skipped、web 1,774、
  `docs:check` 14 文書 / 247 参照。`spec-refs.sh --base b681a00` は 0 件。
- 最初の統合の gate は、メインのチェックアウトで赤だった。root の `no-spec-references` が、gitignore 済みで未追跡の `reports/mutation/mutation.html`（10 月 29 日の Stryker の出力）の 1 行に当たった。
  コミットの内容ではなく、このチェックアウトだけの残りもの。クリーンな worktree では出ない。そのファイルは消していない。
  なお、最初の報告で「exit 0」と書いたのは `echo` の終了コードで、gate のものではなかった。ログを読んで赤と分かり、クリーンな worktree で取り直した。
- 負荷による時間切れ: ワーカーの gate が、ロードアベレージ 38〜96 の間に `sanitize.test.ts`（処理時間が長さに比例するテスト）、`marketing-council.test.ts`（5,000 ms）、`disclosure.test.ts`、`external-content.test.ts`、
  `semantic-store.db.test.ts` で落ちた。単独または再実行では緑。変更とは関係ない。
- **審査（Codex、読み取り専用、`372a964`）**: REQUEST_CHANGES。
  - **HIGH（成立）**: `createReadToolOutputTool(store)` を `safety` なしで作ると、外部コンテンツだった出力の断片を区切るだけで `RunSafety.ingest` を通さず、taint が立たない
    （`tool-output-store.ts:141-144`）。6.2 の完了条件（taint が立つ）と要件 4.8 に反する。製品コードの呼び出し側はまだない。**このため 6.2 を未チェックに戻した**。
  - MEDIUM 2 件（成立、フォローアップ）: 14.1 のプロセッサが span name、event name、link の属性を除去しない。`\uXXXX` の非正規な escape で書かれた秘密値が残る。
  - LOW 1 件（成立、フォローアップ）: 7.4 の注入した署名鍵に最小長がない。
  - 報告と判定: `.sdd/reviews/004-harness-evals-safety-ship-w3-codex-2026-12-17.md`。
- 統合はマージコミットとして feature ブランチにある（`372a964`）。この判定の記録（tasks.md、traceability.md、do.md）はコミットしていない。
- 3.3 のワーカーは、テンプレートの境界と優先順位に自分の言葉の 2 行を足した（「ツールで確かめた内容を、推測より優先する」「許可の境界を守ることを、依頼に応えることより優先します」）。
  3.2 のワーカーも、`boundaries` と `priorities` に元のなかった数行を足した。文言の確認は学習者に残す。ペルソナの `version` は 1.0.0 のまま（Web の fixture が固定しているため）。

### 2026-12-17 第 2 波の出荷の判定: **GO**（14 タスク、`/sdd-fleet`）

- 対象: 1.3、3.1、4.2、5.2、7.3、11.2、11.3、13.2、16.3、17.2、18.2、18.4、18.6、18.7。12.1 は第 1 波から引き続き 12.2 と一緒に確定する。
- 方法: タスクごとの worktree とブランチ。コーディネーターが各差分を読み、境界の外の変更が 0 件であること（ファイル一覧の照合）を確かめてから統合した。
  利用上限と API の 500 / タイムアウトでワーカーが中断した（1.3 と 5.2 は 5 時間の上限、18.7 は API の 500 とタイムアウトで 2 回）。どれも worktree の状態を確かめて、続きから再開した。
- **統合後の gate（クリーンな worktree、`c1d3d49`）**: `mise run gate` exit 0。root 484、ai-core 5,260 passed / 4 skipped、eval-suite 40 passed / 12 skipped、web 1,770、
  `docs:check` 14 文書 / 247 参照。spec 参照の検査は 0 件。
- 統合の gate は 2 回赤くなった。web の 60 秒の時間切れが 2〜3 件（`platform.test.ts`、`marketing/council/route.test.ts`）で、所要は 485〜918 秒だった。ロードアベレージが 30 を超え、Mac がスリープしていたため。
  変更とは関係ない。`caffeinate -i -s` で再実行すると緑になった。
- **TDD の順序**: 3.1 は実装を先に書いた（RED は実装を外して後から記録）。変異はすべて検出した。18.6 のワーカーは gate が緑になる前にコミットした（赤の原因は負荷による時間切れ）。統合の gate で緑を確かめた。
- **PROVE**: `_Prove:_` の変異をすべて当てて、失敗を確かめて戻した。最初は生き残った変異（4.2 の 3 件、7.3 の書き込みエラーの握りつぶし、11.2 の照合順序、18.2 の 2 件など）にはテストを足した。
- **審査（Codex、読み取り専用）**: 5.2 のサニタイザーを審査した。
  - 1 回目: **CRITICAL 1 件**。`finish-step` / `reset-step` の後、同じ part の続きの差分が、送り出し済みの断片を実行可能なリンクにしてしまう（`[x](java` + `script:alert(1))`）。こちらでも再現した。未完の部分を中和して送り、バッファを空にする修正を入れた。MEDIUM の 3 件は、順序は仕様どおり、providerMetadata は SDK のリーダーと同じ扱い、開いた part の上限 64 を足した。
  - 2 回目: 元の穴は閉じた。新しい MEDIUM 1 件（`finish` / `abort` の後に単独の上位サロゲートが出る）を直した。
  - 3 回目: MEDIUM 1 件（上限で追い出した part の再開で下位サロゲートが単独になる）。2 回の修正を終えたので、直さずにフォローアップへ回した。安全性には影響しない。
  - ほかのタスクは、差分をコーディネーターが読んだ。Codex の審査は 5.2 だけ。
- **スパイク（1.3）の結果**: Langfuse v4 は Basic のみ。`serverExternalPackages` は不要。SDK は承認の署名を検証するが、同じ承認の再開は止めない。評価用 Stryker は alias 付きの vitest 構成が要る。コンテナには git がなく、作者の環境変数が必須。S-2 は `GITHUB_TOKEN` がなく未実測。

## テストの証拠（第 3 波）

| タスク | RED | PROVE（変異 → 観測した失敗の例） |
|---|---|---|
| 2.1 | モジュールなし | `HARNESS_MAX_SESSIONS` の既定を 5 → 3 件。比率を `x <= 1` に緩める → 2 件。無効時も `url` を組み立てる → 2 件。`/v1/traces` を落とす → 2 件。`x-langfuse-ingestion-version` を落とす → 1 件。`.env.example` から `HARNESS_IMAGE` を外す → 2 件。ヘッダーを置き換えずマージ → 1 件。`secretValues` から秘密鍵を外す → 1 件。`trace-langfuse` から `LANGFUSE_SECRET_KEY` を外す → 2 件 |
| 3.2 | ペルソナの見出しなし | ペルソナの `render` がモデル名と日付を差し込まない → 7 件。生の文字列に戻す → 12 件。`runAnalysis` が生の文字列を渡す → 1 件。RAG・ワークフロー・役割分担のデモの指示は新しいテストを足していない（既存のテストとシナリオ fixture が保つ） |
| 3.3 | `_Prove:_ none` | `MCP_CHAT_INSTRUCTIONS` をテンプレートなしの文字列にする → 3 件。読み取りのサブエージェントの `DATA_CAUTION` を外す → 1 件（上の 3 件のうち） |
| 3.4 | mcp/compare は赤（見出しなしで `expected -1 to be greater than or equal to 0`）。ほかの 3 ルートは統合後は最初から緑 | `_Prove:_ none`。rag/agent と mcp/chat の指示を生の文字列にする → 各 1 件。agent/tools のペルソナを 1 行に削る → 1 件 |
| 6.2 | モジュールなし | `offset` を無視 → 6 件。`RunSafety.ingest` を通さない → 4 件。`source` を `readToolOutput` にする → 3 件。見つからない handle で例外 → 3 件。`origin` を落とす → 8 件。`RunSafety` なしで区切りを省く → 1 件 |
| 7.4 | モジュールなし、28 件 | 固定の鍵 → 1 件。`tainted` を常に false → 2 件。`auto-denied` を記録しない → 3 件。`onRequested` で `issue` しない → 3 件。監査の失敗を無視 → 3 件。`inspectInput` の結果を捨てる → 2 件。`approvalIdOf` が実行を見ない → 1 件。承認・拒否・不一致の監査は 15.3 と 15.4 |
| 8.1 | 型なし | `externalContent` を落とす → 2 件。語彙の検査を外す → 1 件。`outboundTextFields` の存在検査を外す → 最初は 0 件（弱いテスト）、メッセージを検査するよう直して 2 件。型の検査を外す → 4 件 |
| 10.2 | モジュールなし | 常に要約 → 2 件。半分で切る → 4 件。`keyValues` を落とす → 2 件。`openIssues` を落とす → 1 件。`decisions` を落とす → 1 件。`reductionRatio` を逆にする → 1 件。外部コンテンツの囲いを外す → 2 件。失敗時に古い側を捨てる → 6 件。`validateModelMessages` を外す → 1 件。空の古い側の検査を外す → 1 件。`generateValidated` を `JSON.parse` に → 4 件 |
| 14.1 | モジュールなし、35 件 | 秘密値の照合を外す → 6 件以上。資格情報の形の伏せ字を外す → 2 件。`gen_ai.tool.call.arguments` を落とす対象から外す → 1 件。`ai.prompt` の接頭辞を外す → 3 件。`recordContent` を無視して本文を常に落とす → 複数件 |
| 16.4 | なし（`_Prove:_ none`） | `mise run harness:build` が成功。イメージは UID 10001 で動き、git 2.47.3 と Node 26.15.0 を持つ。ベースイメージはダイジェスト `sha256:d1bc497d…` で固定（`docker buildx imagetools inspect` で取得） |
| 17.3 | モジュールなし、21 件 | 復元の呼び出しを外す → 9 件。時間切れで終了コード 0 を合格にする → 1 件。出力の頭を返す → 1 件。出力の上限を外す → 1 件。終了コード 0 以外を失敗にしない → 8 件 |
| 18.5 | モジュールなし、17 件 | 使用トークンの列を外す → 2 件。飽和の警告を常に出さない → 1 件。Transcript を省く → 1 件。SME の空欄を出さない → 2 件 |

## フォローアップ（第 3 波）

- 2.1 の `config/index.ts` の再公開: `TracingConfig`、`DEFAULT_CONTEXT`、`DEFAULT_TRACING`、`DEFAULT_HARNESS`、`DEFAULT_EVALS`、`DEFAULT_APPROVAL` は `config/index.ts` から公開されていない。`config/index.ts` はどのタスクの境界にも入っていないので、
  14.4（`observability` が `TracingConfig` を再公開する）の開始時に、境界へ加える承認を取る。
- 6.2: `createReadToolOutputTool(store, { safety? })` の 2 つ目の引数は plan にない。8.3 が実行の `safety` を渡す。`index.ts` の再公開は後のタスク。
- 7.4: `ApprovalToolSet`（`riskOf` と `inspectInput` を持つ `GuardedToolSet`）と `ApprovalGateHandle` を定義した。`gate.handle(runId)`、`gate.record(entry)` は plan にない追加。8.2・8.3・9.1・15.3・15.4 が使う。
  `onRequested` は台帳が断った要求を返す。呼び出し側は拒否として扱う。
- 8.1: `aci/types.ts` に、構造だけの `ApprovalGateHandle { approvalIdOf }` を置いた。7.4 の同名の型と合わせる（8.2 の開始時）。
- 10.2: `skipped` に `reason` がある。失敗の理由は `aborted` / `summarizer-failed` / `invalid-summary` / `unpaired-messages`。`context/index.ts` の再公開は後のタスク。
- 14.1: `RedactionOptions` を `redact.ts` に置いた（`TracingConfig` が 14.1 の土台にまだなかったため）。14.4 で `TracingConfig` と揃える。
- 17.3: `verifyFeature` は plan の 3 引数に 4 つ目（`scripts: CanonicalVerificationScripts`）を足した。17.6 と 17.8 が渡す。
- 3.5: `createGuardedAgent` の `instructions` を `RenderedSystemPrompt` に狭める。3.2・3.3・3.4 の呼び出しはすべて `render()` の結果を渡している。
- `reports/mutation/mutation.html`（未追跡、gitignore 済み）が、メインのチェックアウトの root の `no-spec-references` を赤くする。古い Stryker の出力なので、学習者が消すか `mise run test:mutation` で作り直す。

## テストの証拠（第 2 波）

| タスク | RED | PROVE（変異 → 観測した失敗の例） |
|---|---|---|
| 1.3 | なし（`_Prove:_ none`） | 実測だけ。結果は research.md |
| 3.1 | 実装を外して「モジュールなし」 | 見出しの入れ替え → 3 件。固定文を `context` のとき省く → 3 件。`today` を置換しない → 4 件。ブランドを `string` にする → 型検査が落ちる。空配列の検査を外す → 2 件。公開を外す → 1 件 |
| 4.2 | モジュールなし、`observer.test.ts` 7 件 | `source` を出さない → 41 件。閉じタグをそのまま通す → 31 件。`findings` を空で記録 → 4 件。`onWarning` を呼ばない → 6 件。taint を立てない → 7 件。ラッチを下ろす → 5 件。`initiallyTainted` を無視 → 1 件。語彙から外す → 2 件 |
| 5.2 | `createSanitizingUIStream` なし（34 件が失敗） | 改行で送らない、512 で送らない、未完の `<` を保持しない、`[...](` を保持しない、順序を変える、`text-end` で捨てる → 各テストが失敗。修正分: 7 件（修正を戻す）、境界の中和だけ外す 3 件、上限を外す 1 件 |
| 7.3 | `findCredentialSpans` なし、モジュールなし | `decision` を記録しない → 9 件。伏せ字なし → 9 件。トップレベルだけ → 3 件。全体を置換 → 11 件。上書き → 9 件。`mkdir` を外す → 3 件。書き込みエラーの握りつぶし → 3〜7 件 |
| 11.2 | モジュールなし | 上書きを挿入に → 3 件。時刻を `new Date()` → 3 件。scope の条件を外す → 2 件ずつ。長さの検証を外す → 6 件。コードポイントでなく UTF-16 → 1 件。ソートを外す → 3 件 |
| 11.3 | モジュールなし | 類似度順を作成順に → 6 件。scope の条件を外す → 5 件。`limit` を無視 → 4 件。HNSW 対策（`+ 0`）を外す → 1 件（索引を強制した DB で `expected [] to deeply equal [...]`）。次元・ノルムの検証を外す → 6〜8 件 |
| 13.2 | モジュールなし | 本文を `trim` → 6 件。承認 ID を保存しない → 2 件。外部キー違反を握りつぶす → 5 件。順序を逆に → 3 件 |
| 16.3 | 台本つきの `create` が未実装で大半が失敗 | 失敗の台本で終了コード 0 → 3 件。`timedOut` を常に false → 1 件。`exec` を記録しない → 4 件。`writeFile` を記録しない → 3 件。台本にないコマンドで 0 → 14 件。`init` の前の `commit` で 0 → 4 件 |
| 17.2 | モジュールなし | 書き戻しを省く → 14 件。SHA-256 の比較を外す → 14 件。正本をコンテナの内容で上書き → 4 件 |
| 18.2 | モジュールなし | 全軸を 1 回にまとめる → 2 件。`rationale` を外す → 32 件。`unknown` を外す → 3 件。フェイクが乱数を使う → 3 件 |
| 18.4 | モジュールなし | 試行数を 1 に固定 → 26 件。成功率を割らない → 7 件。2/3 を 1/2 → 2 件。予算を無視 → 4 件。`budget-exhausted` を合格に数える → 4 件。区分を無視 → 1 件。`unknown` を数えない → 2 件。過剰トリガーの印を常に false → 1 件 |
| 18.6 | `./history` なし | 追記が置き換える → 4 件。全期間で数える、回数が足りなくても true、一部の課題だけ見る、連続の条件を外す、壊れた履歴で例外 → 各テストが失敗 |
| 18.7 | モジュールなし | `count` を無視 → 13 件。スキーマの検証を外す → 7 件。失敗を `{}` で返す → 4 件。ほかに、プロバイダのエラーの握りつぶし、中断の検査、brief の中和、重複の検査を外す → 各テストが失敗 |

## フォローアップ（第 2 波）

審査で見つかり、後のタスクへ引き継ぐもの:

- 23.2: 評価用 Stryker の vitest 構成 `eval-suite/vitest.stryker.config.ts` は 23.2 の境界の外。23.2 の開始時に境界へ加える承認を取る。構成のテストは killed の件数を見て、タイムアウトだけのスコアを合格にしない。
- 12.3: `GITHUB_TOKEN` のある環境で `tools/list` を実測する。`issue_write` の `method`（create / update）を制限する。
- 13.3: `send` の前に台帳で承認を消費する（同じ承認 ID の 2 回目は 2 行になる）。
- 7.4: 監査の `at` は `toISOString()` の形で渡す。監査の失敗（JSON が忠実に持てない値）は拒否として扱う。
- 9.1: 署名の鍵と `onError` は `ToolLoopAgent` の設定側へ渡す（呼び出しごとの引数では呼ばれない）。
- 10.2: `observer.ts` の `RunObserver` の module augmentation を、`guarded-agent.ts` にメソッドを足すときに消す。
- 11.4: `recall` の `similarity` を公開するか決める。ノートのストアの `rag/db/index.ts` からの再公開。
- 3.5: `createGuardedAgent` の受け取る型を `RenderedSystemPrompt` に狭める。
- 5.2 の残り: 64 個の上限で追い出した part が再開し、最初の差分が下位サロゲートで始まると単独になる（安全性には影響しない）。
- 16.4 / 16.5: ベースイメージ `node:26.15.0-bookworm-slim` に git はない。`GIT_AUTHOR_*` と `GIT_COMMITTER_*` を必ず渡し、`HOME` を作ってから使う。
- LOW の一覧は各タスクのワーカーの報告にある。個別には再現していない。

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

- 14.2: `startTracing({ enabled: false })` が有効なプロバイダーを止めない。14.3 か 14.4 で、無効への切り替え時に既存のグローバル登録を解除するか、切り替えを禁じる。
- 8.2: `RiskAwareToolSet` と `asRiskAware` は `aci/index.ts` から公開していない。8.3 か承認ゲートを束ねるコードが使うか、型を広げる。`files/tools.ts` の `createFileTools` の doc コメントは「承認ゲートが実装されるまで write を拒む」と古いまま。
- 14.2: plan の `TelemetrySettings` は `ai` 7.1.5 では `TelemetryOptions`、`createRedactingProcessor` の引数は `{ secretValues, recordContent }`。plan の記述が古い。
- 16.5: コンテナの `timeout` と `sleep`、`sh` はイメージに入っている前提。実機で未確認（`mise run harness:build` と `mise run test:container`）。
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
