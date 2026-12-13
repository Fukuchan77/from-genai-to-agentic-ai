# F6. インシデント対応：NIST SP 800-61r3 と演習

## 1. NIST SP 800-61 Rev. 3

- 正式名称：「Incident Response Recommendations and Considerations for Cybersecurity Risk Management: **A CSF 2.0 Community Profile**」
- 公開：2025-04-03。**SP 800-61 Rev. 2**（2012年の Computer Security Incident Handling Guide）を置き換えました。

### 旧版の4フェーズからの変化

Rev. 2 は、インシデント対応を「準備 → 検知と分析 → 封じ込め・根絶・復旧 → 事後対応」の **循環するライフサイクル** として描いていました。
Rev. 3 は、インシデントが頻繁に起き、復旧に数週間〜数か月かかる現状に合わせて、**CSF 2.0 の6機能の上に** インシデント対応を位置づけ直しています。

| Rev. 2 のフェーズ | Rev. 3（CSF 2.0）での位置づけ |
|---|---|
| 準備（Preparation） | **Govern・Identify・Protect**（インシデント対応そのものではなく、その前提となる活動） |
| 検知と分析（Detection & Analysis） | **Detect**（＋ Identify の改善カテゴリ ID.IM） |
| 封じ込め・根絶・復旧 | **Respond・Recover**（＋ ID.IM） |
| 事後対応（Post-Incident Activity） | **Identify の改善カテゴリ（ID.IM）** |

```text
            Detect  ─  Respond  ─  Recover        … インシデント対応
                 ↘        ↓        ↙
               Improvement（ID.IM）               … すべての活動から教訓を集め、すべての機能へ戻す
                 ↗        ↑        ↖
            Govern  ─  Identify  ─  Protect        … 準備
```

### Rev. 3 の要点

- **インシデント対応はリスク管理の一部であり、組織の業務全体に組み込むべき**（エグゼクティブサマリー）。
- **教訓は復旧が終わるのを待たず、見つかった時点で共有する** ことが多くの場合望ましい（2.1節）。
- 法務・広報・人事・物理セキュリティ・資産の所有者・**第三者**（委託先、クラウド）の役割を決め、第三者の責任は **契約で明確にする**（2.2節）。
- 手順は定期的に試験・演習して正しさを確かめる（2.3節）。
- 手順の細部は変化が速く、1つの静的な文書では保守できないため、Rev. 3 は **「何を考慮すべきか」** に絞り、具体的な手順は NIST の [Incident Response プロジェクトのページ](https://csrc.nist.gov/projects/incident-response) や CISA などの随時更新される資料に委ねています。

## 2. 各国の実践資料

| 機関 | 資料 | 使いどころ |
|---|---|---|
| CISA | [Federal Government Cybersecurity Incident and Vulnerability Response Playbooks](https://www.cisa.gov/resources-tools/resources/federal-government-cybersecurity-incident-and-vulnerability-response-playbooks) | 対応手順のひな形（連邦機関向けだが民間でも参考になる） |
| CISA | [#StopRansomware Guide](https://www.cisa.gov/stopransomware/ransomware-guide) | ランサムウェア被害時のチェックリスト |
| NCSC-UK | [Incident management](https://www.ncsc.gov.uk/collection/incident-management) | 計画づくりの考え方と、対応の流れ |
| NCSC-UK | [Exercise in a Box](https://www.ncsc.gov.uk/section/exercise-in-a-box/overview) | 無料の演習キット（シナリオと進行ガイド） |
| ANSSI / CERT-FR | [En cas d'incident](https://cyber.gouv.fr/en-cas-dincident) | フランスでの初動と報告先 |
| IPA | [セキュリティインシデント対応机上演習教材](https://www.ipa.go.jp/security/sec-tools/ttx.html) | 日本語の机上演習（PowerPoint と実施マニュアル） |
| IPA | 中小企業の情報セキュリティ対策ガイドライン 付録8「インシデント対応の手引き」 | 中小企業の初動の流れ |

## 3. 初動の基本（どの資料にも共通すること）

1. **記録を始める**：いつ、誰が、何を見て、何をしたか。後の報告と原因究明の土台になります。
2. **封じ込め**：影響を受けた端末をネットワークから切り離します。**電源は切らない**（メモリ上の証拠が消えるため）。認証情報・トークン・API キーを失効させます。
3. **保全**：ログ（認証・プロキシ・EDR・クラウドの監査ログ）を、攻撃者が触れられない場所へ退避します。
4. **連絡**：社内の決められた窓口、委託先・クラウド事業者、必要に応じて外部の専門家に連絡します。
5. **報告**：法令・契約上の報告義務を確認します（日本では個人情報保護委員会への報告、業種によっては所管省庁、JPCERT/CC への連絡など）。
6. **復旧と教訓**：バックアップから戻す前に侵入経路を塞ぎます。教訓を ID.IM（改善）として記録し、Govern〜Protect に戻します。

本リポジトリの [docs/08](../08-detection.md) には、API の不正利用を想定した初動手順と検知クエリがあります。

## 4. 演習の進め方

1. IPA の机上演習教材、または NCSC-UK の Exercise in a Box からシナリオを1つ選びます（ランサムウェアが最初の題材として扱いやすい）。
2. 参加者：経営層・情報システム・法務・広報。**技術者だけで行わない** のがポイントです（SP 800-61r3 の役割の考え方）。
3. 「誰が判断するか」「どの時点で外部に連絡するか」「バックアップは本当に戻せるか」を確認します。
4. 見つかった課題を、[F2](F2-frameworks.md) で作った CSF 2.0 の現在プロファイルに反映します。

## 確認問題

1. SP 800-61r3 で、旧版の「準備」フェーズは CSF 2.0 のどの機能に対応づけられていますか。
2. 「教訓は復旧後にまとめて共有する」という運用は、Rev. 3 の考え方と合っていますか。
3. 感染が疑われる端末の電源をすぐに切ってはいけない理由を説明してください。

## 出典

- NIST SP 800-61 Rev. 3：<https://csrc.nist.gov/pubs/sp/800/61/r3/final> ／ PDF：<https://doi.org/10.6028/NIST.SP.800-61r3>
- CISA Incident and Vulnerability Response Playbooks：<https://www.cisa.gov/resources-tools/resources/federal-government-cybersecurity-incident-and-vulnerability-response-playbooks>
- CISA #StopRansomware Guide：<https://www.cisa.gov/stopransomware/ransomware-guide>
- NCSC-UK Incident management：<https://www.ncsc.gov.uk/collection/incident-management>
- NCSC-UK Exercise in a Box：<https://www.ncsc.gov.uk/section/exercise-in-a-box/overview>
- ANSSI En cas d'incident：<https://cyber.gouv.fr/en-cas-dincident>
- IPA セキュリティインシデント対応机上演習教材：<https://www.ipa.go.jp/security/sec-tools/ttx.html>
- IPA 中小企業の情報セキュリティ対策ガイドライン：<https://www.ipa.go.jp/security/guide/sme/about.html>
