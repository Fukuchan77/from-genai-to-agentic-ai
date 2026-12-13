# 検証ログ（2026-10-11）

旧版の各記載がどう判定されたか、そして**何を一次情報で確認し、何が未確認か**を記録しています。

## 判定の一覧

| 旧版の記載 | 判定 | 対応 |
|---|---|---|
| JPCERT-AT-2026-0030 の引用 | ✅ 実在する。表現は一部修正 | 正式タイトルとケース A〜D に合わせた。「ハードコードされた API キー」は原文の表現に修正し、「窃取した API キーの使用」を追記 |
| 金融庁「ITレジリエンスに関する分析レポート」 | ⚠ 名称を修正。要点の一部は確認できず | 正式名称に修正。「データ保有の最小化」と「ネットワーク分離」は同レポート内に確認できなかったため、JPCERT の推奨として記載 |
| Black Hat Python 2nd の章構成 | ✅ おおむね正しい | 全章の対応表に拡充した |
| OWASP Top 10（2021） | ❌ 古い | 2025年版に全面改訂 |
| OWASP API Security Top 10 | ✅ 2023年版が最新 | API6〜API10 を追記 |
| `pnpm.overrides`（package.json） | ❌ v11 以降は読まれない | `pnpm-workspace.yaml` に移した |
| `pnpm audit` のオプション | ✅ 有効 | `--fix=update`、`--ignore`（GHSA ID）、`audit.level` と `audit.ignore` を追記 |
| `pip-audit` のオプション | ✅ 有効 | `-s osv` と、`uv audit` との併用を追記 |
| `actions/checkout@v4`、`pnpm/action-setup@v3`、`setup-python@v5`、`zaproxy/action-baseline@v0.12.0` | ❌ 古く、タグ参照 | 最新版を**コミット SHA で固定** |
| OWASP ZAP、`owasp/zap2docker` | ❌ 名称とイメージが古い | ZAP、`ghcr.io/zaproxy/zaproxy:stable` に変更 |
| OWASP Top 10 for LLM | ✅ 2025年版 | Agentic Top 10 2026 を追加 |
| Microsoft Agent Governance Toolkit | ✅ 実在する（MIT、v4.0.0） | 機能と注意点を記載 |
| 思考過程（CoT）を監査ログに保存 | ⚠ 推奨しない | 入力・ツール呼び出し・結果・承認の記録に変更 |
| Nginx の `listen ... http2` | ❌ 非推奨の書式 | `http2 on;` に変更 |
| UA による攻撃ツールの検知 | ⚠ 補助にとどまる | 振る舞いの検知を主軸にした |
| crAPI の起動手順 | ⚠ 手順が変更された | zip を取得して `deploy/docker` で起動する手順に更新 |

## Claude が直接確認したこと（2026-10-11）

- **GitHub Actions の SHA**：`git ls-remote` で各リポジトリの最新リリースタグを取得しました。注釈付きタグは `^{}` で参照先のコミットまでたどっています。
- **Action の入力パラメータ**：`zaproxy/action-baseline`、`zizmor-action`、`harden-runner`、`pnpm/action-setup` の `action.yml` を読み、入力名と既定値を確認しました。ZAP の Action は `--network="host"` で起動するため、サービスコンテナに `localhost` で届くことも確認しています。
- **pnpm**：pnpm.io で 12.x のドキュメント（`audit.level`、`audit.ignore`、`minimumReleaseAge` など）と、12.0 の破壊的変更を確認しました。npm の `latest` タグはまだ 11 系を指しています。
- **参考リポジトリ**：すべてのリポジトリが存在することを確認し、最終コミット日を取得しました。PyRIT と damn-vulnerable-llm-agent の移転、Agent Governance Toolkit が MIT ライセンスであること、ASVS 5.0 のタグがあることも確認しています。
- **実装例**：`examples/` のテストをローカルで実行し、すべて通ることを確認しました（Python 3.13 で17件、Node.js 22 で20件）。
- **Nginx 設定**：nginx 1.31.7 をソースからビルドし、`config/nginx/api.conf` を読み込ませて動作を確認しました。`nginx -t` の構文チェックに加え、次の挙動を実際のリクエストで確かめています。
  - `/.env` と `*.sql` は 404
  - `/admin/` と `/metabase/` は 403
  - ログインは6回目の後、7回目から 429
  - HTTP から HTTPS への 301 リダイレクト
  - セキュリティヘッダーの付与
- **検知 SQL**：PostgreSQL 16 にテストデータを投入して `detection/queries/*.sql` を実行し、想定した行だけが検出されることを確認しました。管理者による正規の操作や、無害なクエリは検出されません。
- **ワークフロー**：actionlint 1.7.12 の指摘はゼロです。zizmor 1.30.1（offline）も既定の設定では指摘ゼロです。pedantic の設定では、DAST のサービスイメージがダイジェストで固定されていないという指摘が1件だけ残ります（Docker Hub に接続できずダイジェストを取得できなかったため。コメントで明記しています）。

## 二次情報のみ、または未確認のもの（教材に載せる前に一次情報で確認してください）

- OWASP Agentic Top 10 v2.01（2026-06）への更新
- Checkmarx 関連の Action への TeamPCP による侵害
- GitHub ホストランナーでの Node 20 廃止の正確な日付
- 国内企業のランサムウェア被害事例の詳細（各社の適時開示で確認）
- 金融庁 2026年版レポートの数値（第2編の一次 PDF で確認）
- Black Hat Python 日本語版の章題
- nginx、RFC 8725、RFC 9700 の各節（確立した仕様ですが、今回は公式ページを再取得していません）

## SHA の更新手順

```bash
# 例：checkout の最新タグとコミット SHA
git ls-remote --tags --sort=-v:refname https://github.com/actions/checkout | grep -E 'refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(\^\{\})?$' | head -2
```

通常は Dependabot（リポジトリ根の `.github/dependabot.yml`、`/security/...` の 3 エントリ）の PR に任せてください。手で書き換えるのは、Dependabot が対応していないときだけにします。

---

# 2026-11-27 基礎編（docs/foundations/）の追加

NIST・CISA・ENISA・NCSC-UK・CERT-FR/ANSSI・IPA の一次情報を根拠に、基礎編 F0〜F7 を追加しました。各資料は公式ページを取得して版・日付・要点を確認しています。

## 一次情報で確認したこと

| 項目 | 確認内容 | 確認元 |
|---|---|---|
| IPA 情報セキュリティ教材・ツール | 掲載教材15件と URL、更新履歴（最新 2026-08-28） | ipa.go.jp/security/sec-tools/ |
| IPA 中小企業の情報セキュリティ対策ガイドライン | 第4.0版（2026-03-27）、6か条化、自社診断の2項目追加、SCS 評価制度との整合、付録1〜8 | IPA プレス発表・ガイドラインページ |
| IPA CPG 2.0 翻訳版 | ページの存在と題名 | ipa.go.jp/security/controlsystem/cisacpgs.html |
| NIST CSF 2.0 | 2.0 が現行。QSG SP 1308（2026-03 最終版）、SP 1347（2026-08-25 最終版） | nist.gov のニュース |
| NIST SP 800-63-4 | 2025-07-31 公開、A/B/C の構成。63B-4 §3.1.1.2 のパスワード要件（15文字／MFA 時8文字、組成ルール禁止、定期変更禁止、ブロックリスト）、AAL2 でのフィッシング耐性オプション提供義務、同期型認証器は AAL2 まで・AAL3 不可 | csrc.nist.gov、pages.nist.gov/800-63-4 |
| NIST SP 800-61r3 | 2025-04-03 公開、Rev. 2 を置き換え。旧4フェーズと CSF 2.0 の6機能の対応（表1・図2） | csrc.nist.gov、PDF 冒頭〜3章の前半 |
| NIST SSDF | v1.2（SP 800-218r1）初期ドラフト 2025-12-17、意見募集 2026-01-30 締切、最終版の告知なし | csrc.nist.gov |
| CISA CPG 2.0 | 2025-12-11 公開、CSF 2.0 の6機能で再編、Govern 新設 | CISA の告知メール（govdelivery） |
| CISA SSVC | 判定結果（Track / Track* / Attend / Act）と5つの判定要素 | cisa.gov |
| ENISA Threat Landscape 2025 / 2026 | 公開日、対象期間、主要な数値 | enisa.europa.eu |
| NCSC-UK CAF | 4.0（2025-08-06 ブログ）、目的 A〜D と原則、4つの主な変更 | ncsc.gov.uk |
| NCSC-UK Vulnerability management | v2.1（2026-05-01 レビュー）の6項目 | ncsc.gov.uk |
| ANSSI 衛生ガイド | 42の対策、10章の章題、2017年版 | messervices.cyber.gouv.fr |
| CERT-FR | 公開物の7分類と番号形式、Alerte の節構成、`cert.cyber.gouv.fr` への移転 | cert.cyber.gouv.fr |
| EU CRA | 報告義務 2026-09-11、主な義務 2027-12-11 | digital-strategy.ec.europa.eu |
| リンク | 基礎編で使う主要 URL 22件が HTTP 200 を返すこと | 各公式サイト |

## 二次情報のみ、または未確認のもの（教材に載せる前に一次情報で確認してください）

- **CISA CPG 2.0 の目標数（Govern 5・Identify 5・Protect 19・Detect 2・Respond 2・Recover 1）と Govern の目標名**：INTERNET Watch（2026-02-10）と Covington Inside Privacy（2025-12-23）の記事によります。CISA の PDF（CPG_Report_2.0_508c.pdf）は取得できませんでした。
- **Cyber Essentials の Danzell 質問セットの変更点**（クラウドの MFA 必須、14日以内のパッチ、自動不合格の条件）：NCC Group の記事（2026-03-13）によります。NCSC・IASME の要件文書の版番号は未確認です。Cyber Essentials の5つの管理策の名称は従来から変わっていない前提で記載しています。
- **CISA のフィッシング耐性 MFA ファクトシート**：ページの取得に失敗したため、URL と内容（FIDO2/WebAuthn と PKI、番号照合）は既知の内容に基づいています。
- **CISA Secure by Design の3原則の文言**：cisa.gov のページには原則の一覧がなく、共同ガイド「Shifting the Balance of Cybersecurity Risk」本文は取得していません。
- **CRA の単一報告プラットフォームを ENISA が運用すること**：欧州委員会のページには明記がなく、規則本文での確認が必要です。
- **ANSSI 衛生ガイドで、バックアップの対策がどの章に属するか**（F3 の表では IX 章としています）。
- **NIST SP 800-61r3 の表3（Detect・Respond・Recover の推奨事項）の細目**：PDF の後半は全文を取得できなかったため、基礎編では要点のみを記載しています。
- **NIST SP 1299 の日本語版 PDF**：検索結果で URL を確認したのみで、内容は開いていません。
- **ENISA Threat Landscape 2025 の数値**：2025-10 のプレスリリースによります。2026-09-22 の v1.3 で数値が修正されているため、PDF で再確認してください。
