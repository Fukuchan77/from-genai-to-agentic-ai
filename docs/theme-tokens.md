# テーマトークン仕様（Tailwind v4）

`apps/web/app/globals.css` に定義された Tailwind v4 のテーマトークンとコントラスト検査基準の正本です。統合ハブ `vaz-agentic-ai-next` が色設計とコントラスト基準を参照する元として管理します。

`apps/web/app/globals.css` のトークンを追加・変更・削除したときは、この文書のトークン表と「変更履歴」（日付、変更トークン、内容、ハブへの伝達要否、判断理由、正規化トークン集合のフィンガープリント）をあわせて更新します。文書と CSS の一致は `scripts/check-web-theme.test.mjs`（`mise run gate` の `test` 段）が自動で検査します。

## ソース値（:root / .dark）

ライトテーマ（`:root`）とダークテーマ（`.dark`）の CSS カスタムプロパティ定義です。色トークンは OKLCH 空間で定義しています。

| トークン | ライト（`:root`） | ダーク（`.dark`） | 用途 |
|---|---|---|---|
| `--radius` | `0.625rem` | — | 基本角丸サイズ |
| `--background` | `oklch(0.985 0 0)` | `oklch(0.16 0.01 265)` | ページ背景 |
| `--foreground` | `oklch(0.18 0.01 265)` | `oklch(0.97 0.005 265)` | ページ基本文字色 |
| `--card` | `oklch(1 0 0)` | `oklch(0.21 0.015 265)` | カード背景 |
| `--card-foreground` | `oklch(0.18 0.01 265)` | `oklch(0.97 0.005 265)` | カード内文字色 |
| `--popover` | `oklch(1 0 0)` | `oklch(0.21 0.015 265)` | ポップオーバー・ダイアログ背景 |
| `--popover-foreground` | `oklch(0.18 0.01 265)` | `oklch(0.97 0.005 265)` | ポップオーバー・ダイアログ内文字色 |
| `--primary` | `oklch(0.25 0.03 265)` | `oklch(0.82 0.04 255)` | 主要アクション背景 |
| `--primary-foreground` | `oklch(0.985 0 0)` | `oklch(0.18 0.02 265)` | 主要アクション文字色 |
| `--secondary` | `oklch(0.93 0.01 265)` | `oklch(0.28 0.02 265)` | 補助アクション背景 |
| `--secondary-foreground` | `oklch(0.23 0.02 265)` | `oklch(0.95 0.005 265)` | 補助アクション文字色 |
| `--muted` | `oklch(0.94 0.01 265)` | `oklch(0.27 0.015 265)` | 控えめな背景（コード・補足領域） |
| `--muted-foreground` | `oklch(0.43 0.02 265)` | `oklch(0.73 0.02 265)` | 補足テキスト文字色 |
| `--accent` | `oklch(0.91 0.03 245)` | `oklch(0.32 0.05 250)` | ホバー・選択状態の強調背景 |
| `--accent-foreground` | `oklch(0.22 0.03 265)` | `oklch(0.97 0.005 265)` | 強調領域の文字色 |
| `--destructive` | `oklch(0.48 0.18 28)` | `oklch(0.69 0.16 25)` | 破壊的操作・エラー背景 |
| `--destructive-foreground` | `oklch(0.985 0 0)` | `oklch(0.16 0.01 265)` | 破壊的操作・エラー文字色 |
| `--border` | `oklch(0.62 0.015 265)` | `oklch(0.53 0.02 265)` | 境界線 |
| `--input` | `oklch(0.62 0.015 265)` | `oklch(0.53 0.02 265)` | 入力欄の枠線 |
| `--ring` | `oklch(0.25 0.04 255)` | `oklch(0.9 0.03 255)` | フォーカスリング |

## 公開トークン（@theme inline）

Tailwind v4 の `@theme inline` ブロックでユーティリティクラスへ公開するエイリアスと派生角丸の定義です。

| 公開トークン | 定義（`@theme inline`） | 用途 |
|---|---|---|
| `--color-background` | `var(--background)` | `bg-background` 等 |
| `--color-foreground` | `var(--foreground)` | `text-foreground` 等 |
| `--color-card` | `var(--card)` | `bg-card` 等 |
| `--color-card-foreground` | `var(--card-foreground)` | `text-card-foreground` 等 |
| `--color-popover` | `var(--popover)` | `bg-popover` 等 |
| `--color-popover-foreground` | `var(--popover-foreground)` | `text-popover-foreground` 等 |
| `--color-primary` | `var(--primary)` | `bg-primary` 等 |
| `--color-primary-foreground` | `var(--primary-foreground)` | `text-primary-foreground` 等 |
| `--color-secondary` | `var(--secondary)` | `bg-secondary` 等 |
| `--color-secondary-foreground` | `var(--secondary-foreground)` | `text-secondary-foreground` 等 |
| `--color-muted` | `var(--muted)` | `bg-muted` 等 |
| `--color-muted-foreground` | `var(--muted-foreground)` | `text-muted-foreground` 等 |
| `--color-accent` | `var(--accent)` | `bg-accent` 等 |
| `--color-accent-foreground` | `var(--accent-foreground)` | `text-accent-foreground` 等 |
| `--color-destructive` | `var(--destructive)` | `bg-destructive` 等 |
| `--color-destructive-foreground` | `var(--destructive-foreground)` | `text-destructive-foreground` 等 |
| `--color-border` | `var(--border)` | `border-border` 等 |
| `--color-input` | `var(--input)` | `border-input` 等 |
| `--color-ring` | `var(--ring)` | `outline-ring` / `ring-ring` 等 |
| `--radius-sm` | `calc(var(--radius) - 4px)` | 小角丸 |
| `--radius-md` | `calc(var(--radius) - 2px)` | 中角丸 |
| `--radius-lg` | `var(--radius)` | 標準角丸 |
| `--radius-xl` | `calc(var(--radius) + 4px)` | 大角丸 |

## コントラスト比の検査方法と基準

`scripts/check-web-theme.test.mjs` が、`apps/web/app/globals.css` の `:root` と `.dark` から OKLCH 値を抽出し、OKLCH → 線形 sRGB → WCAG 相対輝度へ変換してコントラスト比を計算します（実行コマンド: `mise run test` または `mise exec -- pnpm exec vitest run scripts/check-web-theme.test.mjs`）。

- **テキスト対（8 組、ライト・ダークとも 4.5:1 以上 / WCAG AA 通常テキスト基準）**:
  - `background` / `foreground`
  - `card` / `card-foreground`
  - `popover` / `popover-foreground`
  - `primary` / `primary-foreground`
  - `secondary` / `secondary-foreground`
  - `muted` / `muted-foreground`
  - `accent` / `accent-foreground`
  - `destructive` / `destructive-foreground`
- **非テキスト境界対（3 組、ライト・ダークとも 3:1 以上 / WCAG AA 非テキスト基準）**:
  - `background` / `border`
  - `background` / `input`
  - `background` / `ring`
- **フォーカスリングの不透明性**: `@layer base` の `*` 規則で `@apply border-border outline-ring;` を適用し、`outline-ring/<alpha>` のような半透明指定を使わないことで、トークン値どおりのコントラスト比を保つことを検査します。
- **自動検査の対象外**: `destructive` を `background` 上の文字色や枠線として単独使用する組み合わせ（`destructive` / `background`）は、現在の自動コントラスト検査の対象外です。破壊的アクションのテキストには `destructive` 背景と `destructive-foreground` 文字色の組を使用します。

## 変更履歴

先頭行を最新（降順）として記録します。フィンガープリントは `:root`・`.dark`・`@theme inline` の全宣言を `scope|name|value` 形式で昇順ソートし、改行結合した文字列の SHA-256 先頭 12 桁（小文字 16 進）です。トークンを変更した際は、この表の先頭に新しい行を追加し、ハブ（`vaz-agentic-ai-next`）へ伝達する必要があるか（`要` / `不要`）とその理由を必ず記録します。

| 日付 | 変更トークン | 内容 | ハブ伝達 | 判断理由 | フィンガープリント |
|---|---|---|---|---|---|
| 2026-12-30 | 初期登録 | `apps/web/app/globals.css` の既存トークンとコントラスト検査基準を正本として文書化 | 不要 | 既存の CSS トークン値に変更はないため | `0b6065948706` |
