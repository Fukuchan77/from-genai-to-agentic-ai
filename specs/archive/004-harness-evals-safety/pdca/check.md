# Check Phase — harness-evals-safety（Milestone 4）

PDCA Check: 計画（plan.md、tasks.md）と結果（do.md、traceability.md、レビュー、PR）の比較。`pdca/plan.md` はないので、期待は plan.md と tasks.md から取った。`/sdd-reflect`（2026-12-28）が生成した。E2E と変異テストは今回走らせ直しておらず、数値は do.md と PR #169 の記録による。gate は、下の CodeQL の修正の後にだけ走らせた。

## Expectations vs. Results

| 期待（plan / tasks） | 結果（do / 記録） | 状態 |
|---|---|---|
| 全サブタスクの完了 | 128 / 128 が `[x]`。26 波すべてが最終的に GO（第 1・3・7・8・11 波は 1 回目が NO-GO） | ✅ |
| `mise run gate` が緑 | main を取り込んだ後のローカルで緑（件数は下）。CI の Quality gate も成功（`244ec1d`） | ✅ |
| E2E が緑 | ローカルで 506 passed（Chromium 253、WebKit 253）。CI の E2E も両エンジンで成功（`244ec1d`）。Firefox は対象外（憲章には残っている） | ✅ |
| 変異スコア 70 以上、M4 の 10 ファイルは各 60 以上 | 84.80（第 22 波、45 分）で、10 ファイルの下限も満たした。その後の波と main の取り込みの後は未実行 | ⚠️ |
| 回帰評価の非空虚性を評価用 Stryker で示す | 42.2 で 70 に届かず、学習者の決定で README の「壊した変更」の記録に替えた（21 件をすべて検出） | ⚠️（承認済みの逸脱） |
| 別系統のモデルによる審査 | 第 12〜26 波（45 タスク）は Codex が使えず、同じ系統の `sdd-reviewer` だけ | ❌ |
| CodeQL に新しい警告がない（必須ではない検査） | **FAILURE**: high 8 件。4 件は M4 で書いたコード（下の Issues） | ❌ |
| `test:container` / `test:db` | main の取り込みの後は未実行。Postgres は第 1 波で 18 passed、Docker は第 13・20 波で手動の確認 | ⚠️ |
| ハーネスが実モデルで機能を完成させる | 実 Docker と `granite4.2` で 2 回。1 回は `initializer-failed`、もう 1 回はセッションが `timeout` で合格した機能は 0 件。台本モデルでは `all-passed` まで通る | ⚠️ |
| GitHub への issue 作成 | `GITHUB_TOKEN` がなく、ツール名を含め実機では未実測 | ❌（環境の制約） |
| 完成タグ `module/4-1`〜`4-4` | ローカルにも origin にもない | ❌（未着手） |

## Test & Quality Outcomes

- Tests（main の取り込みの後、ローカル）: root 885（想定内の失敗 1 を含む）、ai-core 7,061・skipped 4、web 2,150、eval-suite 411・skipped 15。skipped は Ollama が要るテストで、合格には数えない。
- `audit`、`secret-scan`、`check:client-bundle` は緑（ローカル）。PR では Dependency audit、Secret scan、Client bundle check が成功。
- PR #169: OPEN、未マージ。420 コミット、509 ファイル、+98,470 / -3,347 行。`gh run list` で見えるこのブランチの CI は、PR を作った 2026-12-28 が最初。
- 性能: gate の所要時間（目標 5 分以内）は、今回読んだ記録には見つからなかった。未確認とする。

## Requirements Coverage

- traceability.md の Gaps では、タスクのない要件、要件のないタスク、設計の対応のない要件はいずれもなし。
- 「テストのない要件」の欄は波の履歴の羅列で、「なし」とは書いていない。アーカイブの前に結論に書き換える。
- 実装はあるが実環境で確かめていないもの: 4.15 の issue 作成、実モデルでの `/safety`、比較・品質評価（Ollama）。

## Deviations from Design

- 境界の拡張とタスクの追加は、学習者の承認と plan の同期を経ている（tasks.md の冒頭に波ごとの記録）。
- 上限を使い切った run は、承認されてもツールを実行しない（4.3 の例外。spec の Clarifications）。
- 段階的開示は実装したが、どのエージェントにも結線していない。
- `/api/chat`、`/api/summarize`、`/api/workflows`、`/api/requirements/sessions`、要件の文書のダウンロードはモデルの出力をサニタイズしない。4.11 の「エージェントの最終出力」に含むかは学習者の判断。

## Issues Encountered

| Issue | Root cause | Resolution |
|---|---|---|
| リンク先のファイルが、承認画面に出ない名前のまま上書き・削除された。始めた送信を時間切れと報告した（第 7 波、HIGH） | 承認した内容と実際の作用が同じかを検査していなかった | リンクを拒否。取り消せない操作は `runIrreversible` で結果を待つ |
| 中身のない検証テストで未実装の機能が合格した（第 8 波、HIGH） | 実装前に失敗することを確かめていなかった | 実装前に成功するテストを不備として再生成する |
| 会話ログのツール結果で taint が立たなかった（第 11 波、HIGH） | 区切りの印の有無で外部コンテンツかを判定した | ログのツール結果をすべて外部コンテンツとして扱う |
| 実装のない書き出しでも `all-passed` になった（第 13 波、HIGH） | 書き出す物ではなく、作業ディレクトリを検証した | 書き出す bundle を別のコンテナに clone して検証する |
| 指摘の修正が、新しい欠陥を持ち込んだ（第 1・13・19・20 波） | 修正は急いで書かれ、元のテストは修正が触れる新しい範囲を見ない | 修正の差分だけの再審査で検出して直した |
| 触っていないテストが時間切れで落ちた（第 1・3・11・16・20〜23 波） | 並列の worker と全ワークスペースの同時実行による負荷。固定の時間の上限 | `TURBO_CONCURRENCY=1`、CPU 時間の伸びでの判定 |
| 審査役が `pnpm exec` を使い、チェックアウトの `node_modules` のリンクが一時ディレクトリを指した（第 13 波） | 複製と元のチェックアウトがリンクを共有していた | 張り直し。審査役に `pnpm` を使わせない |
| CodeQL の `js/polynomial-redos`（`harness/feature-list.ts:210`、`evals/schemas.ts:177`） | 閉じない引用符が続く文字列で 2 次の時間になる（40,000 回の繰り返しで約 5 秒と約 10 秒） | `4b07274` で修正（別系統の審査は受けていない）。1 回の走査 `json-keys.ts` に替え、gate の全段が緑（ai-core 7,074 件）。変異 4 件を検出（1 件は最初に残り、テストを足した）。修正前も、どちらも `JSON.parse` が通った後の文字列にだけ使い、正しい JSON では同じ長さで 1 ms 未満だったので、今の呼び出し方では到達しないと判断した |
| CodeQL の `js/incomplete-sanitization`（`sanitize.test.ts:2271`、`tasks/index.test.ts:223`） | テストが最初の 1 か所だけを置き換えている | 未対応。どちらもテストデータの組み立てで、サニタイズの処理ではない |

CodeQL の残り 4 件（`models/providers.ts` 1 件、`research/citations.ts` 3 件）は、同じ場所の警告が 2026-12-11 に作られている。到達の可否は調べていない。

## Assessment

計画した範囲は実装され、ローカルの gate と E2E は緑である。教材のリファレンス実装としては計画を満たす。

マージできる状態とはまだ言えない。理由は 3 つある。(1) 承認の流れ、`/safety`、ハーネスの run、評価のコマンドを含む 45 タスクが、別系統の審査を受けていない。(2) CodeQL が失敗している（`244ec1d` の結果。2 件は `4b07274` で直し、残り 6 件は扱いが未決定）。(3) 変異テスト、`test:container`、`test:db` を main の取り込みの後に走らせていない。
