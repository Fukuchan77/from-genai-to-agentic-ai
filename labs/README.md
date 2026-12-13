# labs/

学習用の小さなプロジェクトを、独立した pnpm ルートとして置く場所です。ルートのワークスペース(`apps/*`、`packages/*`)には入りません。

| ディレクトリ | 内容 | 入口 |
|---|---|---|
| [`genai-lab-ts/`](./genai-lab-ts/README.md) | 初学者向けハンズオン。1 つの Next.js アプリで、LLM 呼び出しから承認つきツール呼び出しまでを 8 段で学ぶ。本リポジトリの前段 | [`genai-lab-ts/README.md`](./genai-lab-ts/README.md) |

## 使い方

```bash
cd labs/genai-lab-ts
mise install
pnpm install --frozen-lockfile
mise run verify        # ラボのゲート(lint・型・モデル ID・秘密情報・テスト・E2E smoke)
```

- ラボには専用の `mise.toml`、lockfile、pnpm の設定があります。ルートの `mise run gate` はラボを走らせません。ラボの CI は
  [`.github/workflows/lab-ci.yml`](../.github/workflows/lab-ci.yml)(ラボかこのファイルが変わった PR では、ルートの `ci.yml` が呼び出し、結果は必須チェック `CI status` に入る。main への push は直接動く)です。
- Git フックはリポジトリの `.githooks/` です。ラボで `lefthook install` は使いません(`core.hooksPath` が設定済みのため)。
- 経緯は [`specs/007-genai-lab-import/spec.md`](../specs/007-genai-lab-import/spec.md) にあります。
