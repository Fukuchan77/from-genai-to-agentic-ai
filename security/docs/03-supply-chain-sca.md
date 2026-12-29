# 03. サプライチェーン防御（SCA・SBOM・パッケージ公開）

OWASP Top 10:2025 では「A03 Software Supply Chain Failures」として独立したカテゴリになりました。Shai-Hulud が示したように、対策は**脆弱性の検出（audit）だけでは足りません**。悪性の新版を**入れない**、インストール時に**実行させない**、公開用の**トークンを持たない**、の3つが必要です。

## 1. pnpm（11 / 12）

### バージョンの状況（2026-12-29 時点）
- **pnpm 12 系**：12.31.x が最新で、npm の `latest` タグも **12 系**を指しています。系を固定して更新するときは `pnpm self-update latest-12` を使います。
- **pnpm 11 系**：11.29.x が提供中です（`latest-11` タグ）。Node.js 22 以上が必要です。
- 11 系で、**`package.json` の `pnpm` フィールドは読まれなくなりました**。設定は `pnpm-workspace.yaml` に書きます。`.npmrc` は認証とレジストリの設定専用です。
- 12 系では、`pnpm-workspace.yaml` に未知の設定があると警告が出ます。`packageManager` で固定したバージョンと一致している場合は `ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS` で失敗するので、typo に注意してください。

### 旧版から変わった設定名

| 旧版（v9/v10） | 現行（v11/v12） |
|---|---|
| `package.json` → `pnpm.overrides` | `pnpm-workspace.yaml` → `overrides` |
| `onlyBuiltDependencies` | `allowBuilds`（パッケージ名をキーにした真偽値のマップ） |
| `auditConfig.ignoreCves` | **廃止**。`audit.ignore` に GHSA ID を書く（v11.16 以降。v12 では旧名 `auditConfig.ignoreGhsas` も動くが非推奨） |
| `auditLevel` | `audit.level`（旧名も v12 で動くが非推奨） |
| – | `minimumReleaseAge`（v11 の既定は 1440 分＝1日）、`trustPolicy: no-downgrade`、`blockExoticSubdeps`、`strictDepBuilds` |

雛形は [`config/pnpm/pnpm-workspace.yaml`](../config/pnpm/pnpm-workspace.yaml) にあります。

### コマンド

```bash
pnpm install --frozen-lockfile              # CI では lockfile と一致しない場合に失敗させる
pnpm audit --audit-level high --prod        # 本番依存のうち high 以上で失敗させる
pnpm audit --fix=update --interactive       # lockfile の更新で修正する（overrides を増やさない）
pnpm audit --ignore GHSA-xxxx-xxxx-xxxx     # 例外を audit.ignore に記録する。理由と期限をコメントで残す
pnpm sbom --help                            # SBOM（CycloneDX / SPDX）を出力する。フラグはバージョンごとに確認
```

## 2. npm パッケージを公開する側の対策

- npm の **classic トークンは 2025-12-09 にすべて失効**しました。`npm login` で得られるのは2時間のセッショントークンです。
- 書き込み権限のある granular トークンは、2FA 必須・最大90日が既定です。2FA をバイパスできるトークンによる直接 publish も制限される予定です（GitHub は 2027年1月を目標としています）。
- **推奨は Trusted Publishing（OIDC）** です。長期トークンが不要になり、provenance（来歴情報）も自動で付きます。

出典: https://github.blog/changelog/2025-12-09-npm-classic-tokens-revoked-session-based-auth-and-cli-token-management-now-available/

## 3. Python：pip-audit と uv audit

| ツール | 状況 | 使い方 |
|---|---|---|
| pip-audit 2.10.x | 安定版。Python 3.10 以上 | `-s osv`（OSV を参照）、`--desc`、`-f json` / `cyclonedx-json`、`--fix --dry-run` |
| `uv audit` | **プレビュー機能**（2026-06 に追加） | OSV を参照する。`UV_MALWARE_CHECK=1 uv sync` で sync 時に OSV の悪性パッケージ情報（MAL）と照合する |

> ⚠ `uv audit` には、OSV の応答件数が不足したときに「脆弱性なし」で終了コード 0 を返すバグ報告があります（astral-sh/uv#22102）。**CI の唯一のゲートにはせず**、pip-audit と併用してください。

```bash
# requirements.txt の場合
pip-audit -r requirements.txt -s osv --desc on -f json -o pip-audit.json
pip-audit -r requirements.txt --fix --dry-run      # CI で自動 --fix はしない。修正案の確認だけにする

# uv プロジェクトの場合
uv audit --locked --preview-features audit-command
UV_MALWARE_CHECK=1 uv sync --locked
uv export --format requirements-txt -o requirements.txt && uvx pip-audit -r requirements.txt   # クロスチェック
```

## 4. 補完ツールと SBOM

| 用途 | ツール | 注意 |
|---|---|---|
| 多言語の SCA | OSV-Scanner（`google/osv-scanner-action`） | – |
| 依存の自動更新 | Dependabot（`cooldown` を設定）、Renovate（`minimumReleaseAge`） | 公開直後の版を避けるため、**3日程度のクールダウン**を推奨（公開された悪性版の多くは数時間〜十数時間で取り下げられる。7日は最も保守的な選択） |
| SBOM | `pnpm sbom`、Syft、CycloneDX / SPDX | 生成した SBOM はリリース成果物と一緒に保管する |
| コンテナ・IaC | Trivy、Checkov | ⚠ **Trivy は 2026-03 に侵害歴があります**（v0.69.4 と Action のタグ書き換え）。使い続ける場合は、修正後の版を SHA またはダイジェストで固定し、2026-03-19〜20 の CI 実行ログを監査してください |

クールダウンは次の3点で揃えます（[hub の方針](https://github.com/Fukuchan77/vaz-agentic-ai-next/blob/main/docs/dependency-policy.md)と同じ考え方）。

- pnpm の `minimumReleaseAge`（4320分）、uv の `exclude-newer`（3 days）、Dependabot の `cooldown.default-days`（3）。
- Dependabot の security updates は cooldown の対象外です。一方、pnpm と uv のネイティブ設定は修正版も止めます。緊急の修正は `minimumReleaseAgeExclude` / `exclude-newer-package` で対象パッケージだけを、期限とコメントつきで例外にし、導入後に外します。
- クールダウンはタイポスクワットや長期潜伏型の侵害には効きません。`trustPolicy: no-downgrade` や `strictDepBuilds` と併用します。

本リポジトリの [`security-sca.yml`](../../.github/workflows/security-sca.yml) で pip-audit と pnpm audit を実行しています。
