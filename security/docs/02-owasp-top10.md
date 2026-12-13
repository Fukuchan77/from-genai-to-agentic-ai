# 02. OWASP Top 10:2025 と API Security Top 10:2023

Web アプリには **Top 10:2025**、API には **API Security Top 10:2023**（現行の最新版）を使います。

## OWASP Top 10:2025（2021年版との対応）

| 2025 | カテゴリ | 2021年版からの変化 | 代表的な対策 |
|---|---|---|---|
| A01 | Broken Access Control | 1位のまま。**SSRF（2021年版 A10）を統合** | デフォルト拒否、オブジェクト単位の所有者検証、外向きリクエスト先の許可リスト |
| A02 | Security Misconfiguration | A05 から上昇 | 設定の IaC 化、管理画面・BI ツールの非公開化、詳細なエラー表示の抑止 |
| A03 | **Software Supply Chain Failures**（新） | A06「Vulnerable and Outdated Components」を拡張し、ビルド・配布・更新までを含む | SCA、SBOM、クールダウン、SHA 固定、Trusted Publishing |
| A04 | Cryptographic Failures | A02 から下降 | TLS 1.2 以上（できれば 1.3）、AEAD、Argon2id、鍵管理 |
| A05 | Injection | A03 から下降 | パラメータ化クエリ、NoSQL の演算子注入対策（型の強制） |
| A06 | Insecure Design | A04 から下降 | 脅威モデリング、レート制限の設計、業務フローの悪用対策 |
| A07 | Authentication Failures | 名称変更 | パスキー・MFA、短命トークン、総当たり対策 |
| A08 | Software or Data Integrity Failures | 順位維持 | 署名検証、安全なデシリアライズ、CI の保護 |
| A09 | Security Logging and Alerting Failures | 名称変更（Monitoring から Alerting へ） | 監査ログ、改ざん防止、**アラートまでつなげる** |
| A10 | **Mishandling of Exceptional Conditions**（新） | 新設。エラー処理の不備や fail-open など | **fail-closed**、例外時に認可をスキップしない、エラー詳細を外部に出さない |

> A10:2025 の考え方は、`examples/` の「認可チェックで例外が起きたら拒否する」実装に反映しています。

## OWASP API Security Top 10:2023

| ID | 名称 | JPCERT-AT-2026-0030 との関係 |
|---|---|---|
| API1 | Broken Object Level Authorization（BOLA） | ケース B：ID を書き換えて他人のデータを取得する |
| API2 | Broken Authentication | 窃取した API キーの再利用 |
| API3 | Broken Object Property Level Authorization（BOPLA） | ケース B：`role` などをリクエストに含めて権限を変更する（マスアサインメント） |
| API4 | Unrestricted Resource Consumption | レート制限やページング上限がない |
| API5 | Broken Function Level Authorization（BFLA） | ケース B：UI に出ていない管理 API を直接呼び出す |
| API6 | Unrestricted Access to Sensitive Business Flows | 不正アカウントの大量作成 |
| API7 | Server Side Request Forgery | – |
| API8 | Security Misconfiguration | ケース C：BI ツールの外部公開 |
| API9 | Improper Inventory Management | 「非公開のつもり」だった API の存在 |
| API10 | Unsafe Consumption of APIs | 連携先 API の応答を無条件に信用する |

## 実装パターン（examples/ に動くコードとテストがあります）

```python
# API1 BOLA：所有者を条件に含めて取得する。存在しない場合と区別できない 404 を返す
doc = repo.get_owned(doc_id, owner_id=current_user.id)
if doc is None:
    raise NotFound()

# API3 BOPLA：更新してよいフィールドを許可リストで指定する
UPDATABLE = {"display_name", "email"}
changes = {k: v for k, v in body.items() if k in UPDATABLE}   # 許可リスト外は拒否（400）が望ましい

# API5 BFLA：エンドポイントごとに必要なロールを宣言し、デフォルトは拒否
@requires_role("admin")
def create_admin(...): ...
```

出典: https://owasp.org/Top10/2025/ ／ https://owasp.org/API-Security/editions/2023/en/0x11-t10/
