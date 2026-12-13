# F0. 学び方と情報源の使い方（IPA 教材・ツールを中心に）

## 1. 一次情報を読むときの3つの確認

1. **版と日付**：NIST の SP は `Rev.`（改訂番号）と公開日、NCSC の CAF や IPA のガイドラインは「第◯版」「Ver.◯」を必ず確認します。古い版を引用している解説記事は少なくありません。
2. **ドラフトか最終版か**：NIST は `ipd`（Initial Public Draft）や `2pd` を公開してから最終版にします。たとえば SSDF 1.2（SP 800-218 Rev. 1）は 2025-12-17 に初期ドラフトが出ましたが、2026-11-27 時点で最終版は確認できていません（[F7](F7-secure-development-bridge.md)）。
3. **翻訳か原典か**：IPA は CISA の CPG 2.0 などを翻訳しています。翻訳版で学び、引用するときは原典の版と照合します。

## 2. IPA「情報セキュリティ教材・ツール」の使い分け

出典ページ：<https://www.ipa.go.jp/security/sec-tools/index.html>（更新履歴の最新は 2026-08-28）

### 企業・組織向け

| 教材・ツール | 種類 | こんなときに使う | 本リポジトリで対応する章 |
|---|---|---|---|
| [情報セキュリティ10大脅威［組織編］](https://www.ipa.go.jp/security/10threats/index.html) | 冊子・解説スライド | いま何が起きているかを把握する（2026年版の順位は [docs/00](../00-threat-landscape.md)） | F1、docs/00 |
| [セキュリティインシデント対応机上演習教材](https://www.ipa.go.jp/security/sec-tools/ttx.html) | PowerPoint の演習教材と実施マニュアル | インシデント対応の流れを、机上演習（TTX）で体験する | F6 |
| [映像で知る情報セキュリティ［企業・組織向け］](https://www.ipa.go.jp/security/videos/list.html) | ドラマ形式の動画 | 社内研修の導入、非エンジニアへの説明 | F1、F3 |
| [5分でできる！情報セキュリティポイント学習](https://www.ipa.go.jp/security/sec-tools/5mins_point.html) | テーマ別5分の学習と確認テスト | 中小企業で働く人の日常学習 | F3 |
| [脆弱性体験学習ツール AppGoat](https://www.ipa.go.jp/security/vuln/appgoat/index.html) | ハンズオン | Web アプリの脆弱性を手を動かして学ぶ（開発者・Web 管理者向け） | F7、docs/02 |
| [情報セキュリティ講習能力養成セミナー](https://www.ipa.go.jp/security/seminar/sme/seminar.html) | オンデマンドのセミナー | 社内で研修を企画・実施する人 | – |

### 診断ツール

| ツール | 内容 | 使いどころ |
|---|---|---|
| [5分でできる！情報セキュリティ自社診断](https://www.ipa.go.jp/security/guide/sme/about.html) | 25の診断項目で対策状況を点数化。「中小企業の情報セキュリティ対策ガイドライン」第4.0版の付録3。Excel 版（2026-04-21）と解説編（2026-09-30）がある | F3 の基本対策ができているかの最初の自己点検 |
| [情報セキュリティ対策ベンチマーク](https://www.ipa.go.jp/security/sec-tools/benchmark.html) | 自己評価の質問票。目標レベルや他社と比較できる | 自社の水準を相対的に把握する |
| [サイバーセキュリティ経営可視化ツール](https://www.ipa.go.jp/security/economics/checktool.html) | 経済産業省「サイバーセキュリティ経営ガイドライン Ver3.0」の重要10項目を5段階の成熟度でレーダーチャート化 | F2 のガバナンス（CSF 2.0 の Govern）を経営層と話す |

### 学校向け・一般向け、書籍

| 教材 | 内容 |
|---|---|
| [情報セキュリティ10大脅威［個人編］](https://www.ipa.go.jp/security/10threats/index.html) | 個人が直面する脅威 |
| [一般初心者向け情報セキュリティ教材](https://www.ipa.go.jp/security/sec-tools/general_security_materials.html) | スマホや PC を使い始めた人向けのスライド教材 |
| [＃今こそ考えよう 情報モラル・セキュリティ](https://www.ipa.go.jp/security/imakoso/index.html) | 子ども・学生向けのオンライン学習ツールの紹介 |
| [情報セキュリティ読本](https://www.ipa.go.jp/publish/dokuhon-v7.html) | 基礎の通読用。研修テキストにも使える |
| [情報セキュリティ白書](https://www.ipa.go.jp/publish/wp-security/index.html) | 年次の動向。教材というより参考資料 |

## 3. 海外機関の「入口」になる資料

| 機関 | まず読む資料 | 理由 |
|---|---|---|
| NIST | [CSF 2.0](https://www.nist.gov/cyberframework) と [Quick-Start Guides](https://www.nist.gov/cyberframework/quick-start-guides) | 対策全体の地図になる。概要ガイド（SP 1299）には NIST が公開する[日本語版 PDF](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.1299.jpn.pdf)がある |
| CISA | [Cybersecurity Performance Goals 2.0](https://www.cisa.gov/cross-sector-cybersecurity-performance-goals) | 「最低限どこまでやるか」を、コスト・効果・実装の容易さつきで示している。IPA の[翻訳版](https://www.ipa.go.jp/security/controlsystem/cisacpgs.html)（2026-04-08 公開）がある |
| NCSC-UK | [10 Steps to Cyber Security](https://www.ncsc.gov.uk/collection/10-steps) と [Small organisations guide](https://www.ncsc.gov.uk/collection/small-organisations-guide-to-cyber-security) | 平易な英語で、組織の対策を10領域に整理している |
| ENISA | [ENISA Threat Landscape 2026](https://www.enisa.europa.eu/publications/enisa-threat-landscape-2026) | 欧州から見た脅威の全体像。日本の10大脅威と比べると共通点がわかる |
| CERT-FR / ANSSI | [Guide d'hygiène informatique（42の対策）](https://messervices.cyber.gouv.fr/guides/en-guideline-healthy-information-system-42-measures) | 情報システム管理者向けの具体的なチェックリスト（英語版あり） |

## 4. 情報を追い続ける方法

- **NIST**：CSRC の [Publications](https://csrc.nist.gov/publications) で、ドラフトと最終版の両方を追えます。
- **CISA**：[KEV カタログ](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) と [Cybersecurity Advisories](https://www.cisa.gov/news-events/cybersecurity-advisories)。
- **CERT-FR**：[Alertes](https://cert.cyber.gouv.fr/alerte/)（深刻な脆弱性の注意喚起）、[Avis](https://cert.cyber.gouv.fr/avis/)（製品ごとの脆弱性情報）、[Menaces et incidents](https://cert.cyber.gouv.fr/cti/)（脅威レポート）。いずれも RSS があります。
- **IPA / JPCERT/CC**：[重要なセキュリティ情報](https://www.ipa.go.jp/security/security-alert/index.html)、[JPCERT/CC 注意喚起](https://www.jpcert.or.jp/at/)、[JVN](https://jvn.jp/)。

## 確認問題

1. NIST の文書名に付く `ipd` は何を意味しますか。教材で引用してよいのはどの段階ですか。
2. 「5分でできる！情報セキュリティ自社診断」は、どのガイドラインの付録ですか。その最新版は第何版ですか。
3. 机上演習教材は、本基礎編のどの章と組み合わせると効果的ですか。
