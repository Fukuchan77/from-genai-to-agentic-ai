# 005-hub-alignment — Discovery & Research Log

_作成日: 2026-12-30_ / _対象: `specs/005-hub-alignment/spec.md`_

## Discovery type

Extension (light) — 既存の文書検査（`scripts/check-docs.mjs`）、リポジトリ規則検査（`scripts/check-repo-rules.mjs`）、テーマ検査（`scripts/check-web-theme.test.mjs`）、および M4 の承認ダイアログ（`apps/web/components/safety/ApprovalDialog.tsx`）の拡張。新規の外部依存は追加しない。

> 注: `gap-analysis.md` は 2026-10-12（M1 完了時点）の調査である。2026-12-28 時点で M1〜M4 の実装と 19 モジュールすべての解説がそろっているため、現在の実コードに対して全項目を再実測した。

## Investigations

### 1. Req 1（002〜004 spec の「本番実装との境界」節）の現状

- **Question**: 002〜004 の各 spec は現在どこにあり、Req 1.1〜1.5 を満たしているか。
- **Findings**: 002〜004 はすべて完了して `specs/archive/` に移動済み。3 本とも「本番実装との境界」節と 2026-10-04 の反映履歴を持ち、Req 1.2 の 5 要件を網羅し、採番の変更もない。追加の改訂は不要。
- **Evidence**:
  - `specs/archive/002-rag-and-workflows/spec.md:40`
  - `specs/archive/003-domain-agents/spec.md:44`
  - `specs/archive/004-harness-evals-safety/spec.md:44`

### 2. Req 2（対応表と 19 モジュール解説の「本番ではどう作るか」節）の実測

- **Question**: `specs/curriculum/README.md` の対応表と、既存 19 本の `docs/modules/<id>-*.md` の実態は一致しているか。
- **Findings**:
  - `specs/curriculum/README.md:98-117` の表は `2-1、2-2` や `3-2〜3-6` の範囲表記、略称のみの再掲、表外の `1-1` 記述を含み、更新日がない。機械可読でない。
  - ハブ側 `../vaz-agentic-ai-next/docs/guide/` には 8 ページ（`agentic-engineering.md`, `agentops.md`, `context-engineering.md`, `evaluation.md`, `harness-engineering.md`, `loop-engineering.md`, `mcp.md`, `prompt-engineering.md`）と `README.md` が実在する。
  - 既存の 19 本の解説を走査した結果:
    - `1-0`, `1-1`, `1-2`, `1-3`: `## 本番ではどう作るか` 節が存在しない。
    - `2-1`〜`2-4`, `3-3`, `3-4`, `4-1`〜`4-5`: 節があり、URL 形式 `https://github.com/Fukuchan77/vaz-agentic-ai-next/blob/main/docs/guide/<page>.md` で対応表と一致。
    - `3-1`: `docs/guide/mcp.md` のみで、`docs/guide/harness-engineering.md`（HE）が欠落。
    - `3-2`: `docs/guide/loop-engineering.md`（LE）と `agentic-engineering.md`（AE）があり、`harness-engineering.md`（HE）が欠落。
    - `3-5`, `3-6`: `docs/guide/agentic-engineering.md`（AE）のみで、`docs/guide/harness-engineering.md`（HE）が欠落。
  - `docs/modules/_template.md` には `## 本番ではどう作るか` 節がない。
  - `scripts/check-docs.mjs:25-34` の `REQUIRED_SECTIONS` に `"本番ではどう作るか"` はない。一方 `REQUIRED_TOPICS["4-2"]`（132 行目）にだけ `"本番ではどう作るか"` が個別に入っている。
- **Evidence**:
  - `specs/curriculum/README.md:98-117`
  - `docs/modules/_template.md:1-67`
  - `scripts/check-docs.mjs:25-34,127-133`
  - `ls ../vaz-agentic-ai-next/docs/guide/`（2026-12-30 実測）

### 3. `scripts/check-repo-rules.mjs` の拡張面

- **Question**: 新しいリポジトリ規則 `hub-guide-links` と未作成モジュールの除外一覧出力（Req 2.4）を既存構造にどう載せるか。
- **Findings**:
  - `RULE_NAMES` は現在 14 規則（`scripts/check-repo-rules.mjs:11-26`）。
  - `checkRepoRules`（1615-1637 行）は各 runner から `{ fileCount, violations }` を受け取り、`${rule}: scanned ${fileCount} FILES` を出力し、`fileCount === 0` なら失敗にする。
  - runner が任意フィールド `excluded?: string[]` を返せるように拡張すれば、既存の 14 規則の出力形式を一切変えずに、`hub-guide-links` だけ `hub-guide-links: scanned <N> FILES (excluded: <list or none>)` を出力できる。
  - `scripts/check-docs.mjs` の `parseHeadings` / `sectionOf` を `scripts/lib/docs-sections.mjs` に抽出すれば、両スクリプトで Markdown 見出し解析を重複させずに共有できる。
  - 規則数の記述は `AGENTS.md:18`（`fourteen wired repository rules`）、`.sdd/steering/tech.md:143`（`14規則`）、`docs/modules/1-1-dev-environment.md:31`（`11 規則`、既に古い）にある。
- **Evidence**:
  - `scripts/check-repo-rules.mjs:11-26,1615-1637`
  - `scripts/check-docs.mjs:168-190`
  - `AGENTS.md:18`, `.sdd/steering/tech.md:143`, `docs/modules/1-1-dev-environment.md:31`

### 4. Req 3（ハブ `ApprovalCard` の実測と既存 `ApprovalDialog` の統合面）

- **Question**: ハブの最新 `ApprovalCard.tsx` の props・依存と、本リポジトリの `ApprovalDialog.tsx`・テスト・E2E の制約は何か。
- **Findings**:
  - ハブの `apps/web/src/components/agent-ui/ApprovalCard.tsx` の最新コミットは `3f6cb3428cccf15904a4abbdbef263b570a400e4`（2026-12-13）。
  - 依存する UI 部品: `@/components/ui/alert`（`Alert`, `AlertDescription`）、`@/components/ui/button`（`Button`）、`@/components/ui/card`（`Card`, `CardContent`, `CardFooter`, `CardHeader`, `CardTitle`）、`@/components/ui/textarea`（`Textarea`）、`@/lib/utils`（`cn`）。
  - `apps/web/components/ui/` には上記 4 コンポーネントすべてが既に存在する。一方 `apps/web/lib/utils.ts` は存在せず、`cn` は `apps/web/components/ui/utils.tsx` にある（`apps/web/components.json:15` の `aliases.utils` は `@/lib/utils` を指している）。
  - `ApprovalCard` の props は `toolName`, `displayArguments?`, `editableArguments?`, `onEditableArgumentsChange?`, `denialText?`, `errorText?`, `pending?`, `labels?`, `onApprove`, `onDeny`, `className?`。純粋な表示部品であり、fetch や承認台帳を持たない。
  - 本リポジトリの `apps/web/components/safety/ApprovalDialog.tsx`（M4 実装済み）は Radix `<Dialog>` を用い、`SafetyPanel.tsx:597`・`ApprovalDialog.test.tsx`・`apps/web/e2e/safety.spec.ts:47,125` が以下の契約に依存する:
    - `role="dialog"`、名前 `"ツールの実行を承認しますか"`、`aria-describedby`
    - ボタン名 `"承認する"` / `"拒否する"`
    - 初期フォーカスが `"拒否する"` ボタンにあること
    - Escape・閉じるボタン・オーバーレイクリックが 1 回だけ `onDeny` を呼ぶこと、承認による閉鎖で `onDeny` が二重発火しないこと
    - 引数がマークアップとして解釈されずテキスト表示されること、編集不可であること（署名された引数の改変防止）
  - `apps/web/tsconfig.json` は `exactOptionalPropertyTypes: true`（`tsconfig.base.json:10`）を有効にしている。`ApprovalCard` へ渡す props で `undefined` を明示的に渡さなければそのまま型検査を通る。
- **Evidence**:
  - `../vaz-agentic-ai-next/apps/web/src/components/agent-ui/ApprovalCard.tsx`（commit `3f6cb3428cccf15904a4abbdbef263b570a400e4`）
  - `apps/web/components/safety/ApprovalDialog.tsx:1-81`
  - `apps/web/components/safety/ApprovalDialog.test.tsx:1-156`
  - `apps/web/e2e/safety.spec.ts:47,125`
  - `apps/web/components.json:1-21`, `apps/web/components/ui/utils.tsx:1-7`

### 5. Req 3.3〜3.4（テーマトークンとコントラスト検査）

- **Question**: テーマトークンと検査の現状、および文書と CSS の乖離防止手段は何か。
- **Findings**:
  - `apps/web/app/globals.css:33-75` に `:root`（ライト）と `.dark`（ダーク）の 19 色トークン（OKLCH）と `--radius`（`0.625rem`、および `@theme inline` の `--radius-sm/md/lg/xl`）が定義されている。
  - `scripts/check-web-theme.test.mjs` が 8 組のテキスト対（>= 4.5:1）、3 組の境界対（>= 3:1）、不透明な `outline-ring` をライト・ダーク両方で自動検査している。`destructive` と `background` の組は自動検査の対象外。
  - `scripts/no-spec-references.test.mjs` が、成果物（コード・設定・`docs/`）に spec 番号や要件 ID（`spec 005`、`Req 3.3` 等）が書かれることを禁止している（憲章 1.2.0 R-B）。新規作成する `docs/theme-tokens.md` や `ApprovalCard.tsx` のコメントには spec 番号を書かない。
- **Evidence**:
  - `apps/web/app/globals.css:7-75`
  - `scripts/check-web-theme.test.mjs:1-97`
  - `scripts/no-spec-references.test.mjs:27-28`

## Existing patterns to reuse

| Pattern | Location | Why reuse |
|---|---|---|
| Markdown 見出し・節抽出 | `scripts/check-docs.mjs:168-190` | `scripts/lib/docs-sections.mjs` へ抽出し、`check-docs.mjs` と `check-repo-rules.mjs` で共有する |
| リポジトリ規則ランナーと非空走査 | `scripts/check-repo-rules.mjs:1615-1637` | 既存の `--only`・`RepoRuleError`・0 件失敗の枠組みに `hub-guide-links` を載せる |
| `fixture` + `expectViolation` テストパターン | `scripts/check-repo-rules.test.mjs:10-40` | 一時ディレクトリで規則の正例・違反・0 件走査・除外一覧を隔離テストする |
| Vitest テーマ検査 | `scripts/check-web-theme.test.mjs` | CSS パースと OKLCH コントラスト検査と同じファイルに文書同期テストを追加できる |
| `cn` ユーティリティ | `apps/web/components/ui/utils.tsx` | `apps/web/lib/utils.ts` から再 export することでハブ部品を無改変で動作させる |

## External dependencies

なし（既存の依存のみで実装可能。憲章 原則 10 適合）。

## Architecture decisions

### ADR-1: `specs/curriculum/README.md`「本番実装との対応」表の機械可読化

- **Context**: Req 2.1 はこの表を唯一の定義とし、Req 2.3 はネットワークなしで解説リンクと表の一致を検査する。現行の表は範囲表記（`3-2〜3-6`）、略称のみの再掲、表外の `1-1` を含み、パーサが書式変更に脆くなる。
- **Decision**: 1 行 1 モジュール（1-0〜4-5 の全 19 行、1-1 を含む）に展開し、各行のハブ側パスをバッククォート付きのレポジトリ相対パス（`` `docs/guide/<page>.md` ``、1-1 は `` `CLAUDE.md` ``、`` `AGENTS.md` ``）で明示する。表の直後に更新日（`最終更新日: YYYY-MM-DD`）と更新手順を記載する（Req 2.6）。
- **Alternatives**: パーサ側に略称→ファイル名マップと範囲展開ロジックを持たせる案（表の書式変更で壊れ、唯一の定義の原則に反するため却下）。
- **Consequences**: 表の行数は 13 行から 19 行に増えるが、人間にも機械にも曖昧さがなくなる。

### ADR-2: Req 2 検査の責務分割（ハイブリッド案）とリンク一致ルール

- **Context**: 節の存在検査は `check-docs.mjs`（`REQUIRED_SECTIONS`）が担い、リポジトリ規則は `check-repo-rules.mjs` が担う。
- **Decision**:
  1. `scripts/check-docs.mjs` の `REQUIRED_SECTIONS` に `"本番ではどう作るか"` を追加し、`REQUIRED_TOPICS["4-2"]` から重複項目を削除する。
  2. `scripts/check-repo-rules.mjs` に 15 番目の規則 `hub-guide-links` を追加し、`mise.toml` の `tasks."check:repo-rules".run` の `--only` リストへ結線する。リンク URL の正規形は `https://github.com/Fukuchan77/vaz-agentic-ai-next/blob/main/<path>` とし、`## 本番実装との対応` 表の重複 ID・`## ロードマップ` との全モジュール突合を検証したうえで、`## 本番ではどう作るか` 節内に (a) 表が割り当てた全パスが存在すること、(b) 表にない `docs/guide/*.md`・`CLAUDE.md`・`AGENTS.md` へのリンクが含まれないことを検証する。Req 2.5（転載禁止・1 段落以内引用・出典）は Req 2.3 の範囲を超えないよう本規則では拒否せず、テンプレート・`docs/README.md`・人手レビューで担保する。
  3. 走査件数 0 の場合は既存の非空検査で失敗させ、未作成モジュールは `excluded` に列挙して出力に含める（Req 2.4）。
- **Alternatives**: `check-docs.mjs` のみに集約する案（Req 2.3「リポジトリ規則として検査」とゲート早期失敗に反するため却下）。`check-repo-rules.mjs` のみで節の存在まで持つ案（`check-docs.mjs` の必須節一覧と二重管理になるため却下）。
- **Consequences**: 節の欠落とリンク不一致の両方がゲートで検出され、見出し解析は `scripts/lib/docs-sections.mjs` で共有される。

### ADR-3: `ApprovalCard` の無改変コピー + `ApprovalDialog` ラッパー構成

- **Context**: Req 3.1・3.2・3.5 はハブの `ApprovalCard.tsx` をコピーし、表示専念・コピー元コメント付きで 004 の承認ダイアログを構成することを求める。一方 M4 の既存実装・テスト・E2E は Radix `<Dialog>` のモーダル動作、編集不可の引数表示、初期フォーカスの拒否ボタン固定、単一判断ガードを要求する。
- **Decision**:
  1. `apps/web/lib/utils.ts` を追加して `@/components/ui/utils` の `cn` を再 export する（`components.json` の `aliases.utils` とも整合）。
  2. ハブの `apps/web/src/components/agent-ui/ApprovalCard.tsx`（commit `3f6cb3428cccf15904a4abbdbef263b570a400e4`）を `apps/web/components/safety/ApprovalCard.tsx` へ無改変コピーし、先頭にコピー元（リポジトリ・パス・コミット SHA）のコメントを付与する。
  3. `apps/web/components/safety/ApprovalDialog.tsx` は既存の `ApprovalDialogProps` を維持したまま、`<DialogContent>` 内で `<ApprovalCard>` を描画する薄いラッパーにする。`editableArguments` / `onEditableArgumentsChange` は型レベルで受け付けず渡さない。`onOpenAutoFocus` ではダイアログ内の「拒否する」ボタンを探してフォーカスを当てる。
- **Alternatives**: (a) `ApprovalCard` を編集して編集系 props を削る案（コピー元の更新追従が難しくなるため却下）、(b) `<Dialog>` をやめてインライン `Card` に置き換える案（既存の M4 テスト・E2E・アクセシビリティのモーダル契約を壊すため却下）。
- **Consequences**: ハブ部品の無改変コピーと、M4 のセキュリティ・アクセシビリティ契約を両立できる。`SafetyPanel.tsx` の呼び出し側は変更不要。

### ADR-4: テーマトークン文書の配置とドリフト検査

- **Context**: Req 3.3・3.4 は `apps/web/app/globals.css` のテーマトークンとコントラスト検査を文書化し、変更時に履歴とハブへの伝達要否を記録することを求める。
- **Decision**: `docs/theme-tokens.md` に文書を作成し（`docs/modules/` 外なのでモジュール走査に混ざらない）、`docs/README.md` からリンクする。表は「`:root` / `.dark` ソース値」「`@theme inline` 公開エイリアス・派生式」「変更履歴（日付・変更トークン・内容・ハブ伝達要否・判断理由・正規化トークン集合の SHA-256 フィンガープリント）」の 3 表構成とし、`scripts/check-web-theme.test.mjs` で `globals.css` の両ブロックとの双方向一致および最新履歴行のフィンガープリント・判断欄を検査する。`destructive` と `background` の組は自動検査の対象外であることを文書に明記する。
- **Alternatives**: 文書だけ置いてテストしない案（CSS 変更時に文書と変更履歴が陳腐化するため却下）。
- **Consequences**: トークンを変更すると `mise run gate` でテストが落ちるため、文書と変更履歴の更新漏れを機械的に防げる。

### ADR-5: 完了済みタグの扱い

- **Context**: `module/1-1`〜`module/3-6` のタグは作成・push 済みであり、本 spec の作業は M1〜M4 実装後の横断整備として行う。
- **Decision**: 既存のタグは移動・書き換えしない（git の履歴保護と `docs/README.md` の方針に従う）。本 spec の変更は通常の後続コミットとして反映し、未作成の `module/4-1`〜`module/4-4` タグには今後のタグ付け時に自然に含まれる。
- **Alternatives**: 既存タグを付け直す案（push 済みタグの書き換えは学習者の `git fetch --tags` と衝突するため却下）。
- **Consequences**: 履歴が安全に保たれる。

## Risks & open questions

- ⚠️ `scripts/no-spec-references.test.mjs`（憲章 R-B）は `docs/`、`apps/`、`scripts/` 内の `spec 005`・`Req 3.1` 等の文字列を禁止する — mitigation: すべての成果物（`ApprovalCard.tsx` のコピー元コメント、`docs/theme-tokens.md`、解説の「本番ではどう作るか」節、`scripts/`）に spec 番号や要件 ID を書かない。
- ⚠️ `ApprovalCard.tsx` の `Button` には `type="button"` が明示されていないが、`<Dialog>` のポータルは `<form>` の外に描画されるためフォーム送信は起きない — mitigation: `ApprovalDialog.test.tsx` と `SafetyPanel.test.tsx` および `apps/web/e2e/safety.spec.ts` で回帰を確認する。
- ⚠️ `3-2-helpdesk-agent.md` の現行「本番ではどう作るか」節には `loop-engineering.md` があるが、対応表では `AE, HE` — mitigation: Req 2.1（表が唯一の定義）に従い、`3-2-helpdesk-agent.md` を `AE, HE` に揃える（`3-1`, `3-5`, `3-6` も表どおり `HE` を補う）。
