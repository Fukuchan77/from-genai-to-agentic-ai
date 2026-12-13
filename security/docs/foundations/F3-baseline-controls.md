# F3. 基本対策（サイバー衛生）：どの国も最初に求めること

高度な対策の前に、**既知の手口の大半を防ぐ基本対策** を固めます。各国の基本対策を並べると、ほぼ同じ項目が並びます。

## 1. 各国の基本対策の比較

| 対策 | IPA 6か条（第4.0版） | NCSC-UK Cyber Essentials | CISA CPG 2.0 | ANSSI 42の対策 |
|---|---|---|---|---|
| ソフトウェアを最新にする | OS やソフトウェアは常に最新の状態にしよう | Security update management | Protect（既知の悪用済み脆弱性の修正） | VIII 情報システムを最新に保つ |
| マルウェア対策 | ウイルス対策ソフトを導入しよう | Malware protection | Protect | IV 端末を保護する |
| 認証を強くする | パスワードを強化しよう | User access control（クラウドは MFA 必須） | Protect（フィッシング耐性 MFA、既定パスワードの変更） | III 認証とアクセス制御 |
| 設定と公開範囲の見直し | 共有設定を見直そう | Secure configuration、Firewalls | Protect（不要なサービスの無効化、外部公開資産の把握） | V ネットワークを保護する |
| 人の対策 | 脅威や攻撃の手口を知ろう | – | Protect（訓練） | I 意識向上と訓練 |
| バックアップ | **バックアップを取ろう!**（第4.0版で追加） | – | Recover | IX 監視・監査・対応（バックアップ方針） |
| 資産の把握 | （ガイドライン実践編） | 適用範囲（Scope）の定義 | Identify（資産の棚卸し） | II 情報システムを知る |
| 管理者権限の分離 | （ガイドライン実践編） | User access control | Protect | VI 管理を安全にする |
| 監視と対応 | （ガイドライン付録8 インシデント対応の手引き） | – | Detect、Respond | IX 監視・監査・対応 |

> IPA の「情報セキュリティ5か条」は、2026-03-27 公開の「中小企業の情報セキュリティ対策ガイドライン」第4.0版で **「バックアップを取ろう!」** が加わり **6か条** になりました。古い資料の「5か条」を引用しないよう注意してください。

## 2. IPA：中小企業の情報セキュリティ対策ガイドライン 第4.0版

- 公開：2026-03-27。経営者編と実践編の2部構成で、個人事業主・小規模事業者も対象です。
- 第4.0版の主な変更点：
  1. 6か条への拡張。「5分でできる！情報セキュリティ自社診断」に「外部から内部ネットワークへの不要な通信を遮断する」「ウェブサイトを安全に運用する」の2項目を追加
  2. 経済産業省と内閣官房国家サイバー統括室が検討する **サプライチェーン強化に向けたセキュリティ対策評価制度（SCS 評価制度）** の考え方に沿った内容に
  3. 付録に「中小企業のための人材確保・育成の実践ガイドブック」を追加
- 付録が実務でそのまま使えます：情報セキュリティ基本方針（サンプル）、自社診断、ハンドブック（ひな形）、関連規程（サンプル）、資産管理台帳（サンプル）、クラウドサービス安全利用の手引き、インシデント対応の手引き。

## 3. NCSC-UK：Cyber Essentials

- 英国政府が支援する認証制度で、5つの技術的管理策を求めます：**Firewalls / Secure configuration / Security update management / User access control / Malware protection**。
- 2026-04-27 から新しい質問セット「Danzell」が適用されています。二次情報（NCC Group、2026-03-13）による主な変更点：
  - MFA が使えるクラウドサービス（SaaS・IaaS・PaaS、クラウドメール、IdP、リモートアクセス、管理ツール）では **MFA が必須**。未実施は自動的に不合格
  - 深刻度が高い・緊急のセキュリティ更新は **公開から14日以内** に適用。守れなければ自動的に不合格（OS、アプリ、ルーターやファイアウォールのファームウェアを含む）
  - 適用範囲の説明を厳格化（対象の法人をすべて列挙し、除外理由を審査員に説明する）
- 認証を受けない組織でも、「14日以内のパッチ」「クラウドは MFA 必須」は **そのまま社内基準に使える目安** です。

> 要件文書の最新版と細目は、NCSC の [Cyber Essentials 要件ページ](https://www.ncsc.gov.uk/cyberessentials/overview) と IASME の公式資料で確認してください（検証ログ参照）。

## 4. CISA：Cybersecurity Performance Goals（CPG）2.0

- 公開：2025-12-11。IPA が 2026-04-08 に [翻訳版](https://www.ipa.go.jp/security/controlsystem/cisacpgs.html) を公開しています。
- 自主的な目標で、成熟度レベルは設けていません。各目標に **成果、対処するリスク、推奨される行動、コスト、インパクト、実装の容易さ** が付いており、組織が自分で優先順位を決めます。
- 1.0.1 からの主な変更：
  - NIST CSF 2.0 の6機能に沿って再編し、**Govern** を新設（1.A サイバーセキュリティの責任の確立、1.B サイバーセキュリティの監督（oversight）、1.C インシデント対応計画の管理、1.D サプライチェーンのインシデント報告と脆弱性開示、1.E マネージドサービスプロバイダーからのリスク管理）
  - IT と OT の目標を共通化
  - マネージドサービスプロバイダーなど深いアクセス権を持つ第三者のリスク、横展開を抑えるゼロトラストの原則などを追加
- 「ゼロトラストの前に、既定パスワードの変更や MFA など費用が小さく効果が大きい目標から」という優先づけの考え方が、CPG 2.0 を読むときの要点です。

## 5. ANSSI：衛生ガイド（Guide d'hygiène informatique、42の対策）

- 2017年版（第2版、初版は2013-01）。英語版のタイトルは「Guideline for a healthy information system in 42 measures」です。
- 各対策は「標準（standard）」と「強化（strengthened）」に分かれ、付録の点検表で進捗を管理できます。
- 10の章：I 意識向上と訓練 / II 情報システムを知る / III 認証とアクセス制御 / IV 端末を保護する / V ネットワークを保護する / VI 管理を安全にする / VII モバイルワークを管理する / VIII 情報システムを最新に保つ / IX 監視・監査・対応 / X さらに進める
- 情報システム管理者が **「何から手を付けるか」の具体的なチェックリスト** として使えます。公開から年数が経っているため、認証の要件は [F4](F4-identity-authentication.md) の NIST SP 800-63-4 で補ってください。

## 6. ランサムウェアへの備え（基本対策の総仕上げ）

- CISA・FBI などの [#StopRansomware Guide](https://www.cisa.gov/stopransomware/ransomware-guide) は、**オフラインで暗号化されたバックアップ**、外部公開サービスの脆弱性修正、フィッシング耐性 MFA を最優先に挙げています。
- バックアップは「取る」だけでなく、**復元できるかを定期的に試す** ことまでを対策とします（IPA 6か条の追加も同じ考え方です）。

## 確認問題

1. 4つの基本対策（IPA・NCSC・CISA・ANSSI）すべてに共通する対策を3つ挙げてください。
2. Cyber Essentials の Danzell 質問セットで「自動的に不合格」になる条件を2つ挙げてください。
3. CPG 2.0 の各目標に付いている評価軸（コスト・インパクト・実装の容易さ）を使って、自社で最初に取り組む目標を1つ選び、理由を説明してください。

## 出典

- IPA 中小企業の情報セキュリティ対策ガイドライン：<https://www.ipa.go.jp/security/guide/sme/about.html>
- IPA プレス発表（第4.0版、2026-03-27）：<https://www.ipa.go.jp/pressrelease/2025/press20260327.html>
- NCSC-UK Cyber Essentials：<https://www.ncsc.gov.uk/cyberessentials/overview>
- NCC Group「Major Cyber Essentials changes coming April 27, 2026」（二次情報）：<https://www.nccgroup.com/major-cyber-essentials-changes-coming-april-27-2026-what-organisations-need-to-know/>
- CISA CPG：<https://www.cisa.gov/cross-sector-cybersecurity-performance-goals>
- CISA「Cybersecurity Performance Goals 2.0 for Critical Infrastructure」（2025-12-11）：<https://www.cisa.gov/news-events/alerts/2025/12/11/cybersecurity-performance-goals-20-critical-infrastructure>
- IPA CPG 翻訳版：<https://www.ipa.go.jp/security/controlsystem/cisacpgs.html>
- ANSSI Guideline for a healthy information system in 42 measures：<https://messervices.cyber.gouv.fr/guides/en-guideline-healthy-information-system-42-measures>
- CISA #StopRansomware Guide：<https://www.cisa.gov/stopransomware/ransomware-guide>
