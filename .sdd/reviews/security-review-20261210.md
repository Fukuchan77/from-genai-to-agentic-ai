# セキュリティトリアージ: from-genai-to-agentic-ai @ 185f9e5（main、アプリ全体）

- 対象: `185f9e563ef45b585900c231a6793472582ead7f`（`main`）。重点は `apps/web`（Next.js 16.4.6 の Route Handler、`lib/server`）と `packages/ai-core`
- 脅威モデル: `.sdd/security/threat-model.md`（Intent: PRODUCTION。実態は学習者 1 人がローカルで使うツールで、Critic は露出を internal / local として扱う）
- 規則: `~/.claude/skills/security-audit/triage-rules.md`（Stage 3〜5）
- 方法: 静的解析のみ。エクスプロイトや PoC は実行していない。候補ごとに前後 15 行以上を読み、R01〜R12 を適用した
- 過去の判断: `.sdd/reviews/security-review-*.md` はまだない。`.sdd/security/reviewed-decisions.md` にこれらの場所の行はない。機能レビューにあった関連指摘は `(prior: …)` を付けて示す
- フレームワークの挙動は、インストール済みの `next@16.4.6` の `dist` で確かめた
  - `bin/next:203`: `-H, --hostname` の既定値は 0.0.0.0
  - `server/lib/start-server.js:251`: `server.listen(port, hostname)`
  - `server/lib/router-utils/block-cross-site-dev.js`: `isInternalEndpoint` が対象にするのは `/_next` と `/__nextjs` のパスだけ
  - `lib/constants.js:289`: `PROXY_FILENAME = 'proxy'`

## 集計

| 区分 | 件数 |
|------|------|
| CRITICAL | 0 |
| HIGH | 0 |
| MEDIUM | 3（#3、#4、#1） |
| LOW | 1（#2） |
| FALSE_POSITIVE | 9（#5〜#13） |
| NEEDS_RESEARCH | 0（#4 は PROVISIONALLY_VALID のままスコアを付けた） |
| NON_VIABLE / SAMPLE_OR_TEST | 0 |

3 つの MEDIUM は、根本原因を 1 つ共有している。`/api/*` には Host / Origin / Content-Type の検査がどこにもなく、`proxy.ts` もない。そのうえで、到達経路が 3 通り（LAN、DNS rebinding、クロスサイトの書き込み専用リクエスト）に分かれる。直すなら `apps/web/proxy.ts` 1 つと `-H 127.0.0.1` の 2 点で、まとめて塞げる。

---

## スコア付きの指摘

### [MEDIUM] #3 `next dev` が全インターフェースで待ち受け、認証のない API が LAN に出る

- **Location**: `apps/web/package.json:8`（`"dev": "next dev --turbopack"`）。`apps/web/package.json:9` の `"start": "next start"` も同じ
- **CWE**: CWE-306（重要な機能に認証がない）、CWE-1327（無制限のアドレスへのバインド）
- **Ingress**: 同じ LAN のホストからの任意の HTTP リクエスト。例:
  - `apps/web/app/api/mcp/chat/route.ts:76`（`guardRequest` が本文を読む）
  - `apps/web/app/api/rag/query/route.ts:30`
  - `apps/web/app/api/helpdesk/tickets/route.ts:32`
  - `apps/web/app/api/rag/knowledge/route.ts:39`
- **Review**: `VALID`

  | Rule | 結果 | 理由 |
  |------|------|------|
  | R01 | N/A | 設定の欠陥で、関数の誤用ではない |
  | R02 | PASS | ヘッダが足りないという衛生上の話ではない。認証のない読み取り経路（ワークスペースのファイル、GitHub のプライベートリポジトリ）が LAN から届く |
  | R03 | PASS | LAN 上の第三者が `:3000` に POST すれば成立する。競合も、異例の前提も要らない |
  | R04 | N/A | |
  | R05 | PASS | |
  | R06 | N/A | |
  | R07 | N/A | |
  | R08 | N/A | |
  | R09 | PASS | 緩和策がない。`-H` の指定、IP 制限、Host 検査はどれもない。`mise.toml:176-180` の `dev` タスクもそのまま `pnpm --filter web dev` を呼ぶ。Next の `blockCrossSiteDEV` は `/_next` と `/__nextjs` だけが対象 |
  | R10 | PASS | 待ち受け先を決めるのは、このスクリプト行 |
  | R11 | PASS | `bin/next:203` は「default: 0.0.0.0」。`start-server.js:251` は `server.listen(port, hostname)` で、hostname は undefined |
  | R12 | PASS | 攻撃者は LAN 上のホストで、要求本文を完全に制御できる |

- **影響の内容**: 応答を直接読める。
  - `/api/mcp/chat` で「`workspace/` の X を全文出力せよ」と指示できる。MCP ファイルサーバーの既定の allow-list に `readFile` と `findAndReadFiles` がある（`packages/ai-core/src/mcp/github.ts:129-134`）
  - `GITHUB_TOKEN` があれば、トークンが読めるプライベートリポジトリを `get_file_contents` などで読める（`github.ts:18-24`、`:86-98`。既定の `local` モードでも接続する。`apps/web/lib/server/platform.ts:599-602`）
  - `live` モードでは有料 API の枠を使われる
  - 書き込み系と破壊系のツールは拒否される（`mcp/connect.ts:250`、`app/api/mcp/chat/route.ts:64`）
- **Viability**: `VIABLE`。文書化された標準の起動方法 `mise run dev` で成立する。macOS のアプリケーションファイアウォールは既定で無効なので、障壁にならない
- **Score**: Impact 4（学習者のファイルとトークンで読めるリポジトリの機密性が大きく失われる。RCE ではない）、Likelihood 3（自明に自動化できる）。`(4 + 3) × 0.8（internal network）= 5.6` → **MEDIUM**
- **Confidence**: high
- **Prior**: (prior: context only)。`001-agentic-ai-platform-impl-w3-review-2026-10-07.md:49` と `specs/001-agentic-ai-platform/traceability.md:167` は、全インターフェースで待ち受けることを SSRF の文脈の前提として書いているだけ。`package.json:8` についての判断はない
- **Fix**:
  - `"dev": "next dev --turbopack -H 127.0.0.1"`、`"start": "next start -H 127.0.0.1"` にする
  - LAN で共有したい学習者向けには、明示的に指定して使う別タスクを用意する（例: `dev:lan`）
  - 下の #4 の `proxy.ts` と組み合わせる

### [MEDIUM] #4 Host ヘッダを検査しないため、DNS rebinding で悪意のあるサイトが API の応答を読める

- **Location**: `apps/web/app/api/mcp/chat/route.ts:73`（最も価値の高いシンク）。欠けている制御はアプリ全体に及ぶ。`apps/web/proxy.ts` も `middleware.ts` も存在しない
- **CWE**: CWE-350（逆引き DNS 解決への依存）、CWE-346（送信元検証の誤り）
- **Ingress**: rebinding 後に同一オリジンになったページからの `fetch`。本文は `apps/web/app/api/mcp/chat/route.ts:76` で読まれる。GET の `apps/web/app/api/rag/knowledge/route.ts:39` と `apps/web/app/api/helpdesk/tickets/route.ts:32` も同様
- **Review**: `PROVISIONALLY_VALID`

  | Rule | 結果 | 理由 |
  |------|------|------|
  | R01 | N/A | |
  | R02 | PASS | 応答を読めるので、機密性への影響がある |
  | R03 | UNKNOWN | rebinding が成立するかは、ブラウザ側で決まる。DNS のピン留め、Chromium の Local Network Access の許可プロンプト、リゾルバの rebinding 保護が効く。静的解析では決められない |
  | R04 | N/A | |
  | R05 | PASS | |
  | R06 | N/A | |
  | R07 | N/A | |
  | R08 | N/A | |
  | R09 | PASS | アプリのコードに `host` / `origin` / `sec-fetch-*` の検査が 1 つもない（`apps/web/lib` と `apps/web/app` を grep して確認）。Next の `blockCrossSiteDEV` は内部パス以外では `return false`（`block-cross-site-dev.js` の `isInternalEndpoint`）。CORS ヘッダも出していない |
  | R10 | PASS | 注記付き。欠陥は「ないこと」なので、該当する 1 つのブロックがない。代表として最大の資産へ至るハンドラを指した |
  | R11 | PASS | |
  | R12 | PASS | 攻撃者のページが本文を完全に制御できる |

- **Viability**: `VIABLE`。既定の `mise run dev` でも成立する。`-H 127.0.0.1` にしても rebinding はループバックに届くので、#3 を直しただけでは塞がらない
- **Score**: Impact 4（#3 と同じ資産）、Likelihood 3（公開ツールで自動化できるが、ブラウザ側の緩和がある）。`(4 + 3) × 0.8（local）× 0.7（悪意のあるページを開くという利用者の操作）= 3.92` → **MEDIUM**
- **Confidence**: medium（コード側の欠如は確実。ブラウザ側の成立性は動的な確認が必要）
- **Fix**: `apps/web/proxy.ts` を追加し、matcher を `/api/:path*` にする。
  - (a) `Host` が `localhost:<port>`、`127.0.0.1:<port>`、`[::1]:<port>` のいずれでもなければ 421 か 403 を返す
  - (b) GET / HEAD 以外は、`Sec-Fetch-Site` が `same-origin` か `none` でない場合、または `Origin` が `Host` と一致しない場合に 403 を返す。これで #1 と #2 も塞がる
  - 外部からの到達を許す構成が必要なら、許可する Host を環境変数で追加できるようにする

### [MEDIUM] #1 共有の JSON ガードが Content-Type も Origin も検査せず、クロスサイトから状態変更やコストのかかる POST を送れる

- **Location**: `apps/web/lib/server/guard.ts:144`（`guardRequest` の本体 `:139-169`。読むヘッダは `content-length` だけ）
- **CWE**: CWE-352
- **Ingress**: クロスサイトの `fetch(..., { method: "POST", mode: "no-cors", body: "<JSON>" })`。`Content-Type: text/plain` になり、プリフライトは起きない。本文は次の場所で受理される
  - `apps/web/app/api/rag/ingest/route.ts:43`
  - `apps/web/app/api/mcp/chat/route.ts:76`
  - `apps/web/app/api/helpdesk/route.ts:36`
  - その他 `guardRequest` を呼ぶ 15 ルート
- **Review**: `VALID`

  | Rule | 結果 | 理由 |
  |------|------|------|
  | R01 | PASS | 全 JSON ルートの関所そのものが欠けている |
  | R02 | PASS | 単なる衛生の話ではない。ナレッジベースの `reset`、ヘルプデスクのチケット作成、`live` の課金が起きる |
  | R03 | PASS | 書き込み専用で応答は読めないが、1 回の `fetch` で起きる |
  | R04 | N/A | |
  | R05 | PASS | |
  | R06 | N/A | |
  | R07 | N/A | |
  | R08 | N/A | |
  | R09 | PASS | `parseJson`（`:106-112`）は Content-Type を見ずに `JSON.parse` する。Origin の検査はどこにもない |
  | R10 | PASS | |
  | R11 | PASS | |
  | R12 | PASS | 本文は攻撃者のページが制御する |

- **影響の内容**: 応答を読めない書き込み専用の攻撃。
  - ナレッジベースを空にできる（`reset: true`、`packages/ai-core/src/rag/ingest/ingest.ts:152,170`。ファイルから作り直せる LOW_CRITICALITY の資産）
  - `live` で開いている間、共有の枠（既定で 20 回 / 60 秒、`packages/ai-core/src/config/defaults.ts:8-10`）を使い続けられる。学習者自身の枠も枯れる
  - ヘルプデスクのチケットを作れる
  - 読み取り専用のツールしかないので、応答が読めない状態から機密を持ち出す経路は見つからなかった
- **Viability**: `VIABLE`（既定の構成）。Chromium の Local Network Access が公開サイトからループバックへの要求に許可を求める場合は、成立に操作が 1 つ増える（未検証）
- **Score**: Impact 3（中程度。コストと、作り直せるデータの完全性）、Likelihood 3。`(3 + 3) × 0.8（local）× 0.7（利用者がページを開く）= 3.36` → **MEDIUM**
- **Confidence**: high
- **Fix**:
  - `guardRequest` の最初に `content-type` が `application/json` で始まることを要求し、違えば 415 を返す。プリフライトが必須になるので、CSRF は止まる
  - 加えて、#4 の `proxy.ts` で `Origin` / `Sec-Fetch-Site` を検査する（多層防御）
  - 拒否側のテスト（`text/plain` → 415、他サイトの `Origin` → 403）と、許可側の等価なテストを両方置く

### [LOW] #2 multipart のアップロードルートをクロスサイトから起動でき、サンドボックスでの LLM 分析が走る

- **Location**: `apps/web/app/api/analysis/route.ts:52`（`readUpload` は `guardRequest` を通らない独自の経路）
- **CWE**: CWE-352
- **Ingress**: クロスサイトの `fetch(..., { method: "POST", mode: "no-cors", body: formData })`。`multipart/form-data` は CORS の simple request。`apps/web/lib/server/upload.ts:94-101` は Content-Type が multipart であることだけを確かめる
- **Review**: `VALID`

  | Rule | 結果 | 理由 |
  |------|------|------|
  | R01 | PASS | |
  | R02 | PASS | サンドボックス実行と、E2B の課金という副作用がある |
  | R03 | PASS | `FormData` に `Blob` を入れて送れば、`sessionId` は攻撃者が新しい UUID を選べる |
  | R04 | N/A | |
  | R05 | PASS | サンドボックスからの脱出は主張していない |
  | R06 | N/A | |
  | R07 | N/A | |
  | R08 | N/A | |
  | R09 | PASS | Origin の検査がない |
  | R10 | PASS | |
  | R11 | PASS | |
  | R12 | PASS | ファイル、指示、`sessionId` はすべて攻撃者が制御する |

- **影響の内容**:
  - 攻撃者が選んだ CSV と指示で LLM がコードを生成し、サンドボックスで動く。Docker は `NetworkMode: none`、読み取り専用の rootfs、`CapDrop: ALL`（`packages/ai-core/src/sandbox/docker/provider.ts:60-80`）。E2B なら課金がかかる
  - 学習者のセッション ID は推測できないので、学習者のセッションには干渉できない（#12）
  - 応答は読めない
- **Viability**: `CONDITIONAL_VIABLE`。サンドボックスは、`E2B_API_KEY` があるか Docker と画像（`mise run sandbox:build`）が揃っている場合だけ有効で、それ以外は `disabled` で 503 になる（`packages/ai-core/src/sandbox/select.ts`、`selectSandboxProvider`）
- **Score**: Impact 2（計算資源と課金の軽微な損失）、Likelihood 3。`(2 + 3) × 0.8 × 0.7（利用者の操作）× 0.7（CONDITIONAL）= 1.96` → **LOW**
- **Confidence**: high
- **Fix**: #4 の `proxy.ts` で GET 以外の `Sec-Fetch-Site` / `Origin` を検査すれば塞がる。ルート単体で直すなら、`readUpload` の前に同じ検査を置く

---

## 強化メモ（R02: 指摘ではなく、多くても LOW）

- **H-1**（#10 由来）: レート制限は `live` だけで効く。これは Req 3.11 の文言どおりで、有料モデルは `catalog.ts` で `modes: ["live"]` に限られている。ただし `local` モードでも Tavily（`apps/web/lib/server/platform.ts:399-401`）、Cohere（`:406-408`）、E2B のキーは使われ、回数の上限はない。#1 / #3 / #4 と組み合わさると、第三者のキーの無料枠を消費される。外部の有料ポートを呼ぶ経路にも、モードによらない上限を検討する
- **H-2**（#6 / #7 由来）: `open(realPath, O_RDONLY | O_NOFOLLOW)` にして、開いた記述子の stat で確かめる。書き込みも同様にする。これで TOCTOU の窓を安く狭められる。既知の受け入れ済みの制約（下の Dismissed を参照）
- **H-3**（#3 由来）: `docs/` か `README` に「`mise run dev` は LAN に公開される（または、修正後は公開されない）」と明記する

---

## Dismissed

| # | 場所 | CWE | 状態 | 規則 / 理由 |
|---|------|-----|------|-------------|
| 5 | `apps/web/app/api/rag/ingest/route.ts:74` | CWE-862 | FALSE_POSITIVE | R12: `reset` は仕様にある学習者の機能（`packages/ai-core/src/rag/request-schema.ts:42`）。認証と認可は仕様で対象外（`specs/001-agentic-ai-platform/spec.md:44,430`）。第三者が `reset` を送れるのは #1 / #3 / #4 の経路を通る場合だけなので、影響はそちらに含めて評価した |
| 6 | `packages/ai-core/src/files/operations.ts:616` | CWE-367 | FALSE_POSITIVE | R03, R12: 差し替えには `workspace/` に書ける同じ権限のローカルプロセスが競合して介入する必要がある。`writeFile` はどのエージェントにも登録されない（`mcp/connect.ts:250` が read-only 以外を登録しない。`app/api/mcp/chat/route.ts:64` も拒否する）。新規作成の経路は `wx`（`:637`）。(prior: 003 W2 review F-10 LOW。「意図して持ち越した制約」として `specs/003-domain-agents/tasks-comp-w3.md:152` と plan C5 に記録済み) |
| 7 | `packages/ai-core/src/rag/ingest/loader.ts:86` | CWE-367 | FALSE_POSITIVE | R03, R12: ルートはサーバー側の `knowledge/` / 評価コーパスで、名前は 1 セグメントに限られる（`loader.ts:45-51,138`、`request-schema.ts:40`）。差し替えにはそのディレクトリに書けるローカルの利用者が要り、その利用者は元から内容を読める。(prior: 002 W2 review F-11 LOW。未対応のまま後続へ持ち越し) |
| 8 | `packages/ai-core/src/summarize/source.ts:165` | CWE-918 | FALSE_POSITIVE | R09: 3 段の緩和が効いている。(1) リテラル検査（`summarize/url-guard.ts:108-134`。ループバック、プライベート、リンクローカル、CGNAT、IPv4 埋め込みの IPv6、単一ラベル名、`localhost`/`local`/`internal`/`home.arpa`/`lan`）。(2) `redirect: "manual"` で行き先ごとに再検査（`source.ts:192-203`）。(3) 本番の fetcher は接続時に解決した IP を同じ規則で検査し、解決した IP にだけ接続する（`apps/web/lib/server/platform.ts:157-180,266-317`。`:395` で結線）。この規則を抜ける入力は特定できなかった |
| 9 | `packages/ai-core/src/rag/db/migrate.ts:21` | CWE-89 | FALSE_POSITIVE | R12, R04: `sql.raw` に渡るのはコミット済みのマイグレーションファイル（`rag/db/client.ts:40,71` の `MIGRATIONS_DIRECTORY`）と自前の定数だけで、要求データは入らない |
| 10 | `apps/web/lib/server/guard.ts:124` | CWE-770 | FALSE_POSITIVE | R02, R07: 「`live` だけ」は Req 3.11（`spec.md:300`）の文言どおり。有料モデルは `live` だけ（`models/catalog.ts` の `modes`）。上限がないのは呼び出し頻度で、信頼できない入力がサイズを支配しているわけではない。外部キーの消費は H-1 |
| 11 | `apps/web/components/research/ReportView.tsx:177` | CWE-79 | FALSE_POSITIVE | R09: `href` になるのは `classifyLink`（`:141-153`）が `https:`、arXiv のホストの allow-list、userinfo なし、`/abs`・`/pdf`・`/html` のパスと判定したアドレスだけ。それ以外はホスト名のテキストか元の文字列として描画され、`javascript:` などは届かない |
| 12 | `apps/web/app/api/analysis/route.ts:63`（`apps/web/app/api/analysis/sessions/[id]/route.ts:25` も） | CWE-639 | FALSE_POSITIVE | R03: 学習者のセッション ID はクライアントの `crypto.randomUUID()`（`apps/web/components/analysis/AnalysisPanel.tsx:111`）で 122 ビットの乱数。どのエンドポイントも ID を開示しない（`/api/analysis/status` は種類と上限だけを返す）。利用者は 1 人で、マルチテナントは対象外（`spec.md:44`） |
| 13 | `apps/web/app/api/requirements/sessions/[id]/document/route.ts:16` | CWE-639 | FALSE_POSITIVE | R03: ID はサーバーが発行する `crypto.randomUUID()`（`apps/web/app/api/requirements/sessions/route.ts:64`）で、セッション一覧を返すエンドポイントはない。利用者は 1 人で、マルチテナントは対象外（`spec.md:44,430`） |

---

## 対応記録（2026-12-10、`fix/web-host-origin-guard-security-review`）

指摘 4 件（#3 / #4 / #1 / #2）はすべて修正した。要件は spec 001 Req 3.12、証跡は traceability の 3.12 行。

| # | 対応 | 検証 |
|---|------|------|
| #3 | `apps/web` の `dev` / `start` を `-H 127.0.0.1` にし、LAN 公開は明示タスク `dev:lan`（`apps/web/package.json`、`mise.toml`）に分離。README に「ネットワーク公開について」を追加（H-3） | 起動引数のみ。公開範囲は #4 の Host 検査も併せて E2E で確認 |
| #4 | `apps/web/proxy.ts`（matcher `/api/:path*`）と `lib/server/request-origin.ts`。Host は loopback 名（任意のポート）か `ALLOWED_HOSTS` のみ、他は 421 | `request-origin.test.ts`、`proxy.test.ts`、E2E |
| #1 | `guardRequest` が本文を読む前に `application/json` を要求し、違えば 415（`unsupported-media-type`）。proxy の Origin / Sec-Fetch-Site 検査と二重 | `guard.test.ts`（拒否 5 種・許可 3 種、本文未読とレート制限未消費も確認）、E2E |
| #2 | proxy の非 GET 検査が multipart の `/api/analysis` も覆う（ルート個別の変更なし） | `request-origin.test.ts`、E2E（cross-site POST → 403） |

設計上の判断（レビューの提案との差）:

- `Sec-Fetch-Site` と `Origin` は「付いていて、かつ不一致なら拒否」とした。両方とも付かない要求（curl、Playwright の API クライアント、サーバー間）は通す。ブラウザは両方を偽装できないので、悪意のあるページ経由の攻撃は塞がる。必須にすると既存の E2E と curl が全滅するため。
- Host の許可は `localhost:<port>` の固定でなく、loopback 名であればポートを問わない（`next start -p` の任意ポートに追従するため）。rebinding の攻撃者の名前は loopback 名にならないので防御は変わらない。

- `proxy.ts` を置くと Next.js が要求本文を既定 10 MB でバッファして切り捨てるため、`/api/analysis` の 20 MiB 超アップロードの 413 が 400 に化けた（E2E が検出）。`next.config.ts` の `experimental.proxyClientMaxBodySize` を 25mb（`maxUploadBytes` 20 MiB + multipart の枠）にして、ルート側の 413 を保った。

強化メモの扱い:

- **H-3**（文書化）: 対応済み（README）。
- **H-1**（Tavily / Cohere / E2B 呼び出しのモード非依存の上限）: 未対応。`live` 限定の Req 3.11 の文言を変える仕様判断を伴うため、別 PR の候補とする。
- **H-2**（`O_NOFOLLOW` + 記述子 stat）: 未対応。#6 / #7 は受け入れ済みの制約（003 W2 F-10、002 W2 F-11）で、別 PR の候補とする。

### 追加レビュー（PR #113 の敵対的レビュー、`e3dd85e`）への対応

REQUEST_CHANGES、MEDIUM 2 / LOW 2。4 件とも再現を確認して同じ PR で直した。

| 指摘 | 対応 |
|------|------|
| MEDIUM: E2E の `next start` が `-H` なしで全インターフェースに bind | `playwright.config.ts` を `next start -H 127.0.0.1 -p ...`、`baseURL` と `webServer.url` を `127.0.0.1` に変更 |
| MEDIUM: proxy の `forbidden-origin` が閉じた語彙の外で UI では `unexpected` | `host-not-allowed`（421）と `cross-site-request`（403）を `GUARD_ERROR_CODES` / `HTTP_STATUS_BY_CODE` に追加し、固定メッセージ（`PROXY_REJECTION_MESSAGES`）を proxy が返す。`ErrorBanner` / `proxy.test.ts` で UI に残ることを検証 |
| LOW: Host の構文を検証しない（`[::1]evil.example`、`localhost:abc`） | Host と `ALLOWED_HOSTS` を同じ厳格な authority parser で検証。不正な Host は拒否し、不正な `ALLOWED_HOSTS` の項目は捨てる（許可を広げない） |
| LOW: loopback bind を外しても gate が落ちない | `launch-contract.test.ts` が `dev` / `start` / E2E の起動コマンドの `-H 127.0.0.1` と、`0.0.0.0` が `dev:lan` だけであることを固定。E2E の `-H` を外すと落ちることを確認済み |
