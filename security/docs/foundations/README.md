# 基礎編（Foundations）：公的機関の一次情報で学ぶ情報セキュリティ

既存の `docs/00`〜`docs/09` はセキュア開発の実践（API の認可、サプライチェーン、CI/CD、検知）に重点を置いています。
この基礎編は、その手前にある **「情報セキュリティとは何か」「組織として何から守るか」「最低限の対策は何か」「起きたらどうするか」** を、各国の政府機関・公的機関が公開している一次情報だけを根拠に学ぶためのパートです。

> 確認日: 2026-11-27 ／ 確認できたこと・できなかったことは [docs/verification-log.md](../verification-log.md) の「2026-11-27 基礎編」節にまとめています。

## なぜ公的機関の情報源なのか

- **無料で、改訂履歴が公開されている**：版番号と公開日が明記されるので、「いつ時点の情報か」を確認できます。
- **ベンダー中立**：特定製品の宣伝ではなく、対策の考え方そのものを説明しています。
- **相互に参照し合っている**：たとえば CISA の CPG 2.0 は NIST CSF 2.0 の6機能に沿って再編され、IPA がその日本語訳を公開しています。複数の国の資料を並べると、共通の「定番」と、国ごとの力点の違いが見えてきます。

| 機関 | 国・地域 | 基礎学習でまず使う資料 |
|---|---|---|
| [NIST](https://www.nist.gov/cybersecurity)（米国立標準技術研究所） | 米国 | CSF 2.0、SP 800-30（リスク評価）、SP 800-207（ゼロトラスト）、SP 800-63-4（認証）、SP 800-61r3（インシデント対応）、SP 800-218（SSDF） |
| [CISA](https://www.cisa.gov/)（米サイバーセキュリティ・インフラストラクチャセキュリティ庁） | 米国 | CPG 2.0、KEV カタログ、#StopRansomware ガイド、フィッシング耐性 MFA、Secure by Design |
| [ENISA](https://www.enisa.europa.eu/)（欧州連合サイバーセキュリティ機関） | EU | ENISA Threat Landscape（年次）、EU 脆弱性データベース（EUVD）、NIS2 関連の技術ガイダンス |
| [NCSC-UK](https://www.ncsc.gov.uk/)（英国家サイバーセキュリティセンター） | 英国 | Cyber Essentials、10 Steps to Cyber Security、Cyber Assessment Framework（CAF）4.0、Exercise in a Box |
| [CERT-FR](https://cert.cyber.gouv.fr/) / [ANSSI](https://cyber.gouv.fr/) | フランス | 衛生ガイド（42の対策）、CERT-FR の注意喚起（Alertes）・脆弱性情報（Avis）・脅威レポート（CTI） |
| [IPA](https://www.ipa.go.jp/security/)（情報処理推進機構） | 日本 | [情報セキュリティ教材・ツール](https://www.ipa.go.jp/security/sec-tools/index.html)、中小企業の情報セキュリティ対策ガイドライン 第4.0版、10大脅威、CPG 2.0 翻訳版 |

## 学習の順番

```text
F0  学び方と IPA 教材・ツール      まず手を動かす教材を把握する
F1  基本概念                       CIA・リスク・多層防御・ゼロトラストの用語をそろえる
F2  フレームワーク                 NIST CSF 2.0 を軸に、CAF 4.0・CPG 2.0・IPA ガイドラインを対応づける
F3  基本対策（サイバー衛生）        Cyber Essentials・CPG 2.0・ANSSI 42 対策・IPA 6か条
F4  ID と認証                       NIST SP 800-63-4、フィッシング耐性 MFA、パスワードの現行ルール
F5  脆弱性管理                     CVE・CVSS・KEV・SSVC・EPSS と、CERT-FR / ENISA EUVD の使い方
F6  インシデント対応               NIST SP 800-61r3（CSF 2.0 Community Profile）と机上演習
F7  セキュア開発への橋渡し          NIST SSDF・CISA Secure by Design → docs/00〜09 へ
```

| ファイル | 内容 | 目安 |
|---|---|---|
| [F0-learning-resources.md](F0-learning-resources.md) | 情報源の読み方、IPA 教材・ツールの使い分け | 1時間 |
| [F1-core-concepts.md](F1-core-concepts.md) | 基本用語とモデル | 2時間 |
| [F2-frameworks.md](F2-frameworks.md) | NIST CSF 2.0 と各国フレームワーク | 3時間 |
| [F3-baseline-controls.md](F3-baseline-controls.md) | 最低限の技術的・組織的対策 | 3時間 |
| [F4-identity-authentication.md](F4-identity-authentication.md) | 認証とアクセス制御 | 2時間 |
| [F5-vulnerability-management.md](F5-vulnerability-management.md) | 脆弱性情報の読み方と優先順位づけ | 2時間 |
| [F6-incident-response.md](F6-incident-response.md) | インシデント対応と演習 | 3時間 |
| [F7-secure-development-bridge.md](F7-secure-development-bridge.md) | 開発者向けの次のステップ | 1時間 |

各ファイルの末尾に **「確認問題」** と **「出典」** を置いています。出典は原則として各機関の公式ページへのリンクです。
数値や版番号は確認日時点のものなので、教材として配布する前にリンク先で最新版を確認してください。
