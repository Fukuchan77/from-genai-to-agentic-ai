# harness-evals-safety — Discovery & Research Log

`/sdd-plan` で行った調査、決定、リスクの記録。日付は 2026-12-14。証拠のパスはリポジトリ相対、AI SDK の型は
`node_modules/.pnpm/ai@7.1.5_zod@4.6.7/node_modules/ai/dist/index-rvUAbHsi.d.ts`（以下 `ai.d.ts`）と同梱の
`docs/`（以下 `ai/docs`）を指す。

## Discovery type

**Extension（light）+ 新規依存の full 調査**。M1〜M3 の `agents/`・`aci/`・`mcp/`・`files/`・`sandbox/`・`rag/` を拡張する。
新規依存（OpenTelemetry、`@ai-sdk/otel`）と新しいコンテナイメージ（ハーネス用）があるため、その部分は full discovery の手順で調べた。

## Investigations

### I-1 承認ゲートの土台: AI SDK v7 のツール承認

- **Question**: 承認ダイアログ、承認要求の署名、再開を、AI SDK の機能でどこまで賄えるか。
- **Findings**:
  - `tool()` の `needsApproval` は v7 で非推奨。`generateText` / `streamText` / `ToolLoopAgent` の `toolApproval` を使う。値は
    `'not-applicable' | 'approved' | 'denied' | 'user-approval'`（または `{type, reason}`）を返す関数か、ツール名ごとの表。
  - 承認が必要な呼び出しでループは止まり、結果に `{type:'tool-approval-request', approvalId, toolCall, reason?, isAutomatic?, signature?}` が入る。
    `approvalId` は SDK が発行する。再開は `responseMessages` の後に `{role:'tool', content:[{type:'tool-approval-response', approvalId, approved, reason?}]}` を足して再度呼ぶ。
  - `experimental_toolApprovalSecret` を渡すと、承認要求を HMAC-SHA256 で署名し（ツール名、`toolCallId`、入力）、再開時に検証する。
    改ざん・偽造は `InvalidToolApprovalSignatureError` でツール実行前に拒否される。再開時は入力スキーマの再検証と承認方針の再評価も行い、
    サーバー側の `denied` はクライアントの承認より優先する。
  - **SDK は 1 回限りの消費と監査ログを提供しない**。これは自前で作る。
  - UI の部品の状態は `approval-requested` / `approval-responded` / `output-denied`。
- **Evidence**: `ai.d.ts:3880`（`ToolApprovalStatus`）、`:3949`（`ToolApprovalConfiguration`）、`:6599-6610`（`ToolLoopAgentSettings` の
  `toolApproval` と `experimental_toolApprovalSecret`。行 6520 から始まる `ToolLoopAgentSettings` の中にあることを確認）、`:8910-8946`（エラー型）、
  `dist/index.js:2135,4389`（`maybeSignApproval`）、`ai/docs/03-agents/06-tool-approvals.mdx:17-37,178-205,297-341`、
  `ai/docs/03-ai-sdk-core/15-tools-and-tool-calling.mdx:168`（`needsApproval` の非推奨）。

### I-2 既存のリスク区分と承認ゲート前の制約

- **Question**: 書き込み・破壊的ツールの登録を、どこで止めているか。
- **Findings**: `buildToolSet` が `risk !== "read-only"` を `ConfigError` で拒否する（`packages/ai-core/src/aci/tool-set.ts:25-30`）。
  同じ規則が `mcp/connect.ts:250-254`（レジストリ）と `apps/web/app/api/mcp/chat/route.ts:64-68` にある。
  `files/operations.ts` には `writeFile`（write、`:606`）と `deleteFile`（destructive、`:657`。ワークスペース内の通常ファイル 1 件だけ）が既にあり、
  説明文に「承認ゲート（M4）の実装までエージェントには登録されない」と書かれている（`:602,653`）。
  `createGuardedAgent` の options は 9 個で、`toolApproval`・`prepareStep`・署名鍵はない（`agents/guarded-agent.ts:87-109`）。
  設定は `ToolLoopAgentSettings` へキャストして渡しており（`:329-349`）、追加は素直に差し込める。
- **Evidence**: 上記の行。

### I-3 MCP のツール注釈とリスク区分の写像

- **Question**: Req 4.14 の写像に、現行の `riskFromAnnotations` で足りるか。
- **Findings**: 現行は `readOnlyHint === true`（かつ `destructiveHint !== true`）だけが `read-only`、それ以外は注釈なしを含めて
  `destructive` で、`write` を返さない（`mcp/risk.ts`）。自作サーバーは `writeFile` に `{readOnlyHint:false, destructiveHint:false}` を付けるため
  （`files/server.ts:30-33`）、往復で `write` が失われる。`@ai-sdk/mcp` 2.0.115 は注釈を `tools[name].metadata.annotations` に載せ、
  型の注記は「サーバーが信頼できない限り信頼しない」。MCP の仕様では `destructiveHint` の既定は `true`。
- **Evidence**: `packages/ai-core/src/mcp/risk.ts`、`@ai-sdk/mcp/dist/index.d.ts:74-94`、`@ai-sdk/mcp/dist/index.js:505-526`。

### I-4 外部コンテンツの記録（taint の素地）

- **Question**: Req 4.8 の「外部コンテンツを取り込んだ run」を判定する仕組みは既にあるか。
- **Findings**: `ExternalContentLog`（`agents/observer.ts:23-49`）がある。コメントは「004 が taint の判定に使う」。
  種類は `arxiv-abstract` / `file-content` / `mcp-response` の閉じた語彙で、Web ページ、RAG の検索結果、一般のツール結果がない。
  本番コードで記録しているのは `research/subagents.ts:93` だけで、MCP の結果（`mcp/adapt.ts:99-101`）はモデルへそのまま渡る。
  ヘルプデスクは `<inquiry>` の区切りと「中身はデータです」の指示を既に使っている（`helpdesk/run.ts:60-66`）。
  `detectCredentialShapes`（`helpdesk/credentials.ts`）は閉じた語彙を返す正規表現の検出器で、Req 4.10 と 4.11 の型として流用できる。

### I-5 コンテキスト管理の部品

- **Question**: Compaction、段階的開示、メモリを、既存のどの部品で組めるか。
- **Findings**:
  - `ai@7.1.5` に Compaction 用の関数が入っている: `splitMessages`（ツールのやり取りを分断しない境界で `older` / `recent` に分ける）、
    `createSummaryMessage`、`extractSummary`、`validateModelMessages`（ツール呼び出しと結果、承認の要求と応答の組を検査）、
    `tokenUsage`、`mapToolResults`。`prepareStep` は `messages` を返せ、上書きは以降のステップへ引き継がれる。
  - トークン推定は `summarize/tokens.ts` の `estimateTokens`（`gpt-tokenizer`、係数 1.2）。`ModelEntry.contextWindow` はカタログにある
    （Ollama のチャットモデル 32,768、`mock` 131,072）。既存の `contextBudgetTokens` は 0.8 で、Req 1.1 の 70% とは別の定数にする。
  - 段階的開示の既存は文字数による切り詰めだけ（`aci/response-format.ts`、既定 1,000 文字。`mcp/adapt.ts` の 20,000 文字）。
  - 長期セマンティックメモリには `rag/` の `embedTexts` / `embedQuery` と PGlite / Postgres の二層 DB を流用できる。
    ただし知識ベースの表は単一の名前空間で `sourceType` が `markdown|pdf` に閉じているため、メモリ用の表を別に作る。
  - ペルソナは平の文字列で、ゴール・境界・優先順位の区分はない（`chat/personas/`）。
  - ルートは状態を持たず、クライアントが `UIMessage[]` 全体を毎回送る。
- **Evidence**: `ai.d.ts`（`declare function splitMessages`、`createSummaryMessage`、`validateModelMessages`、`tokenUsage`）、
  `ai/docs/03-ai-sdk-core/22-compaction.mdx`、`ai/docs/03-agents/04-loop-control.mdx:187-189`、`summarize/plan.ts:93`、`models/catalog.ts`。
  LLM のカセットは未収録（`packages/ai-core/fixtures/cassettes/llm` は空）なので、システムプロンプトの変更が既存の fixture を壊すことはない。

### I-6 サンドボックスのポートとハーネスの実行環境

- **Question**: Req 2 の作業リポジトリ、検証テスト、git を、既存のサンドボックスで実行できるか。
- **Findings**: できない。`SandboxSession` は `writeFile` / `runPython` / `isAlive` / `close` だけ（`ports/sandbox.ts:22`）。
  Docker 実装は `runPython` ごとにコンテナを作って消し、ルートファイルシステムは読み取り専用、ネットワークは `none`、`/tmp` は `noexec`
  （`sandbox/docker/provider.ts:56-85,182-227`）。イメージは `python:3.13-slim` で git も node もない（`docker/sandbox/Dockerfile`）。
  Engine には `exec` も `getArchive` もない（`sandbox/docker/engine.ts:51`）。E2B の型の切り出しは `files.write` / `runCode` / `isRunning` / `kill` だけ。
  利用不可の判定と案内は `selectSandboxProvider`（`sandbox/select.ts:30`）の `{kind:"disabled", reason, guidance}` が型になる。
  `mock` は何も実行せず、書き込みと実行要求を記録して fixture で答える（`sandbox/mock.ts`）。
- **Consequence**: 長寿命のコンテナでコマンドを実行する新しいポート、git と node を入れた新イメージ、Engine の `exec` と `getArchive`、
  コマンドを記録する疑似実装が要る（ADR-6）。`no-dynamic-eval` が `child_process` を全面禁止しているため、git と node はコンテナ内でだけ動かす。
  Docker の socket を扱うコードは `sandbox/docker/` に置く（規則 `sandbox-import-scope`）。

### I-7 評価の既存部品

- **Question**: Req 3 の評価の型、Judge、レポートのうち、既にあるもの。
- **Findings**: Task / Trial / Transcript / Outcome の型はない。`packages/eval-suite` は `tests/` だけで `src/` がない。
  RAG の Judge（`rag/eval/judge.ts`）は `LanguageModel` を注入し、評価軸ごとに 1 回 `generateValidated` を呼び、
  `{verdict: pass|fail|unknown, score 1-5, rationale}` を返す（`unknown` は既にある）。コメントは「Judge の共有・較正・レポートは M4」。
  Stryker は `packages/ai-core/vitest.config.ts` だけを使い、`mutate` の 26 ファイルに対して ai-core のテストだけを走らせる（`stryker.config.mjs`）。
  ゲートのレポーターは実行 0 件で失敗し、スキップは実行に数えない。テスト中のネットワーク遮断は、握りつぶした接続試行でもテストを落とす。

### I-8 トレースの経路

- **Question**: AI SDK v7 の計測と、OTLP で Langfuse へ送る経路。
- **Findings**:
  - `experimental_telemetry` は `telemetry` に改名された。OpenTelemetry の連携は `ai` 本体から `@ai-sdk/otel` に分かれ、
    `registerTelemetry(new OpenTelemetry({ tracer }))` で一度だけ登録する。登録後は既定で有効で、呼び出しごとに `isEnabled`、
    `recordInputs`、`recordOutputs`、`functionId` を指定できる。スパンは `invoke_agent` → `step {n}` → `chat {model}` / `execute_tool {tool}`、
    属性は `gen_ai.provider.name`、`gen_ai.request.model`、`gen_ai.usage.input_tokens` / `output_tokens`、`gen_ai.tool.call.arguments` など。
    連携内の例外は生成を止めない。`headers` の記録は既定で無効。
  - OpenTelemetry JS の構成: `NodeTracerProvider({ resource, spanProcessors: [new BatchSpanProcessor(exporter)] })`、
    `OTLPTraceExporter({ url, headers })`（URL は `/v1/traces` まで書く）。テストは `InMemorySpanExporter` + `SimpleSpanProcessor`。
    エクスポートの失敗は OTel の診断ログへ回り、アプリのコードへは投げられない（実装の知識。実装時のスパイクで確認する）。
  - Langfuse は `<host>/api/public/otel/v1/traces` で OTLP（HTTP/JSON か protobuf）を受ける。自前運用は v3.22.0 以降。
    `x-langfuse-ingestion-version: 4` を付けないと取り込みが最大 10 分遅れる。認証は Basic（`base64(公開鍵:秘密鍵)`）とする文書と、
    `Bearer` + `langfuse-project-id` とする文書が食い違う。Compose の `trace` プロファイルは既に Langfuse（`:3000`）を起動する。
  - `.env.example` と env スキーマに `LANGFUSE_BASE_URL` / `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` があり、コードは未使用。
    `apps/web/instrumentation.ts` は設定の検証だけ。
- **Evidence**: `ai/docs/03-ai-sdk-core/60-telemetry.mdx`、`ai/docs/08-migration-guides/23-migration-guide-7-0.mdx:872-902`、
  https://langfuse.com/integrations/native/opentelemetry 、Context7 `/open-telemetry/opentelemetry-js`、`compose.yaml`（profile `trace`）。

### I-9 総合演習の材料

- **Question**: Req 6.4、6.5 の参照先と実測値。
- **Findings**: ワークフロー 5 種（`workflows/` の prompt-chaining、routing、parallelization、orchestrator-workers、evaluator-optimizer）と
  パターン 6 種（`patterns/`）、M3 のドメインエージェント（`analysis/`、`research/`、`helpdesk/`、`requirements/`、`marketing/`）がある。
  マルチエージェントと単一エージェントのトークン比較は `docs/modules/3-4-hierarchical-research.md:101-120`: 階層型（Supervisor + 3）平均 2,433、
  単一エージェント平均 1,555（約 1.6 倍）。小さいローカルモデル、3 問、各 1 回の観測値で、解説自身が「この数値からは言えません」と但し書きしている。
  `docs:check` は 4-1、4-3、4-4 の必須トピック見出しを既に要求し、4-2 と 4-5 は未定義（`scripts/check-docs.mjs:41`）。`docs/phases/phase-4.md` はない。

## Existing patterns to reuse

| Pattern | Location | Why reuse |
|---------|----------|-----------|
| `createGuardedAgent` + `LoopLimits` + `FatalLatch` | `agents/guarded-agent.ts`、`aci/fatal.ts` | 停止条件と停止理由の語彙を変えずに、承認・Compaction・計測を options で差し込む |
| `buildToolSet` / `GuardedToolSet` ブランド | `aci/tool-set.ts` | リスク区分の検査の唯一の関門。承認ゲートとの結合もここで強制する |
| `RunObserver` / `ExternalContentLog` | `agents/observer.ts` | 評価レポートと taint の記録の拡張点 |
| `selectSandboxProvider` の disabled + guidance | `sandbox/select.ts` | Req 2.13 の「起動せず案内する」 |
| 分析エージェントの骨格（ポート越しのサンドボックス、ラッチ、試行の記録） | `analysis/agent.ts`、`analysis/run-python-tool.ts` | ハーネスの Worker も同じ形で組む |
| `generateValidated` | `structured/generate-validated.ts` | Compaction の要約、Judge、評価データの合成生成 |
| `detectCredentialShapes` | `helpdesk/credentials.ts` | インジェクション検知と出力サニタイズの検出器の型 |
| `getSessionRegistry`（プロセス内、アイドル失効） | `apps/web/lib/server/sessions.ts` | 承認待ちの run を保持し、再起動で失う（Req 4.5） |
| `guardRequest` + `z.strictObject` | `apps/web/lib/server/guard.ts`、`chat/request-schema.ts` | 承認・再開の厳格な検証（Req 4.13） |
| drizzle + 手書き SQL マイグレーション | `packages/ai-core/drizzle/`、`rag/db/` | メモリ、ノート、疑似メールボックスの表 |
| `describeLocal` / `describeContainer` と接尾辞の実行経路 | `testing/`、`tooling/vitest/` | Capability 評価と Docker 実機のテストを gate から外す |
| `docs:check` の `REQUIRED_TOPICS` と見出し検査 | `scripts/check-docs.mjs` | 4-2・4-5 のトピックと 4-5 のシナリオ構造を機械検査する |

## External dependencies

| Dependency | Version | Purpose | Verified |
|------------|---------|---------|----------|
| `@ai-sdk/otel` | 1.0.196 | AI SDK の計測を OpenTelemetry のスパンにする（`registerTelemetry`） | npm: 依存は `ai` 7.1.5（完全一致、本リポジトリと同じ）、`@opentelemetry/api` 1.9.1、Node ≥22。公開 2026-12-12 で 24 時間規則を満たす |
| `@opentelemetry/api` | 1.9.1 | トレーサーとコンテキストの API | `@ai-sdk/otel` の依存と揃える。`sdk-trace-node` 2.x の peer は `<1.10.0` |
| `@opentelemetry/sdk-trace-node` | 2.12.1 | `NodeTracerProvider`、`BatchSpanProcessor`、`InMemorySpanExporter`（`sdk-trace-base` 経由） | npm: peer `@opentelemetry/api >=1.0.0 <1.10.0` |
| `@opentelemetry/resources` | 2.12.1 | `resourceFromAttributes`（`service.name`） | 3.x 系は api ≥1.10 を要するため 2.x 系にそろえる。2.12.1 は 2026-11-09 公開 |
| `@opentelemetry/exporter-trace-otlp-http` | 0.223.2 | OTLP/HTTP エクスポーター | npm: 依存 `@opentelemetry/sdk-trace` 2.12.1、peer api `^1.3.0`。0.300 以降は SDK 3.x 系。`sdk-trace-node`・`resources` を同じ 2.12.1 にそろえ（`sdk-trace-node@2.12.1` は `sdk-trace-base`・`core` 2.12.1 に依存）、導入時に `pnpm why @opentelemetry/core @opentelemetry/sdk-trace-base` で 1 版だけであることを記録する |
| ハーネス用コンテナイメージ | `node:26-slim`（digest 固定は実装時） + `git` | Initializer / Worker の作業リポジトリ、`node --test` による検証テスト | 実装時に digest を取得して固定する。ネットワーク `none` のため依存の追加インストールはしない |

`isomorphic-git`、`@vercel/otel`、`@langfuse/otel` は採らない（ADR-6、ADR-8）。

## Architecture decisions

### ADR-1: 承認ゲートは AI SDK の `toolApproval` と署名を土台にし、消費・失効・監査を自前で足す

- **Context**: Req 4.2〜4.5、4.12、4.13、憲章 原則 6。SDK は承認の停止・再開と HMAC 署名を持つが、1 回限りの消費と監査を持たない。
  ルートは状態を持たずクライアントが履歴を送る作りだが、Req 4.13 は承認・再開のリクエストに会話履歴を含めることを禁じる。
- **Decision**: ai-core の `safety/` に `createApprovalGate` を置き、`toolApproval` の方針関数、プロセスごとに乱数で作る署名鍵
  （`experimental_toolApprovalSecret`）、承認台帳（発行・照合・1 回の消費・失効）、監査ログのポートを束ねる。
  承認を要する run はサーバーが保持する（`PendingRun`: 承認要求までのモデルメッセージ、発行した承認、taint、消費済みの予算）。
  再開のリクエストは `{approvalId, approved}` だけの厳格スキーマで受け、サーバーが保持したメッセージに応答を足して再開する。
  台帳の不一致（不明な ID、消費済み、入力の要約値の不一致）は、その応答を 409 で拒否して run を再開せず、監査に記録する。失効は 410。
  SDK の署名検証の失敗は run を停止理由 `error` で終える。クライアントは引数も署名も送らないので、署名と要約値の照合はサーバー内部の不具合に対する多重防御になる。
  再開は保持したメッセージで `agent.stream({ messages })` を呼び、`toUIMessageStream()` で UI へ流す。最後の判断が届いた時点で run をレジストリから同期的に取り出し、並行・再送の POST で 2 本のループが走らないようにする。
- **Alternatives**: (a) クライアントが履歴と承認応答を送る標準の `useChat` 方式 — Req 4.13 に反する。(b) 署名を自前で実装 — SDK の検証と二重になり、
  再開時の入力の再検証も自前になる。(c) 承認待ちを DB に保存 — Req 4.5 と 005 Req 1.3 が禁じる。
- **Consequences**: 承認を使う run はサーバーのメモリに状態を持つ（アイドル失効、再起動で消える）。署名鍵はプロセスごとの乱数なので、
  再起動で全承認要求が無効になり、Req 4.5 を鍵の側でも満たす。承認を使う画面は `useChat` の自動再送ではなく専用の再開エンドポイントを叩く。

### ADR-2: 承認要否はツールのリスク区分と run の taint だけで決める

- **Context**: Req 4.2、4.6、4.8、憲章 原則 6（コミット済みのサーバー側コードで決め、実行時のヒューリスティックで決めない）。
- **Decision**: 方針は純関数 `decideApproval({risk, tainted, interactive})`。`destructive` は常に承認（非対話の run では `denied`）、`write` は taint 中だけ承認、
  `read-only` は不要。taint は run 単位のラッチで、外部コンテンツを取り込むと宣言したツール（定義の `externalContent` 欄）の結果を受け取った時点で立ち、
  run の終了まで下りない（Compaction でメッセージが消えても下りない）。読み取り専用モードでは `buildToolSet` が write / destructive を公開しない。
  `buildToolSet` は write / destructive のツールを、承認ゲートを持つ runtime でしか受け付けず、`createGuardedAgent` は同じゲートが渡されていることを検査する。
- **Alternatives**: 全 write を常に承認 — Req 4.8 の学習目標（taint で承認要否が変わる）を示せない。taint をメッセージから毎回再計算 — Compaction 後に下りてしまう。
- **Consequences**: 外部コンテンツを取り込むツールは `externalContent` の宣言を要する。宣言漏れは、全ツールと判断を列挙するテスト（`safety/external-content-declarations.test.ts`）で検出する。
- **「外部から取得した」の範囲（2026-12-14、学習者の判断）**: ハーネスのコンテナの中でハーネス自身のエージェントが作ったファイルとコマンドの出力、学習者が渡した要件記述は外部コンテンツに含めない。ハーネスのツールは `externalContent` を宣言しない。データ分析で学習者がアップロードしたファイルも同様に含めない。根拠: これらは run の外の第三者が書いた内容ではなく、コンテナの隔離とホストへの書き込みの制限（エクスポート先の 1 ファイル）で被害範囲が閉じている。

### ADR-3: 外部コンテンツは選んだツールの出力で包み、検査し、taint を立てる

- **Context**: Req 4.7、4.8、4.10。
- **Decision**: `buildToolSet` が `externalContent` を宣言したツールの出力を `<external-content kind source>` の区切りで包み（区切り文字の偽装をエスケープ）、
  インジェクションのパターン検査（閉じた語彙: `instruction-override`、`role-impersonation`、`tool-call-induction`、`delimiter-escape`）を行い、
  検出を `ExternalContentLog` に記録し、run の taint を立てる。区切りを指示として扱わない旨は、システムプロンプトのテンプレート（ADR-4）が固定文で必ず入れる。
  ツール結果は SDK がシステム指示とは別の `tool` メッセージとして渡すため、4.7 の「別のメッセージ」を満たす。
  `EXTERNAL_CONTENT_KINDS` に `web-page`、`rag-result`、`tool-result` を足す。
- **Consequences**: 検知は補助的な防御で、誤検知と見逃しがある。承認ゲートの代わりにならないことを 4-4 の解説に書く。

### ADR-4: システムプロンプトは 3 区分のテンプレートで書き、ガード付きエージェントの型で強制する

- **Context**: Req 1.8、4.7。
- **Decision**: `context/system-prompt.ts` の `defineSystemPrompt({goal, boundaries, priorities, sections?})` が `RenderedSystemPrompt`（ブランド型）を返す。
  `createGuardedAgent` の `instructions` をこの型に変え、すべてのリファレンス実装のエージェントを移行する。外部コンテンツの扱いの固定文はレンダラーが必ず入れる。
- **Consequences**: M1〜M3 のエージェント 8 か所の指示文を書き換える。LLM のカセットは未収録なので fixture への影響はない（I-5）。
  シナリオ fixture の述語は利用者のテキストで照合しているため影響しない（実装時にテストで確認）。

### ADR-5: Compaction は SDK の分割関数と `prepareStep` で行い、失敗時は元の履歴を使う

- **Context**: Req 1.1〜1.3、1.6、1.9。
- **Decision**: `context/compaction.ts` の `compactMessages` が `splitMessages` でツールのやり取りを分断しない境界を取り、古い側を
  `generateValidated` で構造化要約（未解決事項、決定事項、重要な値、要約）にし、`createSummaryMessage` で置き換える。
  結果を `validateModelMessages` で検査し、組が壊れていれば失敗扱いにする。閾値は `contextWindow × 0.7`（設定可能）、推定は `estimateTokens`。
  失敗（要約の生成失敗、検査の失敗）は元のメッセージを返して失敗を記録する。記録は `{beforeTokens, afterTokens, reductionRatio}`。
  エージェントへは `createGuardedAgent` の新しい `prepareStep` 経由で接続し、会話の CLI（ハンズオン）は同じ関数を直接使う。
- **Alternatives**: 自前の分割 — SDK に同じ機能があり、組の分断を検査する関数もある。

### ADR-6: ハーネスは長寿命のコンテナと新しいポートで動かし、成果物は git bundle 1 ファイルで書き出す

- **Context**: Req 2、憲章 原則 6、規則 `no-dynamic-eval`、`sandbox-import-scope`。既存のサンドボックスは Python 専用で状態を持たない（I-6）。
- **Decision**: 新しいポート `ports/workspace-sandbox.ts`（`exec(argv)`、`writeFile`、`readFile`、`exportArchive(path)`、`close`）を作り、
  Docker 実装は `sandbox/docker/` に、疑似実装は `sandbox/fake-workspace.ts` に置く。コンテナは run の間だけ生き、ネットワーク `none`、
  非 root、作業領域は名前なしボリュームの `/work`。イメージは node + git（`docker/harness/Dockerfile`、`mise run harness:build`）。
  検証テストは依存不要の `node --test` で書かせる。ハーネスの終了時に、コンテナ内で `git bundle create` した 1 ファイルを `getArchive` で取り出し、
  エクスポート先ディレクトリへ書く（ホストへの書き込みはこの 1 か所だけ）。E2B はこの段では対応せず、Docker がなければ起動しない。
- **Alternatives**: `isomorphic-git` をホストで動かす — LLM が書いたファイルをホストへ持ち出すことになり、ホストに作業ツリーができる。
  E2B 対応 — 型の切り出しの拡張と実機検証が要り、学習目標（2 層構成と検証に基づく進捗管理）に寄与しない。
- **Consequences**: ハンズオンは Docker が要る（E2B だけの学習者は 4-2 を実行できない）。解説に明記する。

### ADR-7: ハーネスの制御はコード、各セッションはガード付きエージェント。`passes` はホストが正本を持つ

- **Context**: Req 2.2〜2.8、憲章 原則 1。
- **Decision**: セッションの繰り返し、退行検証、機能の選択の検査、コミット、進捗ログの追記は `harness/` のコード（ワークフロー）で行う。
  Initializer と Worker はそれぞれ `createGuardedAgent` の 1 run。機能リストの正本はホストのメモリにあり、コンテナ内の `feature_list.json` はその写しで、
  セッション後に正本と比べて違えば戻し、改ざんとして進捗ログに残す。`markFeaturePassing({featureId})` はハーネス側で検証を実行し、
  成功時だけ正本を更新し、コミットと進捗ログの追記を行い、以後のステップのツールを空にして（`prepareStep` の `activeTools: []`）セッションを終わらせる。
- **Consequences**: 停止理由の語彙は変えない（セッションは `completed` で終わる）。

### ADR-8: トレースは `@ai-sdk/otel` + OpenTelemetry SDK 2.x + OTLP/HTTP。無効時はプロバイダを作らない

- **Context**: Req 5、憲章 原則 7。
- **Decision**: `observability/` に `startTracing(config)` を置き、有効時だけ `NodeTracerProvider`、`BatchSpanProcessor`、`OTLPTraceExporter` を作って
  `@ai-sdk/otel` を登録する。秘密情報を消すスパンプロセッサ（API キーの値と `detectCredentialShapes` の形を属性から除去）を先に通す。
  本文の記録は `TRACE_RECORD_CONTENT`（既定 `true`）で `recordInputs` / `recordOutputs` を切り替える。複数回の LLM 呼び出しからなる実行
  （ワークフロー、ヘルプデスク、ハーネスのセッション）は `withSpan` で親スパンを作り、1 つのトレースにまとめる。
  エクスポートの失敗は OTel の診断ログを警告 1 行（コードだけ）に変換する。無効時はプロバイダもエクスポーターも作らず、`@opentelemetry/api` は no-op のまま。
  認証ヘッダーは Basic を既定とし、`TRACE_EXPORTER_HEADERS` で上書きできるようにする（I-8 の文書の食い違いへの備え）。
- **Alternatives**: `@vercel/otel` — Next.js 以外（ハーネスと評価の CLI）でも同じ構成を使うため採らない。`@langfuse/otel` — 素の OTLP で足りる。
  OpenTelemetry SDK 3.x 系 — `@ai-sdk/otel` が api 1.9.1 に固定しているため、api ≥1.10 を要する 3.x 系とは揃わない。

### ADR-9: 評価の型・グレーダー・実行器は ai-core の `evals/`、課題と実行は eval-suite

- **Context**: Req 3、structure.md（LLM ロジックは ai-core、評価は eval-suite）。
- **Decision**: `evals/` に Task / Trial / Transcript / Outcome の型、Code-based と Judge のグレーダー、`Judge` インターフェース（モデル実装とフェイク実装）、
  N 回試行の実行器、レポート（JSON と Markdown）、SME 用レビューシート、飽和判定、卒業判定、合成生成を置く。
  課題の定義、課題の区分の表（`tasks/manifest.json`）、ベースライン（`baselines/capability-history.json`、バージョン管理）、CLI は eval-suite に置く。
  Regression は gate の `*.test.ts`（`mock`）、Capability は `*.local.test.ts` と `mise run eval:capability`（`local` / `live`）。
  RAG の Judge（`rag/eval/judge.ts`）は書き換えない。
- **Consequences**: 卒業させる課題は、`mock` で決定論的に走る fixture（シナリオ）を持つことを条件にする（gate で走らせるため）。

### ADR-10: 回帰評価の非空虚性は、評価用の Stryker 構成で機械的に確かめる

- **Context**: Req 3.8、001 Req 1.16、憲章 原則 3。既存の Stryker は ai-core のテストしか走らせない（I-7）。
- **Decision**: `stryker.evals.config.mjs` を足し、eval-suite の回帰評価を、M4 の制御ロジック（承認方針、台帳、taint、`passes` の更新、機能リストの保護、グレーダー、飽和判定）
  への変異に対して走らせる（`mise run test:mutation:evals`、`mutation.yml` に追加）。しきい値は既存と同じ 70。
  既存の `stryker.config.mjs` の `mutate` にも同じファイルを足し、単体テストの側でも守る。
  Stryker が eval-suite の構成で動かない場合（パッチ済み runner との相性）は、回帰評価ごとに「壊した変更と失敗の確認」の記録を
  `packages/eval-suite/tests/regression/README.md` に残す方式に切り替え、その旨を plan の改訂として記録する。
- **Revision（2026-12-28、学習者の決定）**: 記録方式に切り替えた。評価用 Stryker は alias 付きの構成で動いたが、スコアは 42.2（2,028 変異中 855 を検出）で 70 に届かなかった。同じ 10 ファイルの単体テスト側は 83.6。
  回帰評価は run 全体の契約を確かめるもので、細かい分岐は単体テストが守る。手で壊した 21 種類の変更は、すべて対応する回帰評価が検出した。

### ADR-11: 承認の監査ログはアプリのログと分け、ローカルの JSON Lines に置く

- **Context**: Req 4.9 は引数を記録する。憲章 原則 7 はログにツール引数の値を出さない。
- **Decision**: 監査ログはアプリのログ（`console`）ではなく、`AuditLog` ポートの実装として gitignore 済みの `var/audit/approvals.jsonl` にだけ書く
  （ファイルの権限 0600）。引数は `detectCredentialShapes` が認証情報の形を検出した値を伏せて記録する。テストではメモリ上の実装を使う。
- **Consequences**: 原則 7 と Req 4.9・5.4 の衝突は、解釈ではなく憲章の MINOR 改正 1.4.0 で例外として明記する（学習者の判断、2026-12-14）。例外は (a) 承認の監査記録（ローカル、0600、認証情報の形を伏せる）、(b) ローカル学習用のトレースの本文記録（切り替え可能、認証情報は常に除く）の 2 件。改正は M4 の最初の波で、plan・`tech.md`・4-4 の解説と同時に行う。

### ADR-12: 評価のしきい値・頻度・予算（憲章 TODO(EVALS_THRESHOLD) の確定）

- **Decision**: Regression は 1 試行で全課題の合格を要し、gate ごとに実行する。Capability は既定 3 試行、課題の合格は成功率 2/3 以上、
  実行はモジュール完成時と手動（`mise run eval:capability`）で CI に含めない。1 回の Capability 実行の予算は累積 200,000 トークン（設定可能）で、
  超えた時点で残りの課題を「予算切れ」として報告し合格に数えない。飽和は連続 3 回、卒業は連続 3 回の合格を条件にする。
  値を憲章へ MINOR 改正として反映する。

## Risks & open questions

実装の最初の波でスパイク（使い捨ての検証）を行い、結果をこの節に追記する。

- ⚠️ **S-1 承認の署名と再開**: `experimental_toolApprovalSecret` は `experimental_` で、`ToolLoopAgent` + `createAgentUIStream` の再開経路で署名が検証されることを
  実測していない。— mitigation: 最初の波で、署名の改ざん・入力の改ざん・二重消費の 3 件を実モデルなし（`mock`）で確かめるテストを先に書く。
  SDK 側で検証されない場合も、台帳の照合（ADR-1）だけで Req 4.12 を満たす設計にしてある。`ai` は完全一致で固定済み。
- ⚠️ **S-2 GitHub の issue 作成ツール名**: ホスト版 GitHub MCP の書き込みツール名（`issue_write` か `create_issue` か）と、
  `X-MCP-Readonly` を外した接続で公開されることを確認していない。— mitigation: 書き込み用の接続設定を別に作り、ツール名は実装時に
  `GITHUB_TOKEN` がある環境で `tools/list` を実測して `github.ts` の定数にする。`mock` のテストは疑似 MCP クライアントで行う。
- ⚠️ **S-3 Langfuse の OTLP 認証**: Basic と Bearer の記述が食い違う（I-8）。— mitigation: Compose の Langfuse（v4）に対して実測し、既定のヘッダーを決める。
  `TRACE_EXPORTER_HEADERS` で上書きできるようにしておく。
- ⚠️ **S-4 Next.js での OpenTelemetry SDK**: Turbopack のバンドルで `@opentelemetry/*` が動くか未確認。— mitigation: `serverExternalPackages` に加える前提で、
  `instrumentation.ts` からの起動を実サーバーの E2E（既存の `real-server.spec.ts` の型）で確かめる。
- ⚠️ **S-5 評価用の Stryker 構成**: パッチ済みの `@stryker-mutator/vitest-runner` が eval-suite の vitest 構成で動くか未確認。— mitigation: ADR-10 の代替（記録方式）へ切り替え、plan を改訂する。
- ⚠️ **S-6 ハーネスのイメージ**: 読み取り専用のルートファイルシステムで `git`（`HOME` と設定の置き場）と `node --test` が動くか未確認。— mitigation: `HOME=/work/home`、
  `GIT_CONFIG_NOSYSTEM=1`、作者を環境変数で渡す。`*.container.test.ts` で実機確認する。
- ⚠️ **同じステップでの複数の承認要求**: 1 ステップで破壊的ツールが複数呼ばれると、承認要求が複数出る。— mitigation: すべての判断がそろうまで再開しない（再開エンドポイントは残りの件数を返す）。
- ⚠️ **ストリーミングとサニタイズ**: テキストの差分の途中でパターンが分かれる。— mitigation: 安全設計の画面ではテキスト部品を `text-end` まで溜めて、サニタイズ後に 1 回で送る。
- ❓ **005 の設計が未作成**: 承認ダイアログの部品（005 Req 3.1）はハブ側の部品が未確認のため、同じ props の形で作り、コピー元の記録は置換時に行う。— to resolve in: 005 の設計時。

### スパイクの実測結果（タスク 1.3、2026-12-16）

使い捨てのコードはリポジトリの外（`/private/tmp/claude-501/` の下）に置き、コミットしていない。作業ツリーへ一時的に置いたファイルは実測後に元へ戻した。

- ✅ **S-1 承認の署名と再開 — SDK が検証する（ADR-1 の代替は不要）**
  - 方法: `ai` 7.1.5（作業ツリーに導入済みの版）の `ToolLoopAgent` に、`MockLanguageModelV4`（1 回目はツール呼び出し、2 回目はテキスト）、
    `toolApproval: { deleteThing: "user-approval" }`、`experimental_toolApprovalSecret`（32 バイト以上の固定値）を渡し、`agent.stream({ messages })` の
    `fullStream` を最後まで読んだ。再開は、承認要求の `tool-call` と `tool-approval-request`（`signature` 付き）を含む assistant メッセージの後に
    `{ role: "tool", content: [{ type: "tool-approval-response", approvalId, approved: true }] }` を足した履歴で、新しいエージェントから呼んだ。
    コマンド: `node spike.mjs`、`node spike2.mjs`、`node spike3.mjs`、`node spike4.mjs`。
  - 1 回目: パーツは `start, start-step, tool-call, tool-approval-request, finish-step, finish`（`finishReason` は `tool-calls`）。承認要求は
    `{ approvalId: "aitxt-…", toolCall: {…}, signature: "<base64url 43 文字>" }` で、ツールは実行されない。
  - 改ざんなしの再開: `tool-result`（`{"deleted":"A"}`）が出て、ツールが 1 回実行された。
  - 入力の改ざん（`{id:"A"}` → `{id:"B"}`）、署名の改ざん（末尾 4 文字の書き換え）、別の鍵で作ったエージェントでの再開、承認 ID の改ざん
    （要求と応答の両方を `approval-forged` に変える）: どれもパーツは `start, error` だけで、ツールは 0 回。エラーは
    `InvalidToolApprovalSignatureError`（`name` は `AI_InvalidToolApprovalSignatureError`、`InvalidToolApprovalSignatureError.isInstance(e) === true`、
    `reason` は `invalid signature`）。
  - 署名の欠落（`signature` を消す）: 同じく `start, error`、ツール 0 回、`reason` は `missing signature`。秘密鍵を設定したエージェントは、
    署名のない承認要求を拒否する。
  - 応答の `approvalId` が履歴のどの要求とも一致しない: `InvalidToolApprovalError`（`AI_InvalidToolApprovalError`。署名のエラーではない）で、
    同じく `start, error`、ツール 0 回。
  - 伝わり方: `agent.stream()` 自体は reject せず、`fullStream` の読み出しも throw しない。**ストリームの `error` パーツとして出る**。
    `toUIMessageStream({ onError })` では `[{type:"start"},{type:"error", errorText: onError の戻り値}]` になる。結果の `text` / `finishReason` /
    `steps` の Promise は `NoOutputGeneratedError` で reject する。`ToolLoopAgent` の設定に渡した `onError` は 1 回呼ばれ、引数は
    `InvalidToolApprovalSignatureError` だった。**`agent.stream({ messages, onError })` のように呼び出しごとの引数に渡した `onError` は呼ばれなかった**
    （エージェントの設定に渡す必要がある。既存の `createGuardedAgent` は設定側に渡している）。`onError` を渡さないと SDK が `console.error` に
    エラー全体を出す。`agent.generate()` に同じ改ざん履歴を渡すと、`InvalidToolApprovalSignatureError` で reject する（ツール 0 回）。
  - 二重消費: 署名の正しい同じ履歴で 2 回再開すると、ツールは 2 回実行された。**SDK は 1 回限りの消費をしない**ことを実測で確認した（I-1 の
    記述どおり。台帳の `consume` が唯一の防御になる）。
  - 後続への影響: 9.1 は署名の鍵と `onError` を `ToolLoopAgent` の設定側へ写像する。15.4 の「署名の失敗で run を `error` で終える」は、
    `error` パーツ（または設定側の `onError`）で `InvalidToolApprovalSignatureError` / `InvalidToolApprovalError` を `isInstance` で見分けて行う。
    15.3 / 15.4 の二重実行の防止は台帳だけが担う。
- ⏸️ **S-2 GitHub の issue 作成ツール名 — 未実測**
  - 理由: この環境に `GITHUB_TOKEN` がない（`env` に変数がないことだけを確認し、トークンを探してはいない）。ホスト版の `tools/list` は認証が要る。
  - 公開文書による期待（**未検証**）: Context7 `/github/github-mcp-server`（`README.md`、`docs/remote-server.md`、`docs/server-configuration.md`）では、
    issue の作成と更新は 1 つのツール `issue_write`（`method: "create" | "update"` が必須、`owner`・`repo` が必須、OAuth スコープ `repo`）で、
    `create_issue` という名前は載っていない。`X-MCP-Readonly` は read の道具だけを有効にし、外すか `false` にすると書き込みのツールが出る。
    書き込みが出ないときの原因として文書は read-only モードを挙げる。公開するツールを絞る `X-MCP-Tools`（未知のツール名はサーバーの起動を失敗させる）、
    `X-MCP-Toolsets`、URL の `/x/{toolset}` もある。`issue_write` は `update` もできるので、許可リストを 1 件にしても `method` の制限は別に要る。
  - 確かめるタスク: 12.3（`GITHUB_TOKEN` のある環境で `tools/list` を実測し、定数と `method` の扱いを決める）。トークンがない環境では
    12.3 も未実測と記録し、上の期待を「未検証」のまま扱う。
- ✅ **S-3 Langfuse の OTLP 認証 — Basic（ADR-8 の既定どおり）**
  - 方法: 学習者のボリュームに触れないよう、別の Compose プロジェクトで起動した。
    `docker compose --env-file /dev/null -p sdd-spike-13 -f compose.yaml -f <override> --profile trace up -d --wait --wait-timeout 900`。
    値はすべて明らかな偽物を環境変数で渡した（`LANGFUSE_PORT=13000`、`POSTGRES_PASSWORD`、`LANGFUSE_NEXTAUTH_SECRET`、`LANGFUSE_SALT`、
    `LANGFUSE_ENCRYPTION_KEY` は 64 桁の `1`）。override はホスト側のポートをすべて 1xxxx にずらし、`langfuse-web` に `LANGFUSE_INIT_*`
    （組織・プロジェクト `spike-project`、公開鍵 `pk-lf-spike-fake-public`、秘密鍵 `sk-lf-spike-fake-secret`、ユーザー）を足した。
    イメージの取得を含めて全サービスが `Healthy`、`up-exit=0`。
  - 送信: `fetch` で `POST http://127.0.0.1:13000/api/public/otel/v1/traces`（OTLP/HTTP JSON、`x-langfuse-ingestion-version: 4`）。結果:
    認証なし → 401 `No authorization header`、Basic（秘密鍵が誤り）→ 401 `Invalid credentials`、Bearer（誤った鍵）→ 401 `Invalid public key`、
    **Basic `base64(公開鍵:秘密鍵)` → 200**（`otel-ingestion-job`）、Bearer 秘密鍵 → 401、Bearer 公開鍵 → 403 `insufficient permissions`、
    Bearer `公開鍵:秘密鍵` → 401、Bearer 秘密鍵 + `langfuse-project-id` → 401。
  - 取り込みの確認: v4 は `events_only` モードで、`GET /api/public/traces` と `/api/public/observations` は 404（「v4 events_only mode では使えない」）。
    `GET /api/public/v2/observations`（Basic）は 200 で、保存されたのは Basic で送った 1 件（`spike-s3-Basic pk:sk`、`projectId: spike-project`）だけだった。
  - 後片付け: `docker compose -p sdd-spike-13 --profile trace down -v`（同じファイルと環境変数）で、コンテナ・名前付きボリューム 5 個・ネットワークを削除し、
    `docker ps -a` と `docker volume ls` にプロジェクトのものが残っていないことを確かめた（プルしたイメージは残っている）。
  - 後続への影響: 2.1 は既定のヘッダーを `Authorization: Basic base64(LANGFUSE_PUBLIC_KEY:LANGFUSE_SECRET_KEY)` と `x-langfuse-ingestion-version: 4`
    にする。URL は `${LANGFUSE_BASE_URL}/api/public/otel/v1/traces`。`TRACE_EXPORTER_HEADERS` による上書きは残す。解説（4-4）で取り込みを確かめるなら、
    v4 では `/api/public/v2/observations` か UI を使う（`/api/public/traces` は 404）。
- ✅ **S-4 Next.js での OpenTelemetry SDK — 起動する。`serverExternalPackages` は不要**
  - 方法: 作業ツリーに一時的な変更を加え、実測後に元のファイルで上書きして戻した（`git status` が空であることを確認）。
    `ai-core/observability/` に `NodeTracerProvider`（`resourceFromAttributes`、`BatchSpanProcessor(new OTLPTraceExporter({ url }))`）で
    スパン 1 本を作って `forceFlush` / `shutdown` する関数を置いて `observability/index.ts` から公開し、`web/instrumentation.ts` の `register` で
    `NEXT_RUNTIME === "nodejs"` の後に `await import("@platform/ai-core/observability")` して呼んだ。送り先は自作の受信サーバー（`127.0.0.1:14100`）、
    Next.js は `127.0.0.1:14101`、`AI_RUN_MODE=mock`。起動後に `GET /` を 1 回送った。
  - 4 通り（`next build` + `next start`、`next dev --turbopack`、それぞれ `serverExternalPackages` に `@opentelemetry/api`・`sdk-trace-node`・
    `exporter-trace-otlp-http`・`resources` を足す / 足さない）すべてで、`next build` は exit 0、ログに `[spike-s4] start flushed`、受信サーバーに
    `POST /v1/traces content-type=application/json bytes=518`（スパン名を含む）が 1 件、`GET /` は 200。`next dev` では `Ready` の直後、
    最初のリクエストの前に `register` が走った。ビルドとサーバーのログに OpenTelemetry の警告や `Critical dependency` は出なかった。
  - 後続への影響: 20.11 は `next.config.ts` に OpenTelemetry の `serverExternalPackages` を足さない（File Structure Plan の該当行は
    「変更なし」に改訂した）。`register` からは `@platform/ai-core/observability` を動的 import する形で動くことを確かめた。Next.js 16.5.1（Turbopack）で測った。
- ✅ **S-5 評価用の Stryker 構成 — 動く。ただし eval-suite の vitest 構成そのままでは変異がテストに届かない（ADR-10 の代替は不要）**
  - 方法: 既存の `stryker.config.mjs` を読み込み、`mutate` を `ai-core/research/budget.ts`（72 変異）1 ファイルに絞った一時構成を
    リポジトリの外に置き、`AI_TEST_RUN_MODE=mock pnpm exec stryker run <構成>` で走らせた（Stryker 10.1.1、パッチ済み vitest-runner 10.0.0、Vitest 5.1.2）。
  - (1) `vitest.configFile: packages/eval-suite/vitest.config.ts`、`related: true`: `Vitest failed to find test files related to mutated files` の警告の後、
    `ConfigError: No tests were executed` で終了（exit 1、3.1 秒）。
  - (2) 同じ構成で `related: false`: 初回のテストは 52 件が成功（9 秒）。結果は killed 0、timeout 70、survived 2、スコア 97.22%（3 分 16 秒）。
    **killed が 0 なのにスコアが高いのは、タイムアウトを検出として数えるため**で、この数値は空虚である。
  - (3) テストを `tests/regression/research-budget.test.ts` だけにした vitest 構成（`related: false`）: killed 0、survived 72、スコア 0%（13 秒）。
    変異がテストに届いていない。eval-suite は `@platform/ai-core/*` をワークスペースのシンボリックリンク（`node_modules/@platform/ai-core → ../../../ai-core`）
    で解決するため、Stryker のサンドボックスの中でも変異していない元のソースを読む、と判断した（(4) で裏付け）。
  - (4) (3) に `resolve.alias` を足し、`ai-core/package.json` の `exports` の各サブパスを構成ファイルから見た `../ai-core/src/...` へ向けた:
    killed 41、survived 26、no coverage 5、timeout 0、スコア 56.94%（covered 61.19%）、12.9 秒。`related: true` にしても同じ数値（11.9 秒）で、
    「関連テストが見つからない」も出なかった。
  - 後続への影響: 23.2 の `stryker.evals.config.mjs` は、`@platform/ai-core/*` をソースへ alias する vitest 構成を `vitest.configFile` に指定する必要がある。
    eval-suite の既存の `vitest.config.ts` をそのまま指すと、(1) で失敗するか (2) の空虚なスコアになる。alias は eval-suite の `vitest.config.ts` に足すか、
    Stryker 専用の vitest 構成を足すかのどちらかで、どちらも 23.2 の境界の外のファイルになる（plan の File Structure Plan に追記した）。
    23.2 のテスト（`scripts/stryker-config.test.mjs`）は、変異が届いていることを killed の件数で確かめ、タイムアウトだけのスコアを合格にしない。
    budget.ts は eval-suite の回帰評価だけでは 56.94% で、しきい値 70 は単体テストと合わせた `stryker.config.mjs` の側で満たす想定になる。
- ✅ **S-6 ハーネスのイメージ — 読み取り専用のルートで `git` と `node --test` が動く。ベースイメージに git はない**
  - ベースイメージ: plan と 16.4 が名指す `node:26-slim` 系の、Node.js の固定版（26.15.0）に合わせた `node:26.15.0-bookworm-slim`
    （`node@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f`、Debian 12）を取得した。`command -v git` は空で、**git は入っていない**。
    比較のため取得した `node:26.15.0-bookworm`（slim でない版、1.16 GB）には git 2.39.5 があるが、root で動き `/work` もない。
  - 使い捨てのイメージ: slim に `apt-get install --no-install-recommends git`（git 2.39.5）、`groupadd/useradd` で uid/gid 10001 の `harness`
    （ホームは `/work/home`、`--no-create-home`）、`USER 10001:10001`、`WORKDIR /work`。サイズ 366 MB。
  - 実行: `docker run --rm --read-only --network none --user 10001:10001 --cap-drop ALL --security-opt no-new-privileges --pids-limit 256 --memory 512m
    -e HOME=/work/home -e GIT_CONFIG_NOSYSTEM=1 -e GIT_AUTHOR_NAME/EMAIL -e GIT_COMMITTER_NAME/EMAIL` に、`/work` を
    (A) `--tmpfs /work:rw,size=64m,uid=10001,gid=10001,mode=0700`、(B) 名前なしボリューム（`--mount type=volume,target=/work`）の 2 通りで付け、
    コンテナ内で `mkdir -p $HOME`、`git init -b main`、`git add -A`、`git commit`、`git bundle create /work/out.bundle --all`、`git bundle verify`、
    `node --test`（成功する 1 件と、わざと失敗する 1 件）を走らせた。
  - 結果（A・B とも同じ）: `git init/add/commit` は成功（作者は環境変数の値）、`git bundle create` は exit 0（527 バイト）、`verify` も成功。
    `node --test` は成功のファイルで exit 0、失敗のファイルで exit 1（`# pass` / `# fail` の件数も出る）。`/usr/local` への書き込みは失敗する（ルートは読み取り専用）。
    B の名前なしボリュームは、イメージの `/work`（`harness:harness 755`）の所有者を引き継ぐので、非 root でも書ける。
  - 作者の環境変数がないとき: `git commit` が `Author identity unknown` / `unable to auto-detect email address` で失敗し、続く `git bundle create` は
    `Refusing to create empty bundle` で失敗する。**作者（`GIT_AUTHOR_*` と `GIT_COMMITTER_*`）を環境変数で渡すのは必須**。
  - `HOME` が存在しないディレクトリ（`/nonexistent`）でも、作者を環境変数で渡せば `git commit` は成功した。`HOME=/work/home` は、git や node が
    設定やキャッシュを書くときの置き場として残す（`mkdir -p` が要る。`--no-create-home` で作らないため）。
  - 後片付け: `--rm` で動かしたコンテナは残っていない（ラベル `sdd-spike-13` で 0 件）。作ったイメージと比較用の `node:26.15.0-bookworm` は削除し、
    `node:26.15.0-bookworm-slim` は 16.4 のために残した。
  - 後続への影響: 16.4 の `docker/harness/Dockerfile` は、`node:26-slim`（26.15.0 の digest で固定）に `git` を `apt-get` で入れる必要がある。
    非 root のユーザーは、ベースの `node`（uid 1000）を使うか、既存のサンドボックスと同じく数値の uid を作るかを 16.4 で決める。
    16.5 / C13 のワークスペースは、`HOME=/work/home` と `GIT_CONFIG_NOSYSTEM=1` に加えて作者の 4 変数を必ず渡し、`HOME` を作ってから使う。
    名前なしボリュームと tmpfs のどちらでも動くので、plan の「`/work` の名前なしボリューム」は変えない。
