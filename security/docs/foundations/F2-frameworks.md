# F2. フレームワーク：NIST CSF 2.0 を地図にする

フレームワークは「何をすべきか（成果）」を整理したもので、「どう実装するか（手段）」は組織が選びます。
本基礎編では **NIST CSF 2.0 を共通の地図** として使い、各国の資料をその上に重ねます。

## 1. NIST Cybersecurity Framework（CSF）2.0

- 公開：2024-02-26（NIST CSWP 29）。2026-11-27 時点でも 2.0 が現行版です。
- 1.1 からの最大の変更は、**Govern（統治）** 機能の新設と、対象を重要インフラから **あらゆる規模・業種の組織** に広げたことです。

| 機能 | ID | 何をするか | 代表的なカテゴリ |
|---|---|---|---|
| **Govern（統治）** | GV | リスク管理の戦略・期待値・方針を決め、伝え、監視する | GV.OC 組織の状況、GV.RM リスク管理戦略、GV.RR 役割と責任、GV.PO 方針、GV.OV 監督、GV.SC サプライチェーンのリスク管理 |
| **Identify（識別）** | ID | 現在のリスクを理解する | ID.AM 資産管理、ID.RA リスクアセスメント、ID.IM 改善 |
| **Protect（防御）** | PR | リスクを管理するための安全策を使う | PR.AA ID 管理・認証・アクセス制御、PR.AT 意識向上と訓練、PR.DS データセキュリティ、PR.PS プラットフォームセキュリティ、PR.IR 技術基盤のレジリエンス |
| **Detect（検知）** | DE | 攻撃や侵害の可能性を見つけて分析する | DE.CM 継続的監視、DE.AE 有害事象の分析 |
| **Respond（対応）** | RS | 検知したインシデントに対処する | RS.MA インシデント管理、RS.AN 分析、RS.CO 報告と連絡、RS.MI 封じ込め・低減 |
| **Recover（復旧）** | RC | 影響を受けた資産と業務を元に戻す | RC.RP 復旧計画の実行、RC.CO 復旧の連絡 |

### CSF 2.0 の使い方

1. **現在のプロファイル**（いまできていること）と **目標のプロファイル**（あるべき姿）を作り、差分を計画にします。
2. 規模や業種に合わせた **Quick-Start Guide（QSG）** から入ると負担が小さくなります。2026年には次の2本が追加されました。
   - SP 1308「Cybersecurity, Enterprise Risk Management, and Workforce Management QSG」（最終版、2026-03）
   - SP 1347「Informative References QSG」（最終版、2026-08-25）：CSF の成果と、SP 800-53 などの具体的な管理策を結びつける **参考情報（Informative References）** の使い方と、[CSF 2.0 Reference Tool](https://csrc.nist.gov/projects/cybersecurity-framework/filters) の紹介
3. 具体的な管理策が必要になったら、Informative References から **NIST SP 800-53 Rev. 5**（管理策カタログ）や ISO/IEC 27001 などへたどります。

## 2. 各国のフレームワークとの対応

| 資料 | 位置づけ | CSF 2.0 との関係 |
|---|---|---|
| **CISA CPG 2.0**（2025-12） | 重要インフラ向けの、優先して実施すべき基本目標（IT と OT の両方） | **CSF 2.0 の6機能に沿って再編**。Govern が新設され、Govern 5・Identify 5・Protect 19・Detect 2・Respond 2・Recover 1 の構成（[F3](F3-baseline-controls.md)） |
| **NCSC-UK CAF 4.0**（2025-08-06） | NIS 規則の対象事業者（重要インフラ）向けの評価フレームワーク。認証制度ではない | 4つの目的が CSF の機能におおむね対応する（下表） |
| **NCSC-UK 10 Steps to Cyber Security** | 組織全体の対策を10領域で説明する入門資料 | Govern〜Recover を平易に言い換えたもの |
| **IPA 中小企業の情報セキュリティ対策ガイドライン 第4.0版**（2026-03-27） | 中小企業向け。経営者編と実践編 | 経営者編が Govern、実践編が Identify〜Recover に相当 |
| **経済産業省・IPA サイバーセキュリティ経営ガイドライン Ver3.0** | 経営者が CISO 等に指示すべき重要10項目 | Govern を中心に、サプライチェーン（GV.SC）と復旧まで |
| **ANSSI 衛生ガイド（42の対策）** | 情報システム管理者向けの具体策 | 主に Protect と Detect（[F3](F3-baseline-controls.md)） |

### NCSC-UK CAF 4.0 の4つの目的

| 目的 | 原題 | 原則 | 対応する CSF 2.0 の機能 |
|---|---|---|---|
| A | Managing security risk | A1 ガバナンス、A2 リスク管理、A3 資産管理、A4 サプライチェーン | Govern、Identify |
| B | Protecting against cyber attack | B1 方針と手順、B2 ID とアクセス制御、B3 データセキュリティ、B4 システムセキュリティ、B5 レジリエントなネットワークとシステム、B6 意識向上と訓練 | Protect |
| C | Detecting cyber security events | C1 セキュリティ監視、C2 脅威ハンティング | Detect |
| D | Minimising the impact of cyber security incidents | D1 対応と復旧の計画、D2 教訓 | Respond、Recover、Identify（改善） |

CAF 4.0 の主な変更点（NCSC のブログ、2025-08-06）：
- 攻撃者の手口と動機を理解し、リスク判断に生かす節を新設
- 重要なサービスで使うソフトウェアを **安全に開発・保守する** ことを求める節を新設（[F7](F7-secure-development-bridge.md)）
- セキュリティ監視と脅威ハンティングの節を更新
- AI に関するサイバーリスクを全体にわたって追加

## 3. EU の制度：NIS2 と ENISA

- EU の **NIS2 指令**（Directive (EU) 2022/2555）は、加盟国に対し、重要・不可欠な事業体へのリスク管理措置とインシデント報告の義務づけを求めています。
- ENISA は NIS2 の実施を技術面で支援しています。ENISA Threat Landscape 2026 では、標的になった組織の **73% が NIS2 の不可欠または重要な事業体** でした。
- 日本の組織でも、EU で事業をしている場合や EU の顧客の委託先である場合は影響を受けます。

## 4. 演習：自社の「現在のプロファイル」を作る

1. IPA の [サイバーセキュリティ経営可視化ツール](https://www.ipa.go.jp/security/economics/checktool.html) で、Govern 相当の成熟度を5段階で付けます。
2. [5分でできる！情報セキュリティ自社診断](https://www.ipa.go.jp/security/guide/sme/about.html) の25項目を、CSF 2.0 の6機能に振り分けます。
3. どの機能に項目が少ないか（多くの組織では Detect・Respond・Recover が手薄）を確認し、[F5](F5-vulnerability-management.md)・[F6](F6-incident-response.md) で補います。

## 確認問題

1. CSF 2.0 で新設された機能は何ですか。その機能にサプライチェーンのリスク管理が含まれるのはなぜですか。
2. CAF 4.0 の目的 D は、CSF 2.0 のどの機能に対応しますか。
3. CPG 2.0 の目標数が最も多い機能はどれですか。それはなぜだと考えられますか。

## 出典

- NIST CSF 2.0：<https://www.nist.gov/cyberframework> ／ <https://doi.org/10.6028/NIST.CSWP.29>
- NIST CSF 2.0 Quick-Start Guides：<https://www.nist.gov/cyberframework/quick-start-guides>
- NIST「Two New CSF 2.0 Quick-Start Guides」（2026-03）：<https://www.nist.gov/news-events/news/2026/03/nist-releases-two-new-csf-20-quick-start-guides>
- NIST「CSF 2.0 Informative References Quick-Start Guide」（2026-08-25）：<https://www.nist.gov/news-events/news/2026/08/cybersecurity-framework-20-informative-references-quick-start-guide>
- NIST SP 800-53 Rev. 5：<https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final>
- CISA CPG 2.0：<https://www.cisa.gov/cross-sector-cybersecurity-performance-goals> ／ IPA 翻訳版：<https://www.ipa.go.jp/security/controlsystem/cisacpgs.html>
- NCSC-UK Cyber Assessment Framework：<https://www.ncsc.gov.uk/collection/cyber-assessment-framework>
- NCSC-UK 10 Steps to Cyber Security：<https://www.ncsc.gov.uk/collection/10-steps>
- ENISA Threat Landscape 2026：<https://www.enisa.europa.eu/publications/enisa-threat-landscape-2026>
- IPA 中小企業の情報セキュリティ対策ガイドライン：<https://www.ipa.go.jp/security/guide/sme/about.html>
- 経済産業省 サイバーセキュリティ経営ガイドライン Ver3.0：<https://www.meti.go.jp/policy/netsecurity/mng_guide.html>
