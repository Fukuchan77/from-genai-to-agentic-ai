# 005-hub-alignment — Tasks

本タスクリストは `specs/005-hub-alignment/plan.md` に基づく実装手順である。Req 1（002〜004 spec の「本番実装との境界」節）は 2026-10-04 に反映済みかつアーカイブ済みであるため対象外とする。

## Phase 1: 対応表と品質ゲート規則（Req 2.1, 2.2, 2.3, 2.4, 2.6）

- [x] **T-1.1**: `specs/curriculum/README.md` の「本番実装との対応」表を 1 行 1 モジュール（`1-0`〜`4-5` の全 19 行、`1-1` の `CLAUDE.md` / `AGENTS.md` を含む）の機械可読形式に整え、表直後に最終更新日（`最終更新日: YYYY-MM-DD`）とハブ側 `docs/guide/README.md` との人手突合手順を追記する。
- [x] **T-1.2**: `scripts/lib/docs-sections.mjs` を新規作成して `parseHeadings` と `sectionOf` を抽出し、`scripts/check-docs.mjs` から利用する。あわせて `REQUIRED_SECTIONS` に `"本番ではどう作るか"` を追加し、`REQUIRED_TOPICS["4-2"]` の重複項目を削除する。`scripts/check-docs.test.mjs` を TDD で更新する。
- [x] **T-1.3**: `scripts/check-repo-rules.mjs` に 15 番目のリポジトリ規則 `hub-guide-links` と `excluded` 一覧出力サポートを追加する。`scripts/check-repo-rules.test.mjs` に正例・リンク不足・余剰リンク・対応表の重複/欠落/想定外 ID・未作成モジュール除外出力・0 件走査のテストを TDD で追加し、`mise.toml` の `check:repo-rules` `--only` リストへ結線する。

## Phase 2: 解説ドキュメントとテンプレートの整備（Req 2.2, 2.5）

- [x] **T-2.1**: `docs/modules/_template.md` に `## 本番ではどう作るか` 節のテンプレート（転載禁止、リンク一覧、1 段落以内の引用と出典形式）を追加し、`docs/README.md` に必須節・引用規約・`docs/theme-tokens.md` への案内を追記する。
- [x] **T-2.2**: `docs/modules/1-0-intro.md`、`1-1-dev-environment.md`（表中の `check:repo-rules` 規則数も 15 規則へ更新）、`1-2-ai-sdk-core-and-tools.md`、`1-3-structured-output-and-summaries.md` に `## 本番ではどう作るか` 節を追加し、`3-1-aci-and-mcp.md`、`3-2-helpdesk-agent.md`、`3-5-requirements-interview.md`、`3-6-marketing-support.md` のリンクを `specs/curriculum/README.md` の対応表どおりに揃える。

## Phase 3: HITL 承認 UI のハブ部品統合（Req 3.1, 3.2, 3.5）

- [x] **T-3.1**: `apps/web/lib/utils.ts` を新規作成して `@/components/ui/utils` から `cn` を再 export する。ハブ `vaz-agentic-ai-next` の `apps/web/src/components/agent-ui/ApprovalCard.tsx`（commit `3f6cb3428cccf15904a4abbdbef263b570a400e4`）をコピー元コメント付きで `apps/web/components/safety/ApprovalCard.tsx` へ無改変コピーし、単体テスト `apps/web/components/safety/ApprovalCard.test.tsx` を作成する。
- [x] **T-3.2**: `apps/web/components/safety/ApprovalDialog.tsx` を Radix `<Dialog>` 内で `<ApprovalCard>` を包む薄いラッパーへ改め、編集系 props を型レベルで除外しつつ既存のモーダル契約・安全な引数文字列化・初期フォーカス（拒否ボタン）・単一判断ガードを維持する。`apps/web/components/safety/ApprovalDialog.test.tsx` を更新し、`docs/modules/4-4-safety-and-observability.md` の解説と所在表に `ApprovalCard.tsx` を追記する。

## Phase 4: テーマトークン仕様書と同期検査（Req 3.3, 3.4）

- [x] **T-4.1**: `docs/theme-tokens.md` を作成し、`:root` / `.dark` のソース値表、`@theme inline` 公開トークン表、コントラスト検査方法と基準（対象外の明示を含む）、変更履歴表（日付・変更トークン・内容・ハブ伝達要否・判断理由・正規化トークン集合の SHA-256 フィンガープリント）を記載する。`scripts/check-web-theme.test.mjs` に双方向トークン一致検査と変更履歴最新行の検証を TDD で追加する。

## Phase 5: ステアリング更新と最終品質ゲート確認

- [x] **T-5.1**: `AGENTS.md`、`.sdd/steering/tech.md`、`.sdd/steering/structure.md` を 15 規則および新規ファイル配置に合わせて更新し、`mise run gate` を実行して全ステージが通ることを確認する。
