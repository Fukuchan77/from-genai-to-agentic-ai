# Security Review — secure-dev-roadmap（リポジトリ全体監査）

- 対象: HEAD `1a5750af7c67ddd9b3a61570e3f7a523db48ab26`（差分なし、全体監査）
- 脅威モデル: `.sdd/security/threat-model.md`（`Intent: PRODUCTION`。`examples/`・`labs/` は読者が複製する前提で個別に判定）
- 先行トリアージ: `.sdd/security/reviewed-decisions.md`（該当: 候補 22）。過去の `.sdd/reviews/security-review-*.md` はなし
- 方法: 静的解析のみ（Stage 3–5）。エクスプロイトや PoC は実行していない。各候補は位置と主張だけを受け取り、偽陽性を前提に再導出した
- 補助的に確認したコード: `examples/python-api/.venv` 内の uvicorn 0.55.0 `middleware/proxy_headers.py:172-180`、`config.py:224,362`、Starlette `convertors.py:20-24`（`StringConvertor.regex = "[^/]+"`）、uvicorn `h11_impl.py:204` / `httptools_impl.py:261`（パスの `unquote`）

## サマリー

| 優先度 | 件数 |
|---|---|
| CRITICAL | 0 |
| HIGH | 0 |
| MEDIUM | 3 |
| LOW | 6 |
| Dismissed（FALSE_POSITIVE） | 15 |
| Dismissed（NON_VIABLE / SAMPLE_OR_TEST） | 0 |
| NEEDS_RESEARCH | 0 |

---

## Findings（スコア順）

### [MEDIUM] `reject_operator_injection` がトップレベルのキーを検査せず、文書化された契約（`$` で始まるキーを拒否）を満たさない（Python）

- **Location**: `examples/python-api/secure_api/authz.py:143-146`
- **CWE**: CWE-943
- **Ingress**: リポジトリ内に HTTP からの到達経路はない。唯一の呼び出し元 `apply_profile_update`（`authz.py:99-103`）は許可リストでトップレベルのキーを `display_name` / `email` に絞ってから呼ぶ。到達点は、脅威モデル B3 が信頼境界とする公開ライブラリ API の引数 `payload`（`authz.py:130`）
- **Review**: `PROVISIONALLY_VALID`
  - 根拠: docstring（`authz.py:131`）は「`{"$ne": null}` のようなオブジェクトや "$" で始まるキーが来たら拒否する」と定めている。しかしトップレベルのループ（`authz.py:143-146`）は値が `Mapping` かどうかだけを調べ、`walk(value, key)` に値を渡す。`walk` がキーを調べるのは値が `Mapping` のときだけ（`authz.py:134-137`）なので、トップレベルのキー自体はどこでも検査されない。例えば `{"$where": "..."}`（値がスカラー）や `{"$or": [{"a": 1}]}`（値がリストで、要素のキーに `$` がない）は素通りする。`.` を含むトップレベルのキーも同じ
  - R01 PASS（呼び出し側の誤用ではなく、関数自身のロジックの欠落）／R02 PASS／R03 PASS（入力 1 つで決定的に再現する）／R04 PASS／R05 PASS／R06 PASS（`examples/` だが、脅威モデルは複製されるテンプレートとして扱う）／R07 N/A／R08 N/A／R09 PASS（このクラスを防ぐ緩和策は関数内にない）／R10 PASS／R11 PASS／R12 **UNKNOWN**（リポジトリ内に、トップレベルの演算子キーを含む信頼できない入力を渡す呼び出し元がない。この関数の目的は信頼できないリクエスト本文を検査すること）
  - テスト `examples/python-api/tests/test_authz.py:70-79` には、ネストした演算子キーとオブジェクト値のケースしかない。トップレベルの `$` キーを拒否するケースがない（片側だけのテスト）
- **Viability**: `CONDITIONAL_VIABLE`。読者がこの関数を単体で、本文をそのまま検索条件にする処理（`find(body)` など）の前段に使った場合に成立する
- **Score**: Impact 3（読者のアプリでの NoSQL クエリ改変。範囲は使い方次第）＋ Likelihood 2（自動化は容易で 3、非既定の使い方なので −1）、Multiplier 1.0（外部）× 0.7（CONDITIONAL）→ `(3 + 2) × 0.7 = 3.5`
- **Fix**: トップレベルのループでも、キーが `$` で始まるか `.` を含むなら `BadRequest` にする（`walk` の Mapping 分岐と同じ判定を `payload` 自身にも適用する。例: `walk(payload, "")` で全体を走査する）。`{"$where": "x"}` と `{"$or": [{"a": 1}]}` が拒否されるテストを追加する

### [MEDIUM] `rejectOperatorInjection` がトップレベルのキーを検査しない（TypeScript 版、上と同じ欠陥）

- **Location**: `examples/ts-api/src/authz.ts:83-88`
- **CWE**: CWE-943
- **Ingress**: リポジトリ内に HTTP サーバはない。唯一の呼び出し元 `applyProfileUpdate`（`authz.ts:53-55`）は先に許可リストで弾く。到達点は B3 の公開 API 引数 `payload`（`authz.ts:72`）
- **Review**: `PROVISIONALLY_VALID`
  - 根拠: `authz.ts:83-88` は、値が配列以外のオブジェクトなら拒否し、それ以外は `walk(value, key)` に渡すだけ。`walk` がキーを調べるのはオブジェクトを走査するとき（`authz.ts:77-78`）だけなので、トップレベルのキーは未検査になる。`{ $where: "..." }` と `{ $in: [1, 2] }` が通る。Python 版と同じ仕様（`authz.ts:2`）を名乗っており、欠陥も同じ
  - R01 PASS／R02 PASS／R03 PASS／R04 PASS／R05 PASS／R06 PASS／R07 N/A／R08 N/A／R09 PASS／R10 PASS／R11 PASS／R12 **UNKNOWN**（理由は Python 版と同じ）
  - テスト `examples/ts-api/test/authz.test.ts:49-54` にもトップレベルのケースがない
- **Viability**: `CONDITIONAL_VIABLE`（Python 版と同じ）
- **Score**: `(3 + 2) × 0.7 = 3.5`
- **Fix**: `Object.entries(payload)` のループでもキーに `$` / `.` が含まれないかを検査する（あるいは `walk(payload, "")`）。テストを追加する

### [MEDIUM] nginx の管理系パス制限が `^/admin…` にしか一致せず、組み合わせる例のアプリの管理 API `/api/admin/...` は IP 制限なしで外部に出る

- **Location**: `config/nginx/api.conf:66-70`（制限の正規表現）、`config/nginx/api.conf:79-83`（実際に一致する `location /api/`）
- **CWE**: CWE-284
- **Ingress**: インターネットからのリクエスト URI（`config/nginx/api.conf:31-35` の 443 番サーバ。B4）
- **Review**: `VALID`
  - 根拠: `location ~* ^/(admin|internal|metrics|actuator|manager|metabase)(/|$)` は先頭が `/admin` のパスにしか一致しない。アップストリーム `127.0.0.1:8888`（`api.conf:18-21`）は `mise run dev:py` の待受ポート（`mise.toml:115`）と同じで、例のアプリの管理 API は `PUT /api/admin/users/{user_id}/role`（`fastapi_app.py:91`）にある。このパスは正規表現の location に一致せず、プレフィックス `location /api/` に落ちる。`allow 10.0.0.0/8; deny all;` は適用されず、レート制限だけで外部に公開される。コメント（`api.conf:64-65`）の意図「管理系・内部向けは外部に出さない」と食い違う
  - R01 PASS／R02 PASS（ヘッダーの欠落ではなく、アクセス制御の方針とパスの不一致）／R03 PASS（外部から当該パスへリクエストするだけ）／R04 PASS／R05 PASS（アプリ側の `requires_role("admin")`（`authz.py:174`）は BFLA を防ぐが、報告されているクラスはネットワーク層の公開範囲。Impact でこの緩和策を考慮した）／R06 N/A／R07 N/A／R08 N/A／R09 PASS／R10 PASS／R11 PASS／R12 PASS
- **Viability**: `VIABLE`（テンプレートを既定のまま例のアプリの前に置いた構成）
- **Score**: Impact 1（アプリ側の認可が残る多層防御の欠落。外部から管理者トークンを使えるようになる）＋ Likelihood 2（悪用には管理者トークンの窃取が要る）、Multiplier 1.0 → `(1 + 2) × 1.0 = 3.0`。MEDIUM の下限ちょうど。これを衛生上の問題とみなすなら、上限ルールにより LOW（2.9）になる
- **Fix**: 管理系の正規表現を `^/(api/(v1/)?)?(admin|internal|...)(/|$)` のように API プレフィックスも含めて一致させる。あるいは例のアプリの管理 API を `/admin/...` に移す。どちらか一方に揃える

### [LOW] 管理者のロール変更が対象ユーザーのテナントを検証しない（テナント横断の権限変更）

- **Location**: `examples/python-api/secure_api/authz.py:174-179`（呼び出し: `examples/python-api/secure_api/fastapi_app.py:91-100`）
- **CWE**: CWE-639
- **Ingress**: パスパラメータ `user_id`（`fastapi_app.py:91-93`）
- **Review**: `PROVISIONALLY_VALID`
  - 根拠: `change_user_role` は `@requires_role("admin")` による機能単位の判定（BFLA）しか行わない。`target_user_id` が `principal.tenant_id` に属するかを確かめる処理はない（`authz.py:175-179`）。同じモジュールの文書はテナントを検索条件に含める（`authz.py:68-71`）ので、テナントは境界として扱われている。脅威モデルも「Tenant admin — Acting across tenant boundaries」を挙げている。ただしリポジトリ内にはユーザーストアも永続化もなく、関数は入力をそのまま返してログに出すだけ。テナントも `t1` しかない（`fastapi_app.py:39-42`）
  - R01 PASS（関数自身の認可ロジックの欠落）／R02 PASS／R03 **UNKNOWN**（リクエストは成功するが、リポジトリ内では状態が変わらない）／R04 PASS／R05 PASS／R06 PASS／R07 N/A／R08 N/A／R09 PASS／R10 PASS／R11 PASS／R12 PASS
  - テスト（`test_authz.py:96-101`、`authz.test.ts:66-67`）はメンバーの拒否と管理者の許可しか見ていない。別テナントのユーザーを対象にするケースがない
- **Viability**: `CONDITIONAL_VIABLE`。読者がこのパターンに永続化とマルチテナントのユーザーストアを足した場合に成立する
- **Score**: Impact 4（テナントを越えるので高権限の上限は外れる。認可の直接バイパスなので 4 以上）＋ Likelihood 2（自動化は容易で 3、読者側の統合が前提なので −1）、Multiplier 0.5（管理者権限が必要）× 0.7（CONDITIONAL）→ `(4 + 2) × 0.35 = 2.1`
- **Fix**: 対象ユーザーをテナントで絞って取得する（`find_user(target_user_id, tenant_id=principal.tenant_id)`。見つからなければ `NotFound`）処理をパターンに加え、TS 版にも同じ処理を入れる。別テナントを対象にすると拒否されるテストを追加する

### [LOW] crAPI を `main` ブランチのアーカイブから取得し、検証せずに起動している

- **Location**: `labs/crapi/README.md:9-13`
- **CWE**: CWE-494
- **Ingress**: `https://github.com/OWASP/crAPI/archive/refs/heads/main.zip`（`labs/crapi/README.md:10`。B6）
- **Review**: `VALID`
  - 根拠: 可変の `main` ブランチを取得して `docker compose pull` と `up` を実行するので、上流が侵害されれば任意のコンテナ定義（ホストのマウントを含む）が読者の端末で動く。リポジトリ自身の方針「すべて固定する」（`mise.toml:4`）とも食い違う。ただしこれは上流の公式手順（`README.md:5-7,19`）をなぞったもの
  - R01 PASS／R02 PASS（コードの実行に至る参照）／R03 PASS（前提の上流侵害は、脅威モデル B6 で宣言済みの脅威アクター）／R04 PASS／R05 PASS／R06 PASS／R07 N/A／R08 N/A／R09 PASS／R10 PASS／R11 PASS／R12 PASS
  - 補足: `/tmp/crapi.zip` と `/tmp/crAPI-main` も予測可能なパスになっている（候補 20 と同じクラス）
- **Viability**: `VIABLE`（文書の既定手順）
- **Score**: Impact 3（開発者端末での任意コンテナの実行）＋ Likelihood 1（純粋に理論上）、Multiplier 1.0 × 0.7（利用者の操作が必要）→ `(3 + 1) × 0.7 = 2.8`
- **Fix**: コミット SHA のアーカイブ（`archive/<sha>.zip`）を取得し、SHA-256 を照合する手順にする。`mktemp -d` で一時ディレクトリを作る。compose 内のイメージを `VERSION` で固定する方法も記載する

### [LOW] コンテナイメージをダイジェストではなくタグで指定している (prior: ACCEPTED_RISK)

- **Location**: `.github/workflows/dast.yml:23,41`、`labs/docker-compose.yml:10,17`
- **CWE**: CWE-829
- **Ingress**: レジストリ上の可変タグ `ghcr.io/zaproxy/zaproxy:stable`、`bkimminich/juice-shop:v20.5.0`（B6）
- **Review**: `VALID`。R01–R12 はすべて PASS または N/A
- **Viability**: `VIABLE`
- **Score**: Impact 3 ＋ Likelihood 1、Multiplier 0.7（手動実行が必要）→ `(3 + 1) × 0.7 = 2.8`
- **先行判断との照合**: 台帳の再確認条件（2027-03-01、または自動トリガーか書き込み権限の追加）はまだ満たされていない。`dast.yml:5-6` は `workflow_dispatch` のみ、`dast.yml:8-9` は `contents: read` のまま、compose は `127.0.0.1` にバインドしている（`docker-compose.yml:12`）。新しいコード上の証拠はないので、判断は変えない
- **Fix**: 台帳どおり。期限か条件に達したら `@sha256:` で固定する

### [LOW] `audit:py` が予測可能な一時パスに書き込み、そこから読む

- **Location**: `mise.toml:127-130`
- **CWE**: CWE-377 / CWE-367
- **Ingress**: 共有 `/tmp` 上の固定ファイル名 `secure-api-requirements.txt`（B7）
- **Review**: `PROVISIONALLY_VALID`
  - 根拠: `TMPDIR` が未設定の Linux では `/tmp/secure-api-requirements.txt` という固定パスになる。macOS の `TMPDIR` はユーザーごとの 0700 ディレクトリなので該当しない。CI（`sca.yml:50-52`）は `$RUNNER_TEMP` を使うので該当しない。主要ディストリビューションの既定値 `fs.protected_symlinks=1` / `fs.protected_regular=1` では、他ユーザーが事前に置いたシンボリックリンクや通常ファイルへの書き込みはエラーになり、監査は失敗側に倒れる。この保護が無効な共有ホストでは、事前に配置したファイルを書き換えて pip-audit に空の要件を読ませ、誤って「問題なし」と判定させられる
  - R01 PASS／R02 PASS／R03 **UNKNOWN**（カーネルの保護が無効という非既定の前提が要る。前提が揃えば inotify で自動化できる）／R04 PASS／R05 PASS／R06 N/A／R07 N/A／R08 N/A／R09 PASS／R10 PASS／R11 PASS／R12 PASS（B7）
- **Viability**: `CONDITIONAL_VIABLE`（共有 Linux ホスト、`TMPDIR` 未設定、protected_* 無効）
- **Score**: Impact 2（1 人の開発者の監査結果の改ざん）＋ Likelihood 1（理論上で 2、非既定構成なので −1）、Multiplier 0.8（ローカル）× 0.7 → `(2 + 1) × 0.56 = 1.7`
- **Fix**: `tmp="$(mktemp -d)"` と `trap 'rm -rf "$tmp"' EXIT` を使い、`"$tmp/requirements.txt"` に書き出す

### [LOW] Sigma ルールの除外フィルタが 10.0.0.0/8 全体を除外し、Web シェルのルールでは `selection_jsp_cmd` まで除外される

- **Location**: `detection/sigma/webshell_war_upload.yml:34-37`、`detection/sigma/api_privilege_change_non_admin.yml:28-31`
- **CWE**: CWE-693
- **Ingress**: Web サーバログの `c-ip`（B8。回避する側が送信元を選ぶ）
- **Review**: `VALID`
  - 根拠: どちらもプレースホルダーとして置き換えを指示している（`# 管理コンソールの送信元に置き換える` / `# 正規のデプロイ元に置き換える`）。ただし Web シェルのルールの条件 `(selection_deploy or selection_war_put or selection_jsp_cmd) and not filter_deploy_hosts`（`webshell_war_upload.yml:37`）は、デプロイ元の除外を JSP 経由のコマンド実行（`selection_jsp_cmd`）にも適用している。デプロイ元を置き換えた後でも、正規のデプロイ元ホストを踏み台にした Web シェル操作は検知されない。内部 LB の背後で `c-ip` が常に 10.x になる構成では、プレースホルダーのままだと両ルールとも一切発火しない
  - R01 PASS（フィルタの適用範囲はルール自身のロジック）／R02 PASS／R03 PASS／R04 PASS／R05 PASS／R06 N/A／R07 N/A／R08 N/A／R09 PASS／R10 PASS／R11 PASS／R12 PASS
- **Viability**: `CONDITIONAL_VIABLE`（攻撃者が除外範囲のホストにいるか、プレースホルダーが既定のまま残っている）
- **Score**: Impact 1（検知精度の低下で、資産は LOW_CRITICALITY）＋ Likelihood 2、Multiplier 0.8（内部の位置）× 0.7 → `(1 + 2) × 0.56 = 1.7`
- **Fix**: 条件を `selection_jsp_cmd or ((selection_deploy or selection_war_put) and not filter_deploy_hosts)` にする。プレースホルダーは `192.0.2.0/24`（TEST-NET）などの、そのままでは何にも一致しない値にする

### [LOW] URL パス由来の `target_user_id` を、改行をエスケープせずにログへ出力している

- **Location**: `examples/python-api/secure_api/authz.py:178`
- **CWE**: CWE-117
- **Ingress**: `fastapi_app.py:91-93` のパスパラメータ `user_id`
- **Review**: `VALID`
  - 根拠: uvicorn はパスを `unquote` する（`h11_impl.py:204` / `httptools_impl.py:261`）。Starlette の `str` コンバータは `[^/]+`（`convertors.py:21`）で、改行にも一致する。`%0A` を含む `user_id` は、`RoleChange.role` の正規表現（`fastapi_app.py:64`）を通った後に `log.info(... target=%s ...)` に生のまま渡る。ただし `requires_role("admin")` の判定（`authz.py:159-166`）が先に走るので、到達できるのは管理者だけ
  - R01 PASS／R02 PASS／R03 PASS（管理者トークンがあれば決定的）／R04 PASS／R05 PASS／R06 PASS／R07 N/A／R08 N/A／R09 PASS／R10 PASS／R11 PASS／R12 PASS
- **Viability**: `CONDITIONAL_VIABLE`。uvicorn が設定するのは `uvicorn.*` ロガーだけで、`secure_api.authz` の INFO は既定では出力されない。読者が INFO ログを有効にしたときに成立する
- **Score**: Impact 1（ログの完全性。高権限の上限は 2）＋ Likelihood 2（自動化は容易で 3、非既定構成なので −1）、Multiplier 0.5（管理者のみ）× 0.7 → `(1 + 2) × 0.35 = 1.05`
- **Fix**: `%r` で出力するか、`target_user_id` に許可文字の検証（例: `Path(pattern="^u[0-9]+$")`）を加える。構造化ログ（JSON）に切り替える方法もある

---

## Hardening notes（所見ではない。LOW 以下）

- 候補 1: デモ用トークン（`fastapi_app.py:39-42`）は、`dev:py` で 127.0.0.1 にだけバインドされるモック認証。読者向けに「本番では使わない」と明記したコメントがある。必要なら、環境変数から読み込む形にする余地がある
- 候補 2: 本物の JWT 検証に置き換えるときは、`hmac.compare_digest` や署名検証を使う
- 候補 10: `/openapi.json` は ZAP の API スキャン用に意図して公開している（`fastapi_app.py:10`）。本番では `openapi_url=None` にするか、認証の内側に置くよう文書に一言添える
- 候補 12: テンプレートは TLS を終端するエッジとして書かれており、そこでの `$remote_addr` は正しい。L7 LB の背後に置く場合は `set_real_ip_from` と `real_ip_header` の設定が要る旨をコメントに書き、`10.0.0.0/8` を狭いプレースホルダーにする
- 候補 13: `$http_authorization` をそのままキーにすると、ベアラートークンが共有メモリに平文で残る。長い値を次々に送られると LRU 退避で状態がリセットされる。`map` で長さを制限するか、ハッシュ化した値をキーにすることを検討する
- 候補 14: エッジでは `proxy_set_header X-Forwarded-For $remote_addr;` のほうが意図が明確（理由は Dismissed を参照）
- 候補 15: Mozilla Intermediate の `ssl_ciphers` を明示しておくと、OpenSSL の既定値の変化に左右されない
- 候補 16: 集約ジョブは `contains(needs.*.result, 'failure')` などの式か、`jq -e 'all(.[]; .result == "success")'` で「success 以外はすべて失敗」と判定すると、表記の揺れに強くなる
- 候補 17: harden-runner の `egress-policy: block` への移行（コメントに予定として記載済み）

---

## Dismissed

| # | 位置 | CWE | 状態 | 規則・理由 |
|---|---|---|---|---|
| 1 | `examples/python-api/secure_api/fastapi_app.py:39-42` | CWE-798 | FALSE_POSITIVE | R02: コメント（`:38`）で示されたデモ用のモック資格情報。インメモリのモックデータで、`dev:py` は 127.0.0.1 にだけバインドする（`mise.toml:115`）。本番コードからの import はない（R06 を確認済み）。秘密情報ではないので R08 は不適用 |
| 2 | `examples/python-api/secure_api/fastapi_app.py:48` | CWE-208 | FALSE_POSITIVE | R03 / R02: `dict.get` はハッシュ表の検索で、比較時間の差からトークンを復元する現実的な経路がない。対象はモック認証 |
| 6 | `examples/ts-api/src/authz.ts:49-56` | CWE-1321 | FALSE_POSITIVE | R09: `JSON.parse` で作った `__proto__` は自身のプロパティになるので、`Object.keys` に現れ、許可リストで `BadRequest` になる（`:53-54`。テスト `authz.test.ts:45` で確認）。そもそもオブジェクトスプレッドは CreateDataProperty を使い、`__proto__` のセッターを呼ばないため、プロトタイプは汚染されない（R04） |
| 8 | `examples/python-api/secure_api/authz.py:101-102` | CWE-117 / CWE-209 | FALSE_POSITIVE | R09: `%s` に渡しているのは `sorted(unknown)`（リスト）で、要素は `repr` で描画されるので改行は `\n` にエスケープされる。R05 / R02: エラーメッセージに入るのは攻撃者自身が送ったキー名だけで、機微情報はない。HTTP にこのメッセージを返す呼び出し元もない（`fastapi_app.py` は `apply_profile_update` を使わず、`BadRequest` は `"bad request"` に置き換えている） |
| 9 | `examples/python-api/secure_api/authz.py:133-141` | CWE-674 | FALSE_POSITIVE | R07: 公開されたパスでこの関数に深いネストを渡す呼び出し元がない（`fastapi_app.py` は Pydantic のスカラー型で受ける）。nginx の `client_max_body_size 1m`（`api.conf:16`）という上流の制限もある。仮に到達しても、そのリクエストだけで捕捉できる例外が起きるだけで、可用性は失われない |
| 10 | `examples/python-api/secure_api/fastapi_app.py:32` | CWE-200 | FALSE_POSITIVE | R02: OpenAPI 定義は ZAP の API スキャン用に意図して公開している（`:10`）。認可は各ハンドラで行っている。Hardening notes を参照 |
| 12 | `config/nginx/api.conf:66-68` | CWE-348 | FALSE_POSITIVE | R01: テンプレートは TLS を終端するエッジ（`:31-41`）として書かれており、偽装できない `$remote_addr` で判定するのは正しい。内部 LB の背後に置いて `real_ip` を設定しないのは読者側の構成誤り。Hardening notes を参照 |
| 13 | `config/nginx/api.conf:11` | CWE-770 | FALSE_POSITIVE | R09 / R05: ヘッダーなしの要求や値を変えた要求にも `api_ip`（`:80`、20r/s/IP）が必ず掛かる。無効なトークンはアプリが 401 を返す（`fastapi_app.py:46-50`）。トークン単位の制限が守る対象（有効なキーの大量利用）は、有効なトークンごとに制限されている。共有メモリの LRU 退避は Hardening notes を参照 |
| 14 | `config/nginx/api.conf:55` | CWE-348 | FALSE_POSITIVE | R09: リポジトリ内の上流 uvicorn 0.55.0（`uv.lock:264-265`）は、`X-Forwarded-For` を右から走査して最初の信頼できないホストを採用する（`proxy_headers.py:172-180`。信頼するのは既定の `127.0.0.1,::1`、`config.py:362`）。nginx が末尾に追加する `$remote_addr` が採用されるので、偽装はできない。アプリも XFF を使っていない |
| 15 | `config/nginx/api.conf:38-41` | CWE-327 | FALSE_POSITIVE | R04 / R02: `ssl_protocols TLSv1.2 TLSv1.3` の下では、nginx 既定の `HIGH:!aNULL:!MD5` に破られた暗号は含まれない。明示的な指定は強化策にあたる |
| 16 | `.github/workflows/ci.yml:111-118` | CWE-697 | FALSE_POSITIVE | R03 / R12: fail-open になるのは GitHub が `toJSON` の出力形式や result の値を変えた場合だけで、PR の作者が引き起こせる入力ではない。現在の result の値（success / failure / cancelled / skipped）はすべて判定できている。Hardening notes を参照 |
| 17 | `.github/workflows/ci.yml:23-25`、`sca.yml:33-35,74-76` | CWE-693 | FALSE_POSITIVE | R02: audit モードは移行段階として意図した設定（`:25` のコメント）。多層防御の一要素で、それ自体は脆弱性ではない |
| 18 | `.github/workflows/ci.yml:96-98` | CWE-522 | FALSE_POSITIVE | R04: SHA 固定の action（`:96`）に、ジョブ権限を `contents: read` / `pull-requests: read` に絞ったトークン（`:87-89`）を渡すのは標準の使い方。フォークの PR では読み取り専用になる。action はもともと `github.token` を参照できるので、露出が増えるわけでもない |
| 19 | `.github/workflows/sca.yml:87-91` | CWE-829 | FALSE_POSITIVE | R09 / R03: トリガーは `pull_request`（`:5-6`）で、`pull_request_target` ではない。権限は `contents: read`（`:20-21`）、シークレットとキャッシュは使わない（`cache: false`、`:85`）、ランナーは使い捨て。PR のコードを隔離して実行するのは GitHub の想定どおりの動作で、`ci.yml` のテスト実行も同じ。この成果物を読み込む特権ワークフローもない |
| 24 | `docs/05-dast-zap.md:34-35` | CWE-732 | FALSE_POSITIVE | R04 / R05: ZAP 公式の実行パターン（`/zap/wrk` へのレポート出力と、`127.0.0.1:8888` に届かせるための `--network host`）。イメージを信頼できるかという隣接クラスは候補 22 で扱っている |
