# 008-secure-dev-import — secure-dev-roadmap を `security/` に統合する

ハブの `docs/adr/0014-repository-structure.md` と spec `017`(段階 C2)の実装記録。ハブのパスは他リポジトリのため、リンクにせずコードスパンで書く。
前段の統合は [`007-genai-lab-import`](../007-genai-lab-import/spec.md)。

## 背景

`secure-dev-roadmap` は中身がロードマップ文書とハンズオンで、学習の性格が強い。ハブとの文書参照は 2 件だけで結合は薄い。
承認者(GitHub アカウント `Fukuchan77`、2026-12-13)が、版方針の区分を本番から**学習**へ移し、本リポジトリの `security/` に統合すると決めた。

## Requirements

- **R1 (履歴の保持)**: `git subtree add` を squash なしで使い、全履歴を `security/` に取り込む。squash と rebase は使わない(コミット SHA と gitleaks の指紋を保つため)。
- **R2 (独立したルート)**: `security/` は自分の `mise.toml`、`examples/python-api`(uv)、`examples/ts-api`(pnpm、`minimumReleaseAge: 4320`)を持つ独立したルートのまま。ルートのワークスペースには入れず、ルートの `biome.json` は `security` を対象外にする。3 日クールダウン(pnpm 4320 分、uv `exclude-newer = "3 days"`、Dependabot 3 日)は 3 つを同じ値に保つ。
- **R3 (CI の移設)**: ワークフローを `.github/workflows/security-ci.yml`、`security-sca.yml`、`security-dast.yml` に移し、`security/` を作業ディレクトリにする。`security-ci.yml` の集約ジョブは `Security CI status`。gitleaks のジョブは、ルートの `Secret scan`(全履歴、ルートの `.gitleaks.toml`)に統合して外す。CodeQL はルートのものに `python` を足す。`security-ci.yml` はパスで絞らない(速く、必ず報告するため)が、ルートの `CI status` とは別なので、必須にするにはルールセットへ登録が要る。
- **R4 (Dependabot)**: ルートの `.github/dependabot.yml` に、`/security/examples/python-api`(uv)、`/security/examples/ts-api`(npm)、`/security/labs`(docker-compose)の 3 エントリをクールダウン 3 日で足す。github-actions はルートの既存エントリが見る。
- **R5 (gitleaks)**: 旧 `.gitleaks.toml` の許可リスト(crAPI の固定 SHA の 1 行)をルートの `.gitleaks.toml` に移す。`gitleaks git` は全コミットを読むため、パスの正規表現は `security/` ありとなしの両方に一致させる。単数形の `[allowlist]` を保つ。
- **R6 (zizmor)**: ルートの `.github/zizmor.yml` で `dependabot-cooldown` のしきい値をリポジトリの方針の 1 日にする(無効化ではなく、方針と同じ値)。`security/` の依存は 3 日のまま、しきい値より上にある。
- **R7 (文書)**: `security/README.md` の先頭に旧パスと今のパスの対応表を置く。`README.md` と `AGENTS.md` に新しい場所を書く。`security/docs/` 本文のうち、ワークフローへのリンクと旧パスの記述は後続の PR で今のパスに書き換えた。`.sdd/` の記録(脅威モデル、レビュー、判断台帳)は当時のまま残し、脅威モデルの先頭に注記を足した。

## Non-Functional Requirements

- **NFR-1**: ルートの `biome ci`、`check:repo-rules`(`actions-pinned` が新しいワークフローを数える)、`check:model-ids`、`docs:check`、`vitest` が緑のまま。
- **NFR-2**: `gitleaks git`(全履歴)で検出なし。
- **NFR-3**: `zizmor`(`.github/` 全体、`min-severity: low`)で検出なし。

## Out of Scope / Future Work

- (完了)`security/docs/` 本文の旧ワークフロー名・旧パスの書き換え。`.sdd/` の記録は当時のまま。
- 旧 `secure-dev-roadmap` の archive(README で誘導する PR を先に入れる)。リポジトリ名の変更と archive は所有者の操作。
- ハブの `docs/dependency-policy.md` §9.1 / §9.4 / §9.5 の区分変更(spec `017` の段階 C3)。それまで、ハブは本リポジトリを「本番」と書いている。

## Verification

- ルート: `pnpm exec biome ci .`、`node scripts/check-repo-rules.mjs`、`node scripts/check-model-ids.mjs`、`node scripts/check-docs.mjs`、`pnpm exec vitest run`、`gitleaks git`、`zizmor .github`。
- `security/examples/ts-api`: `pnpm test`(24 件)、`typecheck`、`check`。`security/examples/python-api` のテストは Python 3.14 が要るため、CI の `security-ci` で確認する。
