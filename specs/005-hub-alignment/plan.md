# 005-hub-alignment — Technical Plan

本設計書は、承認済み要件（`specs/005-hub-alignment/spec.md`）を具体的なアーキテクチャ・インターフェース・ファイル配置（HOW）へ変換する。調査の根拠と ADR は `specs/005-hub-alignment/research.md` に記録済みである。

## Summary

本リポジトリと統合ハブ `vaz-agentic-ai-next` の役割分担を、(1) 機械可読な対応表とオフライン品質ゲート規則（`hub-guide-links` + `docs:check`）、(2) ハブの `ApprovalCard` を無改変コピーして包む承認ダイアログ（`ApprovalDialog`）、(3) CSS との一致を自動検査するテーマトークン仕様書（`docs/theme-tokens.md`）の 3 領域で定着させる。Req 1（002〜004 spec の境界節）は 2026-10-04 に反映済みかつアーカイブ済みであるため変更対象外とし、新規の外部依存は追加しない。

## Architecture Overview

```mermaid
flowchart TD
  subgraph Req2["Req 2: ハブ手法リンク検査（オフライン gate）"]
    Table["specs/curriculum/README.md\n本番実装との対応（唯一の定義）"]
    ModDocs["docs/modules/<id>-*.md\n## 本番ではどう作るか"]
    Shared["scripts/lib/docs-sections.mjs\n見出し・節抽出（共有）"]
    RepoRules["scripts/check-repo-rules.mjs\n規則 hub-guide-links"]
    DocsCheck["scripts/check-docs.mjs\n必須節チェック"]

    Table --> RepoRules
    ModDocs --> RepoRules
    ModDocs --> DocsCheck
    Shared --> RepoRules
    Shared --> DocsCheck
  end

  subgraph Req3UI["Req 3.1/3.2/3.5: HITL 承認 UI"]
    SafetyPanel["SafetyPanel.tsx\n（状態・API 通信）"]
    Dialog["ApprovalDialog.tsx\n（Modal + 型境界 + 初期フォーカス）"]
    Card["ApprovalCard.tsx\n（ハブ部品の無改変コピー）"]
    Utils["apps/web/lib/utils.ts\n（cn 再 export）"]

    SafetyPanel --> Dialog
    Dialog --> Card
    Card --> Utils
  end

  subgraph Req3Theme["Req 3.3/3.4: テーマトークン共有"]
    CSS["apps/web/app/globals.css\n（OKLCH トークン正本）"]
    ThemeDoc["docs/theme-tokens.md\n（トークン表・基準・変更履歴）"]
    ThemeTest["scripts/check-web-theme.test.mjs\n（コントラスト + 文書同期検査）"]

    CSS --> ThemeTest
    ThemeDoc --> ThemeTest
  end
```

3 つの領域はいずれも独立して検証でき、`mise run gate`（ネットワーク・Docker・API キー不要）で自動的に検査される。

## Components

### C1: SpecBoundaryGovernance（Req 1 既充足確認）

- **Responsibility**: 002〜004 の各 spec における「本番実装との境界」節の充足状態と非改変方針を記録・維持する。
- **Public interface**: なし（アーカイブ済み spec に対するガバナンス確認のみ）。
- **Owns**: なし（`specs/archive/002〜004/spec.md` は 2026-10-04 に反映済み・アーカイブ済み）。
- **Does NOT own**: アーカイブ済み spec の再編集、ハブ側リポジトリの変更。
- **Requirements**: 1.1, 1.2, 1.3, 1.4, 1.5

### C2: CurriculumHubMappingTable

- **Responsibility**: `specs/curriculum/README.md`「本番実装との対応」表を、モジュール番号からハブ側ファイルパスへの唯一の機械可読な定義として保持する。
- **Public interface**:
  - Markdown 節 `## 本番実装との対応` 配下のテーブル（19 行: `1-0`〜`4-5`、1 行 1 モジュール）。
  - 各行の 1 列目はモジュール ID（`/^\d-\d$/`）、2 列目にバッククォートで囲んだハブ相対パス（例: `` `docs/guide/agentic-engineering.md` ``、1-1 は `` `CLAUDE.md` ``、`` `AGENTS.md` ``）を列挙する。
  - 表直後に `最終更新日: YYYY-MM-DD` と、ハブ側 `docs/guide/README.md` との人手突合手順を明記する。
- **Owns**: モジュール ID とハブ側パスの対応関係、表の更新日。
- **Does NOT own**: URL のオリジン・ブランチ規約の組み立て（C4 が保持）、解説ドキュメント本体の記述（C5 が保持）。
- **Requirements**: 2.1, 2.6

### C3: DocsSectionParser (`scripts/lib/docs-sections.mjs`)

- **Responsibility**: コードフェンス（`` ``` ``）を除外して Markdown の見出し一覧と指定節の本文を抽出する共有ユーティリティを提供する。
- **Public interface**:
  - `parseHeadings(text: string): { lines: string[]; headings: Array<{ level: number; title: string; line: number }> }`
  - `sectionOf(parsed: ParsedHeadings, keyword: string): { body: string; level: number; position: number } | undefined`
- **Owns**: Markdown 見出し・節境界の解析ロジック。
- **Does NOT own**: 必須節リスト、テスト参照検査、ハブリンク照合。
- **Requirements**: 2.2, 2.3

### C4: HubGuideLinksRule (`scripts/check-repo-rules.mjs` + `scripts/check-docs.mjs` + `mise.toml`)

- **Responsibility**: 解説ドキュメントの「本番ではどう作るか」節の存在（`check-docs.mjs`）と、対応表とのオフライン URL 一致・未作成モジュール除外出力（`check-repo-rules.mjs` の `hub-guide-links` 規則）を品質ゲートから実行・検査する。
- **Public interface**:
  - `scripts/check-docs.mjs`: `REQUIRED_SECTIONS` に `"本番ではどう作るか"` を追加（`REQUIRED_TOPICS["4-2"]` から重複を除去）。
  - `scripts/check-repo-rules.mjs`:
    - `RULE_NAMES` に `"hub-guide-links"` を追加（計 15 規則）。
    - `runners["hub-guide-links"](root)` の戻り値型: `{ fileCount: number; violations: string[]; excluded: string[] }`。
    - `checkRepoRules` の出力フォーマット: `excluded` が配列の規則は `<rule>: scanned <fileCount> FILES (excluded: <comma-separated IDs or none>)` を出力する。既存 14 規則の出力形式は変更しない。
  - `mise.toml`: `tasks."check:repo-rules".run` の `--only` リストに `hub-guide-links` を追加し、`mise run gate` から確実に実行されるようにする。
- **Owns**: 対応表パーサ（重複 ID・ロードマップとの全モジュール突合を含む）、ハブ URL 正規形（`https://github.com/Fukuchan77/vaz-agentic-ai-next/blob/main/<path>`）との照合、未作成モジュール除外一覧の生成。
- **Does NOT own**: ネットワーク越しでのリンク到達性検査（Out of Scope）、ローカルの `../vaz-agentic-ai-next` クローンの読み取り（CI に存在しないため禁止）、引用ブロックの本文内容や段落数によるゲート拒否（Req 2.5 はテンプレート・解説規約・人手レビューで担保し、本規則は Req 2.3 のとおりリンク文字列と対応表の一致のみを検査する）。
- **Requirements**: 2.2, 2.3, 2.4

### C5: ModuleDocsHubSections

- **Responsibility**: 全 19 モジュール解説およびテンプレート・案内文書に「本番ではどう作るか」節と対応表どおりのリンク・引用規約を備える。
- **Public interface**:
  - `docs/modules/_template.md`: `## 本番ではどう作るか` 節のひな形（転載禁止の注記、リンク一覧、引用時の 1 段落以内・出典形式）。
  - `docs/modules/1-0`〜`1-3`: 欠落していた `## 本番ではどう作るか` 節の追加。
  - `docs/modules/3-1`, `3-2`, `3-5`, `3-6`: 既存の `## 本番ではどう作るか` 節のリンクを C2 の対応表に揃える。
  - `docs/README.md`: 必須節一覧と引用規約の追記。
- **Owns**: 解説ドキュメント内の「本番ではどう作るか」節の記述。
- **Does NOT own**: 既存の完了タグ（`module/1-1`〜`module/3-6`）の書き換え（ADR-5 により既存タグは移動しない）。
- **Requirements**: 2.2, 2.5

### C6: HubApprovalCardAndDialog (`apps/web/components/safety/` + `apps/web/lib/utils.ts`)

- **Responsibility**: ハブの `ApprovalCard` を無改変コピーして表示を担わせ、`ApprovalDialog` がモーダル制御・編集不可の型境界・安全な初期フォーカスを提供する。
- **Public interface**:
  - `apps/web/lib/utils.ts`: `export { cn } from "@/components/ui/utils";`
  - `apps/web/components/safety/ApprovalCard.tsx`: ハブ `vaz-agentic-ai-next` の `apps/web/src/components/agent-ui/ApprovalCard.tsx`（commit `3f6cb3428cccf15904a4abbdbef263b570a400e4`）の無改変コピー。先頭にコピー元（リポジトリ・パス・コミット SHA）のコメントを記載する。公開型は `ApprovalCardProps` / `ApprovalCardLabels`。
  - `apps/web/components/safety/ApprovalDialog.tsx`: 既存の `ApprovalDialogProps`（`open`, `toolName`, `input`, `onApprove`, `onDeny`）を維持し、`<Dialog>` / `<DialogContent>` の中で `<ApprovalCard>` を描画する。
    - `displayArguments`: `input` をインデント付き JSON 文字列（循環参照や `undefined` にも安全な変換）に整形して渡す。
    - `editableArguments` / `onEditableArgumentsChange`: 型レベルで公開せず、`ApprovalCard` にも渡さない。
    - `labels`: `{ approve: "承認する", deny: "拒否する" }`。
    - `onOpenAutoFocus`: ダイアログ内容の ref 配下から `"拒否する"` ボタンを取得してフォーカスを当てる（Enter 誤承認防止）。
- **Owns**: 承認確認 UI の表示、モーダルの開閉・単一判断ガード、コピー元メタデータコメント。
- **Does NOT own**: 承認要求の照合・署名検証・単回消費・監査ログ記録（すべて `packages/ai-core/src/safety/` および `apps/web/lib/server/safety.ts`、`SafetyPanel.tsx` の API 通信が担う）。
- **Requirements**: 3.1, 3.2, 3.5

### C7: ThemeTokensReferenceAndSyncTest (`docs/theme-tokens.md` + `scripts/check-web-theme.test.mjs`)

- **Responsibility**: `apps/web/app/globals.css` の Tailwind v4 テーマトークン（`:root` / `.dark` のソース値と `@theme inline` の公開エイリアス・派生式）とコントラスト検査基準をハブ参照用の正本として文書化し、CSS との乖離をテストで防ぐ。
- **Public interface**:
  - `docs/theme-tokens.md`:
    - 表 1（ソース値）: `:root`（ライト）・`.dark`（ダーク）の全 19 色トークン（OKLCH 値）と `--radius`（`0.625rem`）。
    - 表 2（`@theme inline` 公開トークン）: `--color-*` エイリアスと派生 radius 式（`--radius-sm/md/lg/xl`）。
    - コントラスト検査の方法（`scripts/check-web-theme.test.mjs`、OKLCH → 線形 sRGB → WCAG 相対輝度）、基準（テキスト 8 組 >= 4.5:1、境界 3 組 >= 3:1、不透明 `outline-ring`）、検査対象外の明示（`destructive` / `background`）。
    - 変更履歴テーブル（日付、変更トークン、内容、ハブへの伝達要否（`要` / `不要`）と判断理由、および正規化トークン集合の SHA-256 フィンガープリント）。
  - `scripts/check-web-theme.test.mjs`:
    - `docs/theme-tokens.md` の 2 つの表をパースし、`apps/web/app/globals.css` の `:root`・`.dark` ブロックおよび `@theme inline` ブロックの全トークン名と値が双方向で完全一致することを検証する。
    - 変更履歴テーブルの最新行に、有効な日付・変更内容・ハブ伝達要否（`要` / `不要`）・判断理由、および `globals.css` から再計算した正規化トークン集合のフィンガープリントと一致する値が記録されていることを検証する（トークン変更時に現在値表だけでなく変更履歴と判断記録の更新も機械的に強制する）。
- **Owns**: テーマトークン仕様書、変更履歴の書式、CSS↔文書同期テスト（`:root` / `.dark` / `@theme inline`）。
- **Does NOT own**: テーマ色自体の変更（今回は既存値をそのまま文書化）、ハブ側の CSS 変更。
- **Requirements**: 3.3, 3.4

## Data Model

本機能はデータベーススキーマを変更しない。ゲート検査で扱うインメモリ構造は以下のとおり。

```mermaid
erDiagram
  CURRICULUM_MAPPING ||--o{ MODULE_HUB_TARGET : defines
  MODULE_HUB_TARGET ||--o| MODULE_DOC_RESULT : verified_against
```

| Entity | Field | Type | Notes |
|---|---|---|---|
| `CurriculumMapping` | `entries` | `Map<string, Set<string>>` | key: モジュール ID（例: `"3-1"`）、value: ハブ相対パスの集合（例: `"docs/guide/mcp.md"`） |
| `HubGuideLinksReport` | `fileCount` | `number` | 走査した既存解説ファイル数（未作成モジュールは含めない） |
| `HubGuideLinksReport` | `excluded` | `string[]` | 対応表にあるが解説ファイルが未作成のモジュール ID 一覧（昇順） |
| `HubGuideLinksReport` | `violations` | `string[]` | `<file>:<line>: <detail>` 形式の違反一覧 |
| `ThemeTokenRow` | `name` | `string` | CSS カスタムプロパティ名（`--` なし、例: `background`, `radius`） |
| `ThemeTokenRow` | `light` | `string` | `:root` の値（例: `oklch(0.985 0 0)`、`0.625rem`） |
| `ThemeTokenRow` | `dark` | `string \| null` | `.dark` の値（`radius` のみ `null` / `—`） |

## Interfaces / Contracts

### 1. `specs/curriculum/README.md`「本番実装との対応」表の書式契約

```markdown
| モジュール | ハブの対応ページ |
|---|---|
| 1-0 | AE（`docs/guide/agentic-engineering.md`） |
| 1-1 | `CLAUDE.md`、`AGENTS.md` |
...
```

- パーサは `## 本番実装との対応` 節内の Markdown テーブル行のうち、1 列目が `/^\d-\d$/` に一致する行を読む。
- 2 列目からバッククォートで囲まれたパス（`` `([^`]+)` ``）のうち、`docs/guide/` で始まるもの、または `CLAUDE.md`・`AGENTS.md` を抽出する。
- 以下のいずれかに該当する場合は対応表自体の違反として失敗させる:
  - 抽出された行数が 0 件、またはいずれかの行から有効なパスが 0 件しか取れない。
  - 同一モジュール ID が重複して出現する。
  - 同じ `specs/curriculum/README.md` 内の `## ロードマップ` 表に定義されたモジュール ID 集合と、`## 本番実装との対応` 表のモジュール ID 集合が一致しない（行の欠落・想定外 ID の混入を防ぐ）。

### 2. `hub-guide-links` 規則の検証契約

- ハブ URL プレフィックス: `https://github.com/Fukuchan77/vaz-agentic-ai-next/blob/main/`
- 各解説ファイル（`docs/modules/<id>-*.md`）について（リンク文字列と対応表の一致のみを検査し、節の存在は `check-docs.mjs`、引用規約 Req 2.5 はテンプレートと人手レビューに委ねる）:
  1. `<id>` が対応表に存在しない → 違反。
  2. `## 本番ではどう作るか` 節内の URL から上記プレフィックスに続く相対パスを抽出する（節が無い場合は抽出集合が空となり、手順 3 で全期待リンクの不足として報告される）。
  3. 対応表に定義された全パスが抽出集合に含まれること（不足 → 違反）。
  4. 抽出集合に含まれる `docs/guide/*.md`・`CLAUDE.md`・`AGENTS.md` のうち、そのモジュールの対応表にないパスが含まれないこと（余剰・ドリフト → 違反）。なお、`docs/adr/...` や `packages/...` など手法ページ以外の補助リンクは許容する。
- 出力フォーマット:
  - `excluded.length === 0`: `hub-guide-links: scanned <N> FILES (excluded: none)`
  - `excluded.length > 0`: `hub-guide-links: scanned <N> FILES (excluded: 2-1, 2-2)`

### 3. `ApprovalCard` コピー元コメントの契約（憲章 R-B 準拠）

`apps/web/components/safety/ApprovalCard.tsx` 先頭に以下形式の英語コメントを記載する（`scripts/no-spec-references.test.mjs` に抵触する spec 番号・要件 ID は記載しない）:

```ts
// Copied from vaz-agentic-ai-next: apps/web/src/components/agent-ui/ApprovalCard.tsx
// Source commit: 3f6cb3428cccf15904a4abbdbef263b570a400e4 (2026-12-13)
```

### 4. `docs/theme-tokens.md` トークン表の書式契約

`scripts/check-web-theme.test.mjs` が双方向検証できるよう、トークン表は以下の 3 表構成にする:

表 1（`:root` / `.dark` ソース値）:

```markdown
| トークン | ライト（`:root`） | ダーク（`.dark`） | 用途 |
|---|---|---|---|
| `--background` | `oklch(0.985 0 0)` | `oklch(0.16 0.01 265)` | ... |
```

表 2（`@theme inline` 公開エイリアス・派生式）:

```markdown
| 公開トークン | 定義（`@theme inline`） | 用途 |
|---|---|---|
| `--color-background` | `var(--background)` | ... |
| `--radius-sm` | `calc(var(--radius) - 4px)` | ... |
```

表 3（変更履歴、先頭行を最新とする降順）:

```markdown
| 日付 | 変更トークン | 内容 | ハブ伝達 | 判断理由 | フィンガープリント |
|---|---|---|---|---|---|
| 2026-12-30 | 初期登録 | 既存トークンを文書化 | 不要 | 値の変更なし | `<sha256-12hex>` |
```

- フィンガープリントは、`:root`・`.dark`・`@theme inline` から抽出した `(scope, name, value)` を昇順ソートして正規化した文字列の SHA-256 先頭 12 桁（小文字 16 進）とする。
- `scripts/check-web-theme.test.mjs` は、表 3 の先頭行（最新レコード）について、日付（`YYYY-MM-DD`）・変更トークン・内容・ハブ伝達（`要` または `不要`）・判断理由がいずれも非空であり、フィンガープリントが現在の `globals.css` の計算値と一致することを検証する。

## File Structure Plan

| File | Create/Modify | Responsibility |
|---|---|---|
| `specs/curriculum/README.md` | Modify | 「本番実装との対応」表を 1 行 1 モジュールの機械可読形式（1-1 を含む全 19 行）に整え、最終更新日と更新手順を追記する |
| `scripts/lib/docs-sections.mjs` | Create | Markdown の見出し解析と節抽出（`parseHeadings`, `sectionOf`）を共通モジュールとして提供する |
| `scripts/check-docs.mjs` | Modify | `scripts/lib/docs-sections.mjs` を利用し、`REQUIRED_SECTIONS` に `"本番ではどう作るか"` を追加して `4-2` の重複トピックを削除する |
| `scripts/check-docs.test.mjs` | Modify | 必須節 `"本番ではどう作るか"` の検査テストを追加し、既存テストのフィクスチャを更新する |
| `scripts/check-repo-rules.mjs` | Modify | 15 番目のリポジトリ規則 `hub-guide-links` と `excluded` 一覧出力サポートを追加する |
| `scripts/check-repo-rules.test.mjs` | Modify | `hub-guide-links` の正例・リンク不足・余剰リンク・対応表の重複/欠落/想定外 ID・未作成モジュール除外出力・0 件走査のテストを追加する |
| `mise.toml` | Modify | `tasks."check:repo-rules".run` の `--only` リストに `hub-guide-links` を追加し、gate へ結線する |
| `docs/modules/_template.md` | Modify | `## 本番ではどう作るか` 節のテンプレートと引用・出典規約を追加する |
| `docs/README.md` | Modify | 必須節一覧に「本番ではどう作るか」、引用規約、および `docs/theme-tokens.md` への案内を追記する |
| `docs/modules/1-0-intro.md` | Modify | `## 本番ではどう作るか` 節（AE リンク）を追加する |
| `docs/modules/1-1-dev-environment.md` | Modify | `## 本番ではどう作るか` 節（`CLAUDE.md` / `AGENTS.md` リンク）を追加し、表中の `check:repo-rules` 規則数を 15 規則に更新する |
| `docs/modules/1-2-ai-sdk-core-and-tools.md` | Modify | `## 本番ではどう作るか` 節（PE・LE リンク）を追加する |
| `docs/modules/1-3-structured-output-and-summaries.md` | Modify | `## 本番ではどう作るか` 節（PE リンク）を追加する |
| `docs/modules/3-1-aci-and-mcp.md` | Modify | `## 本番ではどう作るか` 節に不足している HE（`harness-engineering.md`）リンクを補う |
| `docs/modules/3-2-helpdesk-agent.md` | Modify | `## 本番ではどう作るか` 節のリンクを対応表どおり AE・HE に揃える |
| `docs/modules/3-5-requirements-interview.md` | Modify | `## 本番ではどう作るか` 節に不足している HE（`harness-engineering.md`）リンクを補う |
| `docs/modules/3-6-marketing-support.md` | Modify | `## 本番ではどう作るか` 節に不足している HE（`harness-engineering.md`）リンクを補う |
| `docs/modules/4-4-safety-and-observability.md` | Modify | `ApprovalDialog` がハブからコピーした `ApprovalCard` を包む構成であることを解説と所在表に追記する |
| `apps/web/lib/utils.ts` | Create | `@/components/ui/utils` の `cn` を再 export し、`components.json` とハブ部品の import を整合させる |
| `apps/web/components/safety/ApprovalCard.tsx` | Create | ハブの `ApprovalCard.tsx`（commit `3f6cb3428cccf15904a4abbdbef263b570a400e4`）をコピー元コメント付きで無改変コピーする |
| `apps/web/components/safety/ApprovalCard.test.tsx` | Create | `ApprovalCard` の表示・操作・非編集状態の単体テストを追加する |
| `apps/web/components/safety/ApprovalDialog.tsx` | Modify | Radix `<Dialog>` 内で `ApprovalCard` を包む薄いラッパーへ改め、編集系 props を除外しつつ初期フォーカスと単一判断ガードを維持する |
| `apps/web/components/safety/ApprovalDialog.test.tsx` | Modify | `ApprovalCard` 経由の描画・編集用 textarea 不在・既存モーダル契約を検証するテストを追加・更新する |
| `docs/theme-tokens.md` | Create | Tailwind v4 テーマトークン一覧（`:root` / `.dark` 値と `@theme inline` 公開エイリアス・派生式）、コントラスト比検査の方法と基準、変更履歴を文書化する |
| `scripts/check-web-theme.test.mjs` | Modify | `docs/theme-tokens.md` の 2 つのトークン表と `apps/web/app/globals.css`（`:root`・`.dark`・`@theme inline`）の双方向一致、および変更履歴最新行のハブ伝達判断・フィンガープリント一致を検査するテストを追加する |
| `AGENTS.md` | Modify | `check:repo-rules` の規則数を 15 規則（`hub-guide-links` 追加）に更新する |
| `.sdd/steering/tech.md` | Modify | `check:repo-rules` の規則数を 15 規則（`hub-guide-links` 追加）に更新する |
| `.sdd/steering/structure.md` | Modify | `docs/theme-tokens.md`、`scripts/lib/docs-sections.mjs`、`apps/web/lib/utils.ts`、`ApprovalCard.tsx` の配置を追記する |

## Error Handling & Edge Cases

- `specs/curriculum/README.md` が存在しない、`## 本番実装との対応` テーブルから 0 行しかパースできない、モジュール ID が重複している、または `## ロードマップ` のモジュール集合と一致しない → `hub-guide-links` が違反を報告して失敗する（Req 2.1, 2.3）。
- `docs/modules/` に一致する解説ファイルが 0 件 → `fileCount: 0` となり `checkRepoRules` の非空検査で失敗する（Req 2.3）。
- 対応表に存在するモジュール ID の解説ファイルが未作成 → 走査対象と `fileCount` から除外し、`excluded` に昇順で列挙して標準出力に表示する（Req 2.4）。
- 解説ファイルに `## 本番ではどう作るか` 節がない → `check-docs.mjs` が必須節欠落を報告し、`hub-guide-links` は期待リンク不足として報告する（Req 2.2, 2.3）。
- 解説ファイルの節内に、表に定義されたハブページへのリンクが欠けている、または表にない `docs/guide/*.md` へのリンクがある → `hub-guide-links` がファイル名と不足/余剰パスを報告して失敗する（Req 2.2, 2.3）。
- 解説ファイルにハブ本文を引用する場合（Req 2.5） → テンプレートと `docs/README.md` の規約（1 段落以内、リポジトリ・パス・確認日の出典記載）に従い、人手レビューで確認する（`hub-guide-links` は Req 2.3 の範囲を超えないよう引用内容による拒否を行わない）。
- `ApprovalDialog` の `input` が `undefined`・プリミティブ・オブジェクト・循環参照を含む値 → 安全な JSON 文字列化ヘルパでプレーンテキスト化し、HTML マークアップとして解釈させずに `ApprovalCard` の `displayArguments` へ渡す（Req 3.1, 3.2）。
- `ApprovalDialog` で承認ボタン押下後にダイアログが閉じる、または連続クリック・Escape が発生する → `decided` ref により 1 回の要求につき `onApprove` または `onDeny` のいずれか 1 回のみ呼ばれる（Req 3.2）。
- `apps/web/app/globals.css` のトークン追加・変更・削除時に `docs/theme-tokens.md` のトークン表または変更履歴（日付・ハブ伝達要否・理由・フィンガープリント）が未更新 → `scripts/check-web-theme.test.mjs` が不一致を検出して `mise run gate` を失敗させる（Req 3.3, 3.4）。
- 新規・変更ファイル（`docs/`、`apps/`、`scripts/`）に spec 番号や要件 ID を誤記 → `scripts/no-spec-references.test.mjs` が検出して失敗する（憲章 1.2.0 R-B）。

## Constitution Compliance

| Principle | Status | Notes |
|---|---|---|
| 1. ワークフローとエージェントを峻別する | ✅ | LLM 呼び出しやエージェントループを追加しない |
| 2. エージェントループは必ず止まり、止まった理由を語る | ✅ | エージェント構成を変更しない |
| 3. 品質ゲートは決定論的で、空振りしない | ✅ | `hub-guide-links` はネットワーク不使用・ローカルハブ非参照・0 件走査失敗・未作成モジュール非カウントを満たす |
| 4. テストを先に書く | ✅ | 各検査規則・`ApprovalCard`・`ApprovalDialog`・テーマ同期テストを RED→GREEN→REFACTOR で実装する |
| 5. 型で境界を固定する | ✅ | `any` 不使用。`ApprovalDialog` は `editableArguments` を型レベルで受け付けない |
| 6. 被害範囲を最小にする | ✅ | 承認の照合・署名・単回消費・監査はサーバー側に留め、`ApprovalCard` / `ApprovalDialog` は表示専念とする |
| 7. 秘密情報とサプライチェーンを守る | ✅ | 新規依存なし、秘密情報の取り扱い変更なし |
| 8. 事実は実測で確定する | ✅ | ハブの `ApprovalCard.tsx`（commit `3f6cb3428cccf15904a4abbdbef263b570a400e4`）、`docs/guide/` 8 ページ、既存 19 解説のリンク実態を実測して反映 |
| 9. 段階ゲートを飛ばさない | ✅ | M1〜M4 完了後の横断整備。承認チェックポイントを経て tasks・実装へ進む |
| 10. 依存は plan に宣言してから追加する | ✅ | 新規の第三者依存・インフラ追加なし |
| 11. 教材はテストに裏付けられる | ✅ | `docs:check` と `check:repo-rules` の双方で解説の構造・ハブリンクを機械検査する |
| Governance R-B（spec 参照禁止） | ✅ | 成果物（`docs/theme-tokens.md`, `ApprovalCard.tsx`, `scripts/` 等）に spec 番号・要件 ID を記載しない |

## Requirements Traceability

| Requirement ID | Component(s) |
|---|---|
| 1.1 | C1 |
| 1.2 | C1 |
| 1.3 | C1 |
| 1.4 | C1 |
| 1.5 | C1 |
| 2.1 | C2, C4 |
| 2.2 | C3, C4, C5 |
| 2.3 | C3, C4 |
| 2.4 | C4 |
| 2.5 | C5 |
| 2.6 | C2 |
| 3.1 | C6 |
| 3.2 | C6 |
| 3.3 | C7 |
| 3.4 | C7 |
| 3.5 | C6 |
