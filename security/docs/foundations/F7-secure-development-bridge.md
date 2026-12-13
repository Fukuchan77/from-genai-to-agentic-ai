# F7. セキュア開発への橋渡し：SSDF と Secure by Design から docs/00〜09 へ

基礎編で学んだ「リスク」「基本対策」「脆弱性管理」「インシデント対応」を、ソフトウェアを **作る側** の視点に移すのがこの章です。

## 1. NIST SSDF（SP 800-218）

- 現行の最終版は **SSDF v1.1**（SP 800-218、2022-02）です。
- **SSDF v1.2**（SP 800-218 Rev. 1）の初期ドラフトが 2025-12-17 に公開され、意見募集は 2026-01-30 に終了しました。2026-11-27 時点で最終版の公開は確認できていません。ドラフトはサプライチェーンのリスク管理と脆弱性管理の記述を強化しています（大統領令 EO 14306 に基づく改訂）。
- 生成 AI と基盤モデルの開発向けには、補足の **SP 800-218A**（2024-07-26）があります。

| グループ | ID | 内容 | 本リポジトリの対応 |
|---|---|---|---|
| Prepare the Organization | PO | 役割、要件、ツールチェーン、セキュリティ基準を整える | `mise.toml` のツール固定、`SECURITY.md` |
| Protect the Software | PS | コードとビルドを改ざんから守り、リリースの完全性を確認できるようにする | [docs/03](../03-supply-chain-sca.md)、[docs/04](../04-cicd-hardening.md)（SHA 固定、Trusted Publishing、SBOM） |
| Produce Well-Secured Software | PW | 設計・実装・テストで脆弱性を作り込まない | [docs/02](../02-owasp-top10.md)、[docs/05](../05-dast-zap.md)、`examples/` |
| Respond to Vulnerabilities | RV | 脆弱性を見つけ、直し、根本原因を分析する | [F5](F5-vulnerability-management.md)、[docs/08](../08-detection.md) |

## 2. CISA Secure by Design

- CISA は各国のサイバーセキュリティ機関と共同で、[Secure by Design](https://www.cisa.gov/securebydesign) の考え方を共同ガイド「Shifting the Balance of Cybersecurity Risk: Principles and Approaches for Security-by-Design and -Default」として公開しています。CISA の定義では、Secure by Design の製品とは **顧客のセキュリティが技術的な機能ではなく中核的な事業要件になっている製品**、Secure by Default の製品とは **購入したままの状態で安全に使える製品** です。
- 共同ガイドの3つの原則：
  1. **顧客のセキュリティの結果に責任を持つ**（既定で安全な設定、MFA の標準提供、既定パスワードの廃止）
  2. **徹底した透明性と説明責任**（CVE の正確な公開、SBOM、脆弱性開示ポリシー）
  3. **それを実現する組織構造とリーダーシップを築く**（経営層が主導する）
- 「SQL インジェクションのような **脆弱性の種類ごとなくす**」という考え方は、`examples/` の型の強制や fail-closed の実装と同じ方向です。

## 3. 英国と EU の動き

- **NCSC-UK**：CAF 4.0 に、重要なサービスで使うソフトウェアを安全に開発・保守することを求める節が新設されました（[F2](F2-frameworks.md)）。開発者向けには [Secure development and deployment guidance](https://www.ncsc.gov.uk/collection/developers-collection) があります。
- **EU サイバーレジリエンス法（CRA、規則 (EU) 2024/2847）**：デジタル要素を持つ製品の製造者に、設計段階からのセキュリティと脆弱性対応を義務づけます。**悪用された脆弱性の報告義務は 2026-09-11 から**、その他の大部分の義務は 2027-12-11 から適用されます。報告は単一の報告プラットフォーム（Single Reporting Platform、ENISA が運用）を通じて各国の CSIRT と ENISA に届きます。EU で製品やソフトウェアを販売する日本企業も対象になりえます。

## 4. IPA の開発者向け教材

- [脆弱性体験学習ツール AppGoat](https://www.ipa.go.jp/security/vuln/appgoat/index.html)：Web アプリの代表的な脆弱性を、手を動かして学べます。[docs/02](../02-owasp-top10.md) の OWASP Top 10:2025 と並行して使うと効果的です。
- [安全なウェブサイトの作り方](https://www.ipa.go.jp/security/vuln/websecurity/about.html)：日本語で読める Web アプリのセキュリティ実装の定番資料です。

## 5. 次に進む場所

| 基礎編で学んだこと | 次に読む章 |
|---|---|
| 脅威の全体像（F1） | [docs/00 脅威ランドスケープ](../00-threat-landscape.md) |
| 攻撃者の視点（F1 の ATT&CK） | [docs/01 攻撃者視点の獲得](../01-offensive-basics.md) |
| 脆弱性の種類（F5） | [docs/02 OWASP Top 10](../02-owasp-top10.md) |
| サプライチェーン（F2 の GV.SC、SSDF の PS） | [docs/03](../03-supply-chain-sca.md)・[docs/04](../04-cicd-hardening.md) |
| 認証（F4） | [docs/07 防御設定](../07-defensive-config.md)（JWT、OAuth、パスキー） |
| 検知と対応（F6） | [docs/08 検知と初動](../08-detection.md) |

## 確認問題

1. SSDF の4つのグループのうち、依存パッケージの SHA 固定はどれに当たりますか。
2. Secure by Design の原則に照らして、「初期パスワード admin/admin で出荷し、マニュアルで変更を促す」製品の問題点を説明してください。
3. CRA の脆弱性報告義務はいつから適用されていますか。報告先はどこですか。

## 出典

- NIST SP 800-218（SSDF v1.1）：<https://csrc.nist.gov/pubs/sp/800/218/final>
- NIST SP 800-218 Rev. 1（SSDF v1.2、初期ドラフト）：<https://csrc.nist.gov/pubs/sp/800/218/r1/ipd>
- NIST「Draft SSDF 1.2 Available for Comment」（2025-12-17）：<https://csrc.nist.gov/news/2025/draft-ssdf-version-1-2>
- NIST SP 800-218A：<https://csrc.nist.gov/pubs/sp/800/218/a/final>
- CISA Secure by Design：<https://www.cisa.gov/securebydesign>
- NCSC-UK Developers collection：<https://www.ncsc.gov.uk/collection/developers-collection>
- NCSC-UK Cyber Assessment Framework：<https://www.ncsc.gov.uk/collection/cyber-assessment-framework>
- EU Cyber Resilience Act：<https://digital-strategy.ec.europa.eu/en/policies/cyber-resilience-act>
- IPA AppGoat：<https://www.ipa.go.jp/security/vuln/appgoat/index.html>
- IPA 安全なウェブサイトの作り方：<https://www.ipa.go.jp/security/vuln/websecurity/about.html>
