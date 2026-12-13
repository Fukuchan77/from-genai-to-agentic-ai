# 05. 動的テスト（DAST）― ZAP

- **名称**：現在の名称は「ZAP」で、公式では「ZAP by Checkmarx」と表記されています。旧称の「OWASP ZAP」は使わないでください。
- **最新版**：2.17.0（Java 17 以上が必要）
- **Docker イメージ**：`ghcr.io/zaproxy/zaproxy:stable`。ほかに `:bare`（CI 向けの最小構成）、`:weekly`、`:nightly` があります。Docker Hub では `zaproxy/zap-stable` です。
  旧イメージの `owasp/zap2docker-*` は**非推奨**です。

## スキャンの種類と使いどころ

| 種類 | スクリプト / Action | 内容 | 使いどころ |
|---|---|---|---|
| Baseline | `zap-baseline.py` / `zaproxy/action-baseline` v0.15.0 | スパイダーとパッシブスキャンのみ（攻撃はしない） | PR ごと、本番に近いステージング |
| API scan | `zap-api-scan.py` / `zaproxy/action-api-scan` v0.10.0 | OpenAPI・SOAP・GraphQL の定義を読み込んでアクティブスキャン | API を変更したとき、夜間 |
| Full scan | `zap-full-scan.py` / `zaproxy/action-full-scan` v0.13.0 | スパイダーとアクティブスキャン | 隔離環境で夜間 |
| Automation Framework | `zap.sh -cmd -autorun zap.yaml` | 手順を YAML で定義する | 認証付きのシナリオ、再現性が必要なとき |

> ⚠ アクティブスキャンは実際に攻撃リクエストを送ります。**自分の管理下にあり、許可を得た環境だけ**を対象にしてください。

## 手動でのインターセプト診断

1. ZAP を起動し、ブラウザのプロキシを `127.0.0.1:8080` に向け、ZAP の CA 証明書を（検証用のブラウザプロファイルに限って）入れる。
2. 普段どおり操作しながら、次の点を確認する。
   - セキュリティヘッダー：HSTS、CSP（`frame-ancestors`）、`X-Content-Type-Options`、`Referrer-Policy`
   - Cookie 属性：`HttpOnly`、`Secure`、`SameSite`
3. BOLA を試す：リクエストを再送するときに ID だけを書き換え、他人のリソースが返ってこないことを確かめる。

## ローカルでの実行

```bash
# Juice Shop を起動してから Baseline を実行（labs/docker-compose.yml を参照）
docker compose -f labs/docker-compose.yml up -d juice-shop
docker compose -f labs/docker-compose.yml run --rm zap-baseline

# OpenAPI 定義を使った API スキャン
docker run --rm --network host -v "$(pwd)":/zap/wrk/:rw -t ghcr.io/zaproxy/zaproxy:stable \
  zap-api-scan.py -t http://127.0.0.1:8888/openapi.json -f openapi -r api-report.html
```

- Automation Framework の定義例：[`config/zap/automation.yaml`](../config/zap/automation.yaml)
- 誤検知を抑えるルールファイル：[`config/zap/rules.tsv`](../config/zap/rules.tsv)

## CI

[`security-dast.yml`](../../.github/workflows/security-dast.yml) は手動実行のみです。Juice Shop をサービスコンテナとして起動し、ZAP Baseline を実行して、レポートを成果物として保存します。外部のサイトはスキャンしません。

> 2026年には ZAP の運営元である Checkmarx 関連の Action も侵害が報じられています（二次情報）。ZAP の Action も SHA で固定しています。
