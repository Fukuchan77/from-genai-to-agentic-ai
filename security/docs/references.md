# 参考リポジトリ一覧（2026-10-11 検証）

- 「最終コミット」は 2026-10-11 に既定ブランチの先頭コミットを取得して確認した日付です。メンテナンスが続いているかの目安にしてください。
- ⚠ は侵害歴・移転・非推奨などの注意事項があることを示します。

## 公的機関の一次情報（2026-11-27 確認）

基礎編（[docs/foundations/](foundations/README.md)）の根拠資料です。版と公開日は確認日時点のものです。

| 機関 | 資料 | 版・公開日 | 基礎編 |
|---|---|---|---|
| NIST | [Cybersecurity Framework 2.0](https://www.nist.gov/cyberframework) | 2.0（2024-02-26）。QSG：SP 1308（2026-03）、SP 1347（2026-08-25） | F2 |
| NIST | [SP 800-63-4 Digital Identity Guidelines](https://csrc.nist.gov/pubs/sp/800/63/4/final) | 2025-07-31。63-3 を置き換え | F4 |
| NIST | [SP 800-61 Rev. 3](https://csrc.nist.gov/pubs/sp/800/61/r3/final) | 2025-04-03。CSF 2.0 Community Profile。Rev. 2 を置き換え | F6 |
| NIST | [SP 800-218 SSDF](https://csrc.nist.gov/pubs/sp/800/218/final) | v1.1（2022-02）。v1.2 は[初期ドラフト](https://csrc.nist.gov/pubs/sp/800/218/r1/ipd)（2025-12-17）のまま | F7 |
| NIST | [SP 800-30 Rev. 1](https://csrc.nist.gov/pubs/sp/800/30/r1/final) / [SP 800-207](https://csrc.nist.gov/pubs/sp/800/207/final) | 2012-09 / 2020-08 | F1 |
| CISA | [Cybersecurity Performance Goals 2.0](https://www.cisa.gov/cross-sector-cybersecurity-performance-goals) | 2025-12-11。CSF 2.0 の6機能で再編 | F2、F3 |
| CISA | [Known Exploited Vulnerabilities Catalog](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) / [SSVC](https://www.cisa.gov/stakeholder-specific-vulnerability-categorization-ssvc) | 随時更新 | F5 |
| CISA | [Secure by Design](https://www.cisa.gov/securebydesign) / [#StopRansomware Guide](https://www.cisa.gov/stopransomware/ransomware-guide) | – | F3、F7 |
| ENISA | [Threat Landscape 2026](https://www.enisa.europa.eu/publications/enisa-threat-landscape-2026) | 2026-09-22（対象 2025-01〜12） | F1、F5 |
| ENISA | [Threat Landscape 2025](https://www.enisa.europa.eu/publications/enisa-threat-landscape-2025) | 2025-10-01（対象 2024-07〜2025-06）。2026-09-22 に v1.3 へ数値修正 | F1 |
| ENISA | [EU Vulnerability Database（EUVD）](https://euvd.enisa.europa.eu/) | 随時更新 | F5 |
| NCSC-UK | [Cyber Assessment Framework](https://www.ncsc.gov.uk/collection/cyber-assessment-framework) | 4.0（2025-08-06） | F2 |
| NCSC-UK | [Cyber Essentials](https://www.ncsc.gov.uk/cyberessentials/overview) | Danzell 質問セット（2026-04-27 適用） | F3 |
| NCSC-UK | [10 Steps to Cyber Security](https://www.ncsc.gov.uk/collection/10-steps) / [Exercise in a Box](https://www.ncsc.gov.uk/section/exercise-in-a-box/overview) | – | F1、F6 |
| ANSSI | [Guideline for a healthy information system in 42 measures](https://messervices.cyber.gouv.fr/guides/en-guideline-healthy-information-system-42-measures) | 第2版（2017） | F3 |
| CERT-FR | [Alertes](https://cert.cyber.gouv.fr/alerte/) / [Avis](https://cert.cyber.gouv.fr/avis/) / [CTI](https://cert.cyber.gouv.fr/cti/) | 随時更新 | F5 |
| IPA | [情報セキュリティ教材・ツール](https://www.ipa.go.jp/security/sec-tools/index.html) | 更新履歴の最新 2026-08-28 | F0 |
| IPA | [中小企業の情報セキュリティ対策ガイドライン](https://www.ipa.go.jp/security/guide/sme/about.html) | 第4.0版（2026-03-27）。6か条、自社診断は付録3 | F3 |
| IPA | [CISA CPG 2.0 翻訳版](https://www.ipa.go.jp/security/controlsystem/cisacpgs.html) | 2026-04-08 | F3 |
| IPA | [セキュリティインシデント対応机上演習教材](https://www.ipa.go.jp/security/sec-tools/ttx.html) | – | F6 |

## 標準・ガイドライン

| リポジトリ | 用途 | 最終コミット | 備考 |
|---|---|---|---|
| [OWASP/Top10](https://github.com/OWASP/Top10) | Top 10:2025 | 2026-09-24 | 公開版：https://owasp.org/Top10/2025/ |
| [OWASP/API-Security](https://github.com/OWASP/API-Security) | API Security Top 10:2023 | 2026-09-21 | 2023年版が現行 |
| [OWASP/CheatSheetSeries](https://github.com/OWASP/CheatSheetSeries) | 実装の指針（REST Security、Authorization など） | 2026-10-08 | JPCERT の注意喚起でも参照されている |
| [OWASP/ASVS](https://github.com/OWASP/ASVS) | 検証要件 | 2026-10-05 | `v5.0.0_release` タグあり（ASVS 5.0） |
| [OWASP/masvs](https://github.com/OWASP/masvs) | モバイルアプリの検証要件 | 2026-09-21 | JPCERT ケース B（アプリ解析）への対策 |
| [owaspsamm/core](https://github.com/owaspsamm/core) | 組織の成熟度モデル（SAMM） | 2026-07-06 | – |

## 演習環境

| リポジトリ | 用途 | 最終コミット | 備考 |
|---|---|---|---|
| [juice-shop/juice-shop](https://github.com/juice-shop/juice-shop) | Web 脆弱性の総合演習 | 2026-10-08 | v20.5.0。`bkimminich/juice-shop` |
| [OWASP/crAPI](https://github.com/OWASP/crAPI) | API 脆弱性の演習 | 2026-09-09 | 手順が「リポジトリの zip を取得して `deploy/docker` で起動」に変わった |
| [digininja/DVWA](https://github.com/digininja/DVWA) | 基礎的な Web 脆弱性 | 2026-10-07 | – |
| [WebGoat/WebGoat](https://github.com/WebGoat/WebGoat) | 解説付きのレッスン | 2026-10-11 | – |
| [erev0s/VAmPI](https://github.com/erev0s/VAmPI) | REST API | 2026-04-07 | – |
| [dolevf/Damn-Vulnerable-GraphQL-Application](https://github.com/dolevf/Damn-Vulnerable-GraphQL-Application) | GraphQL | 2025-05-24 | 更新がやや少ない |
| [ReversecLabs/damn-vulnerable-llm-agent](https://github.com/ReversecLabs/damn-vulnerable-llm-agent) | LLM エージェントへのプロンプトインジェクション | 2025-06-25 | ⚠ 旧 WithSecureLabs から移転 |

## SCA・SBOM・依存の更新

| リポジトリ | 用途 | 最終コミット | 備考 |
|---|---|---|---|
| [pypa/pip-audit](https://github.com/pypa/pip-audit) | Python の SCA | 2026-09-25 | v2.10.1 |
| [astral-sh/uv](https://github.com/astral-sh/uv) | `uv audit`（プレビュー） | 2026-10-11 | ⚠ 偽陰性のバグ報告あり（#22102） |
| [pnpm/pnpm](https://github.com/pnpm/pnpm) | audit・sbom・クールダウン | 2026-12-12 | npm の `latest` は 12.29.0。本リポジトリは 3 日クールダウンのため 12.28.0 に固定 |
| [google/osv-scanner](https://github.com/google/osv-scanner) | 多言語の SCA | 2026-10-09 | Action：`google/osv-scanner-action` v2.6.0 |
| [anchore/syft](https://github.com/anchore/syft) / [anchore/grype](https://github.com/anchore/grype) | SBOM 生成と脆弱性照合 | 2026-10-09 | – |
| [renovatebot/renovate](https://github.com/renovatebot/renovate) | 依存の自動更新 | 2026-10-10 | `minimumReleaseAge` を設定する |

## SAST・シークレット・IaC

| リポジトリ | 用途 | 最終コミット | 備考 |
|---|---|---|---|
| [semgrep/semgrep](https://github.com/semgrep/semgrep) | SAST | 2026-10-07 | – |
| [github/codeql](https://github.com/github/codeql) | SAST（クエリ群） | 2026-12-12 | public リポジトリでは無料。本リポジトリは public 化（2026-12-07）後に `codeql.yml` で導入済み（private では GitHub Advanced Security が必要） |
| [gitleaks/gitleaks](https://github.com/gitleaks/gitleaks) | シークレット検知 | 2026-07-22 | Action v3.0.0。組織アカウントではライセンスキーが必要 |
| [trufflesecurity/trufflehog](https://github.com/trufflesecurity/trufflehog) | シークレット検知（有効性も検証） | 2026-10-09 | – |
| [aquasecurity/trivy](https://github.com/aquasecurity/trivy) | コンテナ・IaC | 2026-10-09 | ⚠ **2026-03 に侵害歴あり**（GHSA-69fq-xp46-6x23）。修正後の版を SHA またはダイジェストで固定する |
| [bridgecrewio/checkov](https://github.com/bridgecrewio/checkov) | IaC | 2026-10-11 | ⚠ KICS の関連 Action にも 2026-03 に侵害が報告されている |

## CI/CD のハードニング

| リポジトリ | 用途 | 最終コミット | 備考 |
|---|---|---|---|
| [zizmorcore/zizmor](https://github.com/zizmorcore/zizmor) | GitHub Actions の静的監査 | 2026-10-07 | v1.30.1。Action：`zizmorcore/zizmor-action` v0.6.4 |
| [step-security/harden-runner](https://github.com/step-security/harden-runner) | ランナーの外向き通信の監視・制限 | 2026-10-07 | v2.22.1。既定は `egress-policy: block` |
| [ossf/scorecard](https://github.com/ossf/scorecard) | リポジトリの評価 | 2026-10-11 | Action v2.4.4 |
| tj-actions/changed-files | 反面教材 | – | ⚠ CVE-2025-30066。v46.0.1 以降で修正 |

## DAST

| リポジトリ | 用途 | 最終コミット | 備考 |
|---|---|---|---|
| [zaproxy/zaproxy](https://github.com/zaproxy/zaproxy) | DAST | 2026-10-08 | v2.17.0 |
| [zaproxy/action-baseline](https://github.com/zaproxy/action-baseline) / [action-api-scan](https://github.com/zaproxy/action-api-scan) / [action-full-scan](https://github.com/zaproxy/action-full-scan) | CI 用 Action | – | v0.15.0 / v0.10.0 / v0.13.0（node24） |

## AI・エージェント

| リポジトリ | 用途 | 最終コミット | 備考 |
|---|---|---|---|
| [microsoft/agent-governance-toolkit](https://github.com/microsoft/agent-governance-toolkit) | 実行時のガバナンス | 2026-10-08 | **MIT ライセンス**、v4.0.0。一部の構成要素は Preview |
| [microsoft/PyRIT](https://github.com/microsoft/PyRIT) | レッドチーミング | 2026-10-11 | ⚠ **Azure/PyRIT から移転**（旧リポジトリの更新は 2026-03 で止まっている） |
| [NVIDIA/garak](https://github.com/NVIDIA/garak) | LLM の脆弱性スキャン | 2026-10-10 | – |
| [promptfoo/promptfoo](https://github.com/promptfoo/promptfoo) | 評価・レッドチーミング（OWASP 向けプラグインあり） | 2026-10-10 | – |
| [NVIDIA/NeMo-Guardrails](https://github.com/NVIDIA/NeMo-Guardrails) | ガードレール | 2026-10-10 | – |
| [meta-llama/PurpleLlama](https://github.com/meta-llama/PurpleLlama) | LlamaFirewall・Prompt Guard | 2026-09-29 | – |

## 検知ルール

| リポジトリ | 用途 | 最終コミット | 備考 |
|---|---|---|---|
| [SigmaHQ/sigma](https://github.com/SigmaHQ/sigma) | SIEM 共通の検知ルール | 2026-10-06 | webserver カテゴリに Web シェル・スキャナの検知ルールがある |
