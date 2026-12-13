# OWASP crAPI（API セキュリティの演習環境）

crAPI（completely ridiculous API）は、BOLA、BFLA、マスアサインメント、JWT の検証不備、過剰なデータ露出、レート制限の欠如などを安全に試せる、意図的に脆弱な API です。

## 起動（2026-10 時点の公式手順）

docker-compose.yml を単体でダウンロードする旧手順から、**リポジトリを取得して `deploy/docker` で起動する**手順に変わりました。docker compose 1.27.0 以上が必要です。

```bash
# サブシェルで実行する。途中で失敗したら、そこで止まり、元のディレクトリで docker compose を動かさない
(
  set -eu
  # 可変の main ブランチではなく、確認済みのコミットをチェックアウトする（サプライチェーン対策）。
  # git はオブジェクトの ID（コミットのハッシュ）でデータを検証するので、別のハッシュを記入する必要はない
  CRAPI_SHA=700f03d12a392d9e408260b4beae72ed02a4a1a4
  work="$(mktemp -d)"   # 予測可能な /tmp ではなく、実行ごとの専用ディレクトリを使う
  git clone --quiet --filter=blob:none --no-checkout https://github.com/OWASP/crAPI.git "$work/crAPI"
  cd "$work/crAPI"
  git checkout --quiet --detach "$CRAPI_SHA"
  test "$(git rev-parse HEAD)" = "$CRAPI_SHA"   # 念のため、固定したコミットであることを確認する
  cd deploy/docker
  docker compose pull
  docker compose -f docker-compose.yml --compatibility up -d
)
# Web: http://127.0.0.1:8888   メール（MailHog）: http://127.0.0.1:8025
```

- **固定したコミット**: `700f03d`（`v1.1.6` タグの付いたコミット。2026-12-10 時点の `main` の先頭）。上流を更新するときは、差分を確認してから `CRAPI_SHA` を更新します。
- **git が検証すること**: コミットのハッシュは内容から決まるので、固定した SHA と異なる内容のソースは取得できません。既存のコミットに別の内容を当てはめるには SHA-1 の第二原像攻撃が必要で、現実的ではありません（git は既知の衝突攻撃も SHA-1DC で検出します）。
- **イメージは固定されていません**: ソースは固定しますが、compose が取得するイメージ（`crapi/*:${VERSION:-latest}`）は可変の `latest` タグです。`1.1.6` のタグがあるのは `crapi/crapi-identity` だけで、ほかの 6 つ（community、workshop、chatbot、web、mailhog、gateway-service）にはリリースタグがない（2026-12-10 時点）ので、`VERSION=1.1.6` にすると取得に失敗します。完全に固定したい場合は、`docker compose` に渡す override ファイルでイメージを `@sha256:` のダイジェストに置き換えてください。この演習環境は 127.0.0.1 にだけバインドする前提です。Juice Shop と ZAP のタグ固定（`.sdd/security/reviewed-decisions.md` の ACCEPTED_RISK）と同じ性質のリスクです。

- 既定ではローカルホストにバインドされます。**`LISTEN_IP="0.0.0.0"` は、隔離されたネットワークの中でだけ**使ってください。
- 停止するとき：`docker compose -f docker-compose.yml --compatibility down --volumes`
- 最新の手順は https://github.com/OWASP/crAPI/blob/develop/docs/setup.md で確認してください。

## 演習の進め方（docs/09 の第2週）

| 演習 | crAPI での再現 | 修正パターン |
|---|---|---|
| BOLA（API1） | 車両 ID を書き換えて他人の位置情報を取得する | `examples/` の `get_document()`（所有者とテナントで検索） |
| BOPLA（API3） | 注文の更新で `status` や `quantity` を不正に変更する | `apply_profile_update()`（許可リスト、未知のキーは 400） |
| BFLA（API5） | 一般ユーザーで管理者向け API を呼び出す | `requires_role()`（fail-closed） |
| API4 | 大量のリクエストやページング上限の欠如 | `clamp_limit()` と `config/nginx/api.conf` のレート制限 |
| API2 | JWT の検証不備 | docs/07（alg の固定、`iss`・`aud`・`exp` の検証） |
