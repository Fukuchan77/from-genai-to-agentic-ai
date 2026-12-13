# 07. 防御設定（Nginx・トークン・認証）

## 1. Nginx（API ゲートウェイ）

設定例は [`config/nginx/api.conf`](../config/nginx/api.conf) にあります。旧版からの主な変更点は次のとおりです。

| 項目 | 旧版 | 現行 |
|---|---|---|
| HTTP/2 | `listen 443 ssl http2;` | `listen 443 ssl;` と `http2 on;`（nginx 1.25.1 以降。旧書式は非推奨の警告が出る） |
| クリックジャッキング対策 | `X-Frame-Options` のみ | CSP の `frame-ancestors` が主。`X-Frame-Options` は古いブラウザ向けに併用 |
| レート制限 | 全体で1つのゾーン | ログイン・パスワードリセット・アカウント作成は**個別の厳しいゾーン**にする。応答は `limit_req_status 429` |
| 管理系の公開 | `/admin` などを IP で制限 | **BI ツールや管理画面は、そもそも外部公開のサーバに置かない**。IP 制限は多層防御の一つと考える |
| バージョン表示 | – | `server_tokens off;` |
| X-XSS-Protection | – | 付けない（または `0`）。OWASP Secure Headers Project の推奨 |

> HSTS の `preload` は、**すべてのサブドメインが HTTPS に対応していることを確認してから**付けてください。いったん preload リストに登録されると、取り消しに時間がかかります。

## 2. JWT（RFC 8725）

- 受け入れる `alg` をサーバー側の**許可リストで固定**する。`none` と、アルゴリズム混同（RS256 と HS256）を拒否する。
- `iss`、`aud`、`exp`、`nbf` を必ず検証する。
- アクセストークンは短命（5〜15分）にする。リフレッシュトークンは使うたびにローテーションし、再利用を検知したら一族ごと失効させる。
- ブラウザでは、リフレッシュトークンを `HttpOnly; Secure; SameSite` の Cookie に保存する。
- JPCERT のケース B（窃取した API キーの使用）を踏まえ、**スコープの最小化、有効期限、即時失効の手段**を用意する。

## 3. OAuth 2.0（RFC 9700：Security BCP、2025-01）

- 認可コードフローでは **PKCE を必須**にする。Implicit と ROPC（パスワードを直接送る方式）は使わない。
- リダイレクト URI は**完全一致**で照合する。
- 送信者制約付きトークン（DPoP または mTLS）を検討する。
- SaaS 連携の OAuth トークンは**棚卸しし、スコープを最小化し、IP を制限する**（Salesloft Drift の事例の教訓）。

## 4. 認証

- フィッシングに強い**パスキー（WebAuthn）**を優先する。金融庁の監督指針の改正や、npm の 2FA 方針も同じ方向です。
- 総当たり対策：アカウント単位と IP 単位の両方でレートを制限する。CAPTCHA は補助として使う。

出典: https://nginx.org/en/docs/http/ngx_http_v2_module.html ／ https://owasp.org/www-project-secure-headers/ ／ https://www.rfc-editor.org/rfc/rfc8725 ／ https://www.rfc-editor.org/rfc/rfc9700
