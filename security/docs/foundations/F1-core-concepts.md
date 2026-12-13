# F1. 基本概念：何を、何から、どう守るか

用語の定義は、原則として [NIST CSRC Glossary](https://csrc.nist.gov/glossary) に合わせます。日本語の用語は IPA の資料で使われている訳語にそろえています。

## 1. 守る対象：情報資産と CIA

| 要素 | 意味 | 侵害の例 | 代表的な対策 |
|---|---|---|---|
| **機密性**（Confidentiality） | 許可された人だけが情報にアクセスできる | 顧客データの漏えい、`.env` の窃取 | アクセス制御、暗号化、最小権限 |
| **完全性**（Integrity） | 情報が不正に改ざん・破壊されていない | Web 改ざん、依存パッケージへの悪性コードの混入 | 署名検証、変更管理、監査ログ |
| **可用性**（Availability） | 必要なときに使える | ランサムウェアによる停止、DDoS | バックアップ、冗長化、復旧訓練 |

- 米国では [FIPS 199](https://csrc.nist.gov/pubs/fips/199/final) が、この3要素ごとに影響度（低・中・高）を判定して情報システムを分類する方法を定めています。
- 実務では、**真正性**（相手や情報が本物か）、**責任追跡性**（誰が何をしたか追えるか）、**否認防止** なども加えて考えます。

## 2. リスクの考え方

```text
脅威（Threat）   … 損害を与えうる事象や主体（攻撃者、災害、内部不正）
脆弱性（Vulnerability） … 脅威に悪用されうる弱点（未修正のソフトウェア、設定不備、手順の欠落）
影響（Impact）   … 実際に起きたときの損害の大きさ
リスク          … 脅威が脆弱性を突いて起こる可能性 × 影響
```

- NIST [SP 800-30 Rev. 1](https://csrc.nist.gov/pubs/sp/800/30/r1/final)（リスクアセスメントの手引き）は、リスクを「脅威の発生可能性」と「発生したときの影響」の組み合わせとして評価します。
- リスクへの対応は **低減・回避・移転（保険・委託）・受容** の4つです。どれを選ぶかを決めるのは経営の責任で、これが NIST CSF 2.0 で新設された **Govern（統治）** 機能の中心です（[F2](F2-frameworks.md)）。
- 「リスクをゼロにする」のではなく、**許容できる水準まで下げて、残ったリスクを明示する** ことが目標です。

## 3. 多層防御（Defence in depth）

1つの対策が破られても次の層で止める、という設計の考え方です。NCSC-UK の [10 Steps to Cyber Security](https://www.ncsc.gov.uk/collection/10-steps) や ANSSI の衛生ガイドも、この前提で対策を並べています。

```text
人       … 教育・訓練、フィッシング報告の仕組み
ID       … MFA（できればフィッシング耐性のあるもの）、特権の分離
端末     … パッチ、EDR、既定パスワードの変更
ネットワーク … 分割、外部公開の最小化
アプリ   … 入力検証、認可、セキュア開発
データ   … 暗号化、バックアップ（オフライン・変更不可）
監視・対応 … ログ、検知、インシデント対応計画
```

## 4. ゼロトラスト

- [NIST SP 800-207](https://csrc.nist.gov/pubs/sp/800/207/final)（Zero Trust Architecture、2020-08）は、**「社内ネットワークにいるから信頼する」という前提を捨て、リソースへのアクセスごとに認証・認可する** 考え方を定義しています。
- CISA の [Zero Trust Maturity Model](https://www.cisa.gov/zero-trust-maturity-model) は、ID・デバイス・ネットワーク・アプリケーションとワークロード・データの5つの柱で成熟度を整理しています。
- ただし、ゼロトラストは**基本対策の代わりにはなりません**。IPA が翻訳した CISA CPG 2.0 も、既定パスワードの変更や MFA などの基本から優先順位を付けることを求めています（[F3](F3-baseline-controls.md)）。

## 5. 攻撃の流れを知る

- 攻撃者の手口は [MITRE ATT&CK](https://attack.mitre.org/) の「戦術（Tactics）」で整理すると、どこで止めるかを議論しやすくなります。CISA の Cybersecurity Advisory も ATT&CK の ID で手口を記載しています。
- 初期侵入の主な経路は、各国の報告で共通しています。
  - **ENISA Threat Landscape 2025**（対象期間 2024-07〜2025-06、4,875件）：フィッシング（ヴィッシング、マルスパム、マルバタイジングを含む）が約60%、脆弱性の悪用が21.3%（2025-10 の ENISA プレスリリースの数値。2026-09 の v1.3 で一部の数値が修正されているため、引用時は PDF で確認してください）。
  - **ENISA Threat Landscape 2026**（対象期間 2025-01〜2025-12、2026-09-22 公開）：侵入経路を特定できた不正アクセスのうち、**60% が脆弱性（N-day または 0-day）の悪用**。2025年に公開された CVE は48,000件を超え、前年比22%増。
  - **IPA 10大脅威 2026［組織編］**：1位ランサム攻撃、2位サプライチェーンや委託先を狙った攻撃、4位システムの脆弱性を悪用した攻撃（[docs/00](../00-threat-landscape.md)）。
- 数え方が違うので、**数値同士を直接比べない** でください。どの資料も「フィッシング」と「脆弱性の悪用」が二大経路で、**ランサムウェアが最も影響の大きい脅威** という点では一致しています。

## 確認問題

1. 「バックアップを取る」は CIA のどれを守る対策ですか。ランサムウェアはそれ以外の要素も侵害しますか。
2. リスク対応の4つの選択肢を挙げ、「クラウドに預ける」はどれに当たるか説明してください。
3. ゼロトラストを導入すれば VPN 機器のパッチ適用は不要になりますか。理由とともに答えてください。

## 出典

- NIST CSRC Glossary：<https://csrc.nist.gov/glossary>
- NIST FIPS 199：<https://csrc.nist.gov/pubs/fips/199/final>
- NIST SP 800-30 Rev. 1：<https://csrc.nist.gov/pubs/sp/800/30/r1/final>
- NIST SP 800-207：<https://csrc.nist.gov/pubs/sp/800/207/final>
- CISA Zero Trust Maturity Model：<https://www.cisa.gov/zero-trust-maturity-model>
- NCSC-UK 10 Steps to Cyber Security：<https://www.ncsc.gov.uk/collection/10-steps>
- ENISA Threat Landscape 2025：<https://www.enisa.europa.eu/publications/enisa-threat-landscape-2025>（2026-09-22 に数値を修正した v1.3 に更新）
- ENISA Threat Landscape 2026：<https://www.enisa.europa.eu/publications/enisa-threat-landscape-2026>
- IPA 情報セキュリティ10大脅威：<https://www.ipa.go.jp/security/10threats/index.html>
