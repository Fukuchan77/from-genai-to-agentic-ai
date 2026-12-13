# 08. 検知と初動

## 方針

- **User-Agent による検知は補助**と考えてください。JPCERT-AT-2026-0030 では `curl/7.88.1`、`python-requests/2.34.2`、`Metabase-GHSA-vwf4/2.0` などの UA が公表されていますが、**通常の Chrome の UA も使われています**。
- 検知の主軸は**振る舞い**に置きます。具体的には次のようなパターンです。
  - 同じ送信元やトークンから 401/403/404 が急増する（列挙や BOLA の探索）
  - 管理者以外が権限変更 API を呼び出す
  - パラメータに NoSQL の演算子が含まれる
  - Web シェル（`.war`、`.jsp`）が新たに配置される
- 公表された IOC（IP アドレス）は、**割り当てが変わる可能性があるため期限を付けて**照合します。

## 本リポジトリの検知ルール

| ファイル | 検知内容 | 対応する手口 |
|---|---|---|
| [`detection/queries/01_error_burst.sql`](../detection/queries/01_error_burst.sql) | 送信元とトークンごとの 401/403/404 の急増 | BOLA・エンドポイント探索 |
| [`detection/queries/02_privilege_change.sql`](../detection/queries/02_privilege_change.sql) | 管理者以外による権限変更・アカウント作成 API の呼び出し | ケース B・BFLA |
| [`detection/queries/03_nosql_operator.sql`](../detection/queries/03_nosql_operator.sql) | `$ne`、`$regex`、`$gt`、`$where` を含むリクエスト | ケース B・NoSQL インジェクション |
| [`detection/queries/04_object_enumeration.sql`](../detection/queries/04_object_enumeration.sql) | 1つのトークンが短時間に多数の異なるオブジェクト ID にアクセスする | BOLA・大量取得 |
| [`detection/sigma/webshell_war_upload.yml`](../detection/sigma/webshell_war_upload.yml) | Tomcat の manager 経由の WAR デプロイ、`.jsp` への不審な POST | ケース D |
| [`detection/sigma/api_privilege_change_non_admin.yml`](../detection/sigma/api_privilege_change_non_admin.yml) | 権限変更 API（Sigma 形式） | ケース B |

SQL は PostgreSQL 系の方言で書いています。前提とするログ項目は `access_logs(ts, client_ip, token_id, actor_role, method, path, query, status, user_agent)` です。
お使いの SIEM（CloudWatch Logs Insights、Datadog、Splunk、Sentinel など）の書式に合わせて読み替えてください。汎用のルールは **SigmaHQ/sigma** を参照してください。

## 初動（侵害が疑われたとき）

1. **封じ込め**：該当する API キー・トークン・セッションを即時に失効させる。管理系の外部公開を止める。
2. **保全**：アクセスログ、アプリのログ、WAF のログを、改ざんされない保管先に退避する。
3. **範囲の特定**：上の検知クエリを、時間範囲を広げて実行する。IOC と照合する。
4. **ローテーション**：同じ環境の**すべてのシークレット**を一斉に入れ替える。Trivy の事例では、ローテーションが一部にとどまったことが再侵害の原因になりました。
5. **報告**：個人情報保護委員会への報告要否、JPCERT/CC への連絡、監督官庁への報告を判断する。
