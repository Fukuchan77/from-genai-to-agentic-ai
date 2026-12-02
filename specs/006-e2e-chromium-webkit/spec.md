# 006-e2e-chromium-webkit

ハブ `vaz-agentic-ai-next` の spec 013 に合わせ、Playwright E2E のブラウザを Chromium と WebKit(Safari)の 2 系にする。承認者は GitHub アカウント `Fukuchan77`。

## 背景

- クラウドのサンドボックスでは Firefox が起動せず、Playwright 1.65 では Firefox が axe を使う a11y E2E で "Page crashed" になった。そのため `@playwright/test` を 1.64.1、`@axe-core/playwright` を 4.14.0 に据え置いていた。

## Requirements

- **R1**: `apps/web/playwright.config.ts` の projects は `chromium` と `webkit` のみ。
- **R2**: `mise run test:e2e` の既定の project も `chromium,webkit`。
- **R3**: CI の `e2e` ジョブの matrix は `[chromium, webkit]`。
- **R4**: `.sdd/steering/tech.md` の品質目標を「Chrome / Safari」にする。過去の spec・レビューの Firefox の記述は履歴として変えない。

## Follow-up

- Firefox を外したので、Playwright / axe の据え置き(1.64.1 / 4.14.0)は解除できる見込み。別 PR で最新へ上げて a11y E2E を確認する。

## Traceability

| Requirement | 変更 | 検証 |
|---|---|---|
| R1 | `apps/web/playwright.config.ts` | CI `E2E (chromium)` / `E2E (webkit)` |
| R2 | `mise.toml` | `mise run test:e2e` |
| R3 | `.github/workflows/ci.yml` | CI のジョブ一覧 |
| R4 | `.sdd/steering/tech.md` | レビュー |
