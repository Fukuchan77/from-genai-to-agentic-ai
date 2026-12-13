# 09. 4週間ハンズオンプラン

| 週 | テーマ | やること | 完了の目安 |
|---|---|---|---|
| 1 | 演習環境と ZAP の基礎 | `labs/` で Juice Shop を起動する。ZAP のプロキシ経由で操作し、パッシブスキャンの結果を読む | ヘッダーと Cookie の不備を3件以上説明できる |
| 2 | API の認可 | crAPI を構築し、BOLA・BFLA・マスアサインメントを再現する。`examples/` のテストを読み、修正パターンを自分のコードに当てはめる | `examples/` のテストに自分でケースを1つ追加できる |
| 3 | サプライチェーンと CI | 自分のプロジェクトに `config/pnpm/pnpm-workspace.yaml` の設定と `sca.yml` を導入する。全ワークフローを SHA 固定にし、zizmor の指摘をゼロにする | zizmor の指摘がゼロ、Dependabot の cooldown が有効 |
| 4 | 検知・エージェント・振り返り | `detection/` のクエリを自社ログで動かす。エージェントのツール権限を ASI01〜ASI10 で棚卸しする。JPCERT-AT-2026-0030 のケース A〜D で自社を点検する | 点検結果と残リスクを1ページにまとめる |

## 演習環境

```bash
# Juice Shop v20.5.0（必ず 127.0.0.1 にバインド）
docker compose -f labs/docker-compose.yml up -d juice-shop

# crAPI（手順は labs/crapi/README.md）
```

その他の候補：DVWA、WebGoat、VAmPI（REST API）、DVGA（GraphQL）、Damn Vulnerable LLM Agent、PortSwigger Web Security Academy。

> 脆弱アプリは**絶対に外部公開しない**でください。JPCERT のケース C・D が示す「意図しない外部公開」を、演習環境で再現してしまわないためです。
