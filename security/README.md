# secure-dev-roadmap

> **このディレクトリは、旧 `secure-dev-roadmap` リポジトリです(2026-12-13 に履歴ごと `from-genai-to-agentic-ai` の `security/` へ統合)。**
> GitHub は根の `.github/` と `.gitleaks.toml` だけを読むため、次のファイルは移りました。本文中の旧パスは、この表で読み替えてください。
>
> | 旧パス | 今のパス |
> |---|---|
> | `.github/workflows/ci.yml` | `.github/workflows/security-ci.yml`(集約ジョブは `Security CI status`。gitleaks のジョブは根の `Secret scan` に統合) |
> | `.github/workflows/sca.yml` | `.github/workflows/security-sca.yml` |
> | `.github/workflows/dast.yml` | `.github/workflows/security-dast.yml` |
> | `.github/workflows/codeql.yml` | `.github/workflows/codeql.yml`(根のもの。`python` を足した) |
> | `.github/dependabot.yml` | 根の `.github/dependabot.yml`(`/security/...` の 3 エントリ。クールダウンは 3 日のまま) |
> | `.github/zizmor.yml` | 根の `.github/zizmor.yml`(しきい値は根の方針の 1 日。`security/` の依存は 3 日のまま) |
> | `.gitleaks.toml` | 根の `.gitleaks.toml`(許可リストのパスは `security/` あり・なしの両方に一致) |
>
> 経緯は `specs/008-secure-dev-import/spec.md`、版方針の区分は学習(3 日クールダウンは `security/` の pnpm・uv・Dependabot で維持)です。
> `mise` のコマンドは `security/` で実行します(`cd security && mise run gate`)。

企業を狙ったサイバー攻撃・情報漏えいへの対策を、**理解（学習）→ 実装 → 検知** の順で身につけるための学習ロードマップと実装リファレンスです。
「体系的セキュリティ学習ロードマップ＆実践ガイド」を **2026年10月11日時点** の一次情報で検証し、その結果を反映しました。

> 検証日: 2026-10-11 ／ 何を検証し、何が未確認かは [docs/verification-log.md](docs/verification-log.md) にまとめています。

---

## どこから読むか

1. セキュリティの基礎が初めて: [基礎編 docs/foundations/](docs/foundations/README.md)(F0 から)。
2. 開発者として実装・CI を固めたい: クイックスタート → Phase 3〜4(サプライチェーン、CI/CD)。
3. AI エージェントを作る: Phase 6([docs/06](docs/06-ai-agent-security.md))。

## 関連リポジトリ

AI アプリ開発の学習パスの一部です。順序は genai-lab-ts → from-genai-to-agentic-ai → vaz-agentic-ai-next です。

- [genai-lab-ts](https://github.com/Fukuchan77/genai-lab-ts): 8 段のハンズオン(初学者向け)
- [from-genai-to-agentic-ai](https://github.com/Fukuchan77/from-genai-to-agentic-ai): 19 モジュールの学習パス。`specs/curriculum/security.md` は本リポジトリの内容を踏まえたセキュリティ補講
- [vaz-agentic-ai-next](https://github.com/Fukuchan77/vaz-agentic-ai-next): 本番の統合ハブ。OWASP の対応表と実装・テストの対応を持つ

## ロードマップ

**情報セキュリティを基礎から学ぶ場合は、[基礎編（docs/foundations/）](docs/foundations/README.md) から始めてください。** NIST・CISA・ENISA・NCSC-UK・CERT-FR/ANSSI・IPA の一次情報だけを根拠に、概念・フレームワーク・基本対策・認証・脆弱性管理・インシデント対応を学べます（2026-11-27 確認）。

```text
Foundations         docs/foundations  F0 学び方と IPA 教材・ツール / F1 基本概念 / F2 NIST CSF 2.0・CAF 4.0・CPG 2.0
                                      F3 基本対策（Cyber Essentials・IPA 6か条・ANSSI 42対策） / F4 NIST SP 800-63-4
                                      F5 脆弱性管理（KEV・SSVC・CERT-FR） / F6 NIST SP 800-61r3 / F7 SSDF・Secure by Design
Phase 0  脅威の理解        docs/00  JPCERT-AT-2026-0030 / 金融庁ITレジリエンス / IPA 10大脅威2026 / 主要事例
Phase 1  攻撃者視点の獲得   docs/01  Black Hat Python 2nd（許可された演習環境に限る）
Phase 2  標準と脅威モデル   docs/02  OWASP Top 10:2025 / API Security Top 10:2023
Phase 3  サプライチェーン   docs/03  pnpm 11/12・npm Trusted Publishing・pip-audit・uv audit・SBOM
Phase 4  CI/CDハードニング  docs/04  SHA固定・最小権限・zizmor・harden-runner・Dependabot cooldown
Phase 5  DAST              docs/05  ZAP Baseline / API scan / Automation Framework
Phase 6  AI・エージェント   docs/06  LLM Top 10 2025 / Agentic Top 10 2026 / Agent Governance Toolkit
Phase 7  防御設定           docs/07  Nginx・JWT（RFC 8725）・OAuth（RFC 9700）・パスキー
Phase 8  検知と初動         docs/08  振る舞い検知クエリ・Sigma・IOC 運用
Hands-on 4週間プラン       docs/09
```

## ディレクトリ構成

```text
docs/foundations/     基礎編（F0〜F7）。公的機関の一次情報に基づく基礎学習
docs/                 学習ドキュメント（00〜09、参考リポジトリ一覧、検証ログ）
examples/python-api/  BOLA / BFLA / マスアサインメント / ページング上限の実装例（uv プロジェクト。テストは標準ライブラリのみ）
examples/ts-api/      同じ実装例の TypeScript 版（pnpm。実行時の依存ゼロ、node:test）
config/nginx/         API ゲートウェイの設定例
config/pnpm/          サプライチェーン対策を入れた pnpm-workspace.yaml の雛形
config/zap/           ZAP のルールファイルと Automation Framework の定義
detection/            ログ検知クエリ（SQL）と Sigma ルール
labs/                 Juice Shop と ZAP の演習用 compose（127.0.0.1 バインド）、crAPI の手順
.github/              SHA固定の CI・SCA・DAST ワークフローと Dependabot 設定
mise.toml             ランタイム（Python / uv / Node / pnpm）の固定版と開発タスク
```

## クイックスタート

```bash
# 0) ランタイムと依存のセットアップ（mise が mise.toml の固定版の Python / uv / Node / pnpm を入れる）
mise install
mise run setup        # uv sync --locked と pnpm install --frozen-lockfile

# 1) 実装例の lint・テスト・型チェック（タスク一覧は mise tasks）
mise run gate         # check と audit をまとめた完了前の標準ゲート
mise run check        # lint / test:py / test:ts / typecheck
mise run lint         # ruff（Python）と Biome（TypeScript / JSON）。ファイルは変更しない
mise run format       # ruff と Biome の安全な自動修正と整形を適用する
mise run audit        # pip-audit（uv.lock）と pnpm audit
mise run outdated     # ランタイムとライブラリの新しい版を確認

# 2) 演習環境（必ずローカルのみにバインド）
docker compose -f labs/docker-compose.yml up -d juice-shop
#   → http://127.0.0.1:3000

# 3) ZAP Baseline をローカルで実行
docker compose -f labs/docker-compose.yml run --rm zap-baseline
```

## 優先度つきアクション

0. **最初に**：IPA「5分でできる！情報セキュリティ自社診断」（中小企業の情報セキュリティ対策ガイドライン 第4.0版 付録3）で現状を点検し、結果を NIST CSF 2.0 の6機能に振り分ける（[docs/foundations/F2](docs/foundations/F2-frameworks.md)、[F3](docs/foundations/F3-baseline-controls.md)）。
1. **今週**：JPCERT-AT-2026-0030 のケース A〜D と IOC で自社環境を点検する。外部公開されている BI ツールや管理画面の棚卸し、API の認可とレート制限の確認を行う（[docs/00](docs/00-threat-landscape.md)）。
2. **今月**：全ワークフローを SHA 固定と最小権限に切り替え、zizmor で監査し、`pull_request_target` を撤去する。npm の publish を Trusted Publishing（OIDC）へ移行する（[docs/04](docs/04-cicd-hardening.md)）。
3. **四半期内**：pnpm 11/12 へ移行してクールダウンとビルド許可リストを導入する。Python は pip-audit と uv audit の二重チェックにする。Agentic Top 10 を前提にエージェントのツール権限を棚卸しする（[docs/03](docs/03-supply-chain-sca.md)、[docs/06](docs/06-ai-agent-security.md)）。

## 旧版からの主な変更点

| 領域 | 旧版 | 本リポジトリ（2026-10） |
|---|---|---|
| Web脆弱性 | OWASP Top 10 **2021** | OWASP Top 10 **2025**（A03 Software Supply Chain Failures と A10 Mishandling of Exceptional Conditions が新設、SSRF は A01 に統合） |
| API | API Security Top 10 2023 | 変更なし（2023 が最新） |
| AI | OWASP Top 10 for LLM | LLM Top 10 **2025** に加え、**Top 10 for Agentic Applications 2026**（ASI01〜ASI10） |
| pnpm | `package.json` の `pnpm.overrides`、`auditConfig.ignoreCves` | 設定は **`pnpm-workspace.yaml`** に集約。`audit.level` と `audit.ignore`（GHSA ID）、`minimumReleaseAge`、`trustPolicy`、`allowBuilds` を使用（pnpm 11/12） |
| Python | `pip-audit` | `pip-audit 2.10.x`（`-s osv`）と **`uv audit`**（プレビュー）の二重チェック |
| GitHub Actions | `actions/checkout@v4` などのタグ参照 | **40桁のコミットSHAで固定**（checkout v7.0.1 / setup-python v7.0.0 / pnpm/action-setup v6.1.0 / ZAP v0.15.0）。`permissions` を最小化し、zizmor と harden-runner を導入 |
| DAST | OWASP ZAP、`owasp/zap2docker-*` | **ZAP**（ZAP by Checkmarx）2.17 系。イメージは `ghcr.io/zaproxy/zaproxy:stable` |
| Nginx | `listen 443 ssl http2;` | `listen 443 ssl;` と `http2 on;` に分けて記述（nginx 1.25.1 以降） |
| 事例 | JPCERT-AT-2026-0030 | 正式タイトルとケース A〜D に合わせて修正。Shai-Hulud、tj-actions、Trivy 侵害、Salesloft Drift の事例を追加 |

---

## 利用上の注意

- `labs/` の脆弱アプリと `docs/01` の攻撃手法は、**自分が管理する隔離環境だけで**扱ってください。第三者のシステムへの診断やスキャンは、書面による許可なしに行わないでください。
- バージョンや SHA は 2026-10-11 時点のものです。更新は Dependabot に任せ、手で書き換える場合も[検証ログ](docs/verification-log.md)の手順で SHA を確認してください。
