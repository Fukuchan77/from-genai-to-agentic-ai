# Technology

技術上の決定と規約。依存の一覧ではなく、将来の判断を導くものを残す。
MUST / MUST NOT の正本は [.sdd/memory/constitution.md](../memory/constitution.md)。ここでは
その原則を「どう書くか」の形で示す。

> 状態（2026-12-06 確認）: 段 1（spec 001）で足場を取り込み済み（`mise.toml`、
> `package.json`、`lefthook.yml`、CI、`src/` / `tests/` の基盤）。段 2（spec 002）は PR #10 でマージ済みで、
> AI SDK（`ai`）、Ollama 用の `@ai-sdk/openai-compatible`、`server-only`、`zod`（`ai` の peer）を導入した。
> 段 3（spec 003）は PR #11 でマージ済み（2026-11-29）。`@ai-sdk/react`（`useChat`）と
> Tailwind CSS v4（`tailwindcss`、`@tailwindcss/turbopack`）を導入し、`zod` を `/api/chat` の本文の検証に使い始めた。
> 段 4（spec 004、構造化出力）は PR #13 でマージ済み（2026-11-29）。依存は足さず、
> `ai` の `Output.object` と `zod` をモデルの出力の検証に使い始めた。`ollama.ts` に `supportsStructuredOutputs: true` を足した。
> 段 5（spec 005、ツールと承認）は PR #17 でマージ済み（2026-12-04、マージコミット `70be09c`）。依存は足さず、
> `ai` の `ToolLoopAgent`・`tool`・`isStepCount` と `zod` を、エージェントとツールの入力の検証に使い始めた。
> `src/lib/ai/agent.ts`（`createGuardedAgent`）、`src/lib/ai/task-store.ts`、承認の往復を持つ手動のスクリプト
> （`scripts/task-agent.ts`、`scripts/agent-session.ts`）と mise タスク `agent` を足した。
> 段 6（spec 006、プロバイダの抽象化）は PR #21 でマージ済み（2026-12-05、マージコミット `11bbf1e`）。クラウドのプロバイダ 3 つの公式パッケージ `@ai-sdk/openai`・`@ai-sdk/anthropic`・
> `@ai-sdk/google` を足した（plan が宣言した依存で、exact pin）。`src/lib/ai/model.ts` が `AI_PROVIDER`・`AI_MODEL`・選んだ
> プロバイダの API キーを Zod で一度だけ検証してモデルを作る唯一の置き場になり、チャットのルートと手動スクリプト 3 本はそこから
> モデルを得る。`src/lib/ai/model-startup.ts` と `src/instrumentation.ts` は Web サーバーの起動時に同じ検証を一度行い、不正なら
> 終了コード 1 で止める。`scripts/model-choice.ts` はスクリプトの共通部分。`zod` は環境変数の検証にも使い始めた。
> 段 7（spec 007、テストと簡易評価）は PR #23 でマージ済み（2026-12-06、マージコミット `35d2055`）。分岐カバレッジの計測に
> `@vitest/coverage-v8` を足した（plan が宣言した依存で、exact pin）。`zod` は評価セットの形の検査（`parseEvalSet`）にも使い始めた。
> ルールで採点する簡易評価（`src/lib/ai/eval-*.ts`）と手動の mise タスク `eval`、子プロセスのネットワークの遮断（`runScriptTask`）、
> 分岐カバレッジのしきい値と E2E smoke の時間上限をゲートに足した（下の Testing）。
> 段 8（spec 008、安全性と卒業）は依存を足さずに完了。`src/lib/ai/limits.ts` を全上限・レート制限器・バイト長制限本文読み取り器の
> 唯一の置き場とし、`/api/chat` の 3 段階拒否順（`rate limit (429) → body size (413) → strict schema + 件数・文字数上限 (400)`）、
> `extractTask`・`createGuardedAgent` の入力上限、プロンプトインジェクションの構造的防御境界テスト、卒業先リンクと `README.md` の
> 全 8 段ロードマップ表を整備した。
> shadcn/ui は未導入のまま（段 5〜8 はチャット画面を変えない）。UI の部品が増える拡張時に導入する。
> 下表の版は確認日つきの参考値で、正本は `mise.toml`、`package.json`、`pnpm-lock.yaml`。版番号を合否に使わない。

## Stack

| Layer | Choice | Notes |
|-------|--------|-------|
| Runtime | Node.js 26 LTS | `mise.toml`（先行版の検証は next-agentic-stack） |
| Package manager | pnpm 12.22 以上 | `mise.toml` と `package.json#packageManager` を一致させる |
| Language | TypeScript 7.1 beta（Go ネイティブ） | `strict`。stable / RC が出たら切り替える |
| Framework | Next.js 16.5 canary（App Router / Turbopack）+ React 19.3 | RSC 既定 |
| AI | Vercel AI SDK 7（`ai`、Ollama 用の `@ai-sdk/openai-compatible`、画面の `useChat` を持つ `@ai-sdk/react`、クラウドのプロバイダ 3 つ `@ai-sdk/openai`・`@ai-sdk/anthropic`・`@ai-sdk/google`） | テストは `ai/test` のモックモデル。`server-only` で AI 呼び出しのモジュールをサーバー専用にする。`@ai-sdk/react` は `ai` の版に exact に縛られるので、`ai` を上げるときは同じ更新で上げる（spec 003 ADR-1）。エージェント（`ToolLoopAgent`）は `createGuardedAgent`（`src/lib/ai/agent.ts`）だけが作る。プロバイダのモデルは `selectModel`（`src/lib/ai/model.ts`）だけが作り、3 つのパッケージを読み込むのもそのファイルだけ（下の Provider selection） |
| Validation | Zod 4.6 | システム境界で一度だけ検証。段 3 の `src/lib/ai/chat-request.ts` が `/api/chat` の本文を strict に検証する。段 4 の `TASK_SCHEMA`（`src/lib/ai/extract-task.ts`）がモデルの構造化出力を strict に検証する（SDK が一度だけ検証し、内部で再検証しない）。段 5 の `agent.ts` では、ツールの入力（`addTask` は `TASK_SCHEMA`、`listTasks` と `deleteTask` は `z.strictObject`）を SDK が実行の前に検証し、合わない呼び出しは実行も承認もされない。段 6 の `model.ts` は、モデルの設定（`AI_PROVIDER`・`AI_MODEL`・選んだプロバイダのキー）を 1 つのスキーマで検証する。`ai` と `@ai-sdk/openai-compatible` の peer でもある |
| UI | Tailwind CSS v4（`tailwindcss`）を Turbopack のローダー `@tailwindcss/turbopack` で組み込む。shadcn/ui は未導入 | 段 3 で導入。`next.config.ts` の `turbopack.rules` に置き、`postcss` は使わない。`src/app/globals.css` は `@import "tailwindcss";` だけを持つ。shadcn/ui は UI の部品が増える段で導入する（段 5 は画面を変えず、導入しなかった） |
| Lint / Format | Biome | 単一の規約 |
| Testing | Vitest（unit）/ Playwright（E2E） | 未モック通信は失敗 |
| Hooks / Security | lefthook / gitleaks / osv-scanner / `pnpm audit` | `mise.toml` で exact pin |
| Data store | なし | 永続化は扱わない（RAG は範囲外） |

## Key Decisions

- **exact pin は「現時点の採用版」** — 据え置くためではなく採用時点を明示するため。脆弱性検出・
  週次の更新確認・stable 公開を契機に上げる（plan §2.1、憲章 原則 9）。
- **24h ゲートを外さない** — `minimumReleaseAge: 1440`、`minimumReleaseAgeExclude` は使わない。
  プレリリースも 24h 経過済みの特定版へ pin する（D3）。
- **フックは lefthook** — pre-commit は並列の速いゲート、pre-push は安い順に直列（D4）。
- **E2E は pre-push に smoke 1〜2 本、残りは CI** — `@smoke` タグで選ぶ（D5）。
- **モデル ID は allowlist だけ** — `src/lib/ai/model-allowlist.ts` を唯一の定義とし、
  `check:model-ids` で直書きを検出する。`model.ts` も `ollama.ts` も ID を書かず、allowlist の値を引いて使う。
  `check:model-ids` は `src/`・`scripts/`・`tests/`・`docs/`・`.github/`、`README.md`、`.env.example`、ルートの設定ファイルを読み、
  `.sdd/`（steering）と `AGENTS.md` は読まない。読まれない文書にも ID を書かず、`grep -F` で allowlist のどの値も無いことを確かめる。
- **先行版の検証はここでしない** — main は Node 26 LTS が必須 CI。Node 27 alpha などは検証用リポジトリ
  next-agentic-stack の beta レーンで検証する（憲章 Additional Constraints）。

## Conventions

- **Commands**: `mise run <task>` → `pnpm exec <cmd>` の順。素のツールを直接実行しない。
- **Gate command**: `mise run verify`（別名 `mise run gate`）。オフラインで決定論的な検査を
  `check`（Biome の lint・format チェック）→ `typecheck`（`next typegen` → `tsc --noEmit`）→
  `check:model-ids` → `check:secrets`（gitleaks、HEAD から到達できる全履歴）→ `test`（Vitest）→
  `e2e`（Playwright `@smoke`）の順に実行し、最初の失敗で止まる。
- **Security command**: `mise run security`（`security:osv` → `security:audit`）。ネットワークが必要な
  `osv-scanner` と `pnpm audit --audit-level=high` で、verify には含めない（憲章 原則 3）。CI の必須ジョブ
  `verify` は verify と security の両方を実行するので、分離で検査は減らない。手元のフックは、pre-commit が
  lint・型・モデル ID・staged の秘密値を、pre-push が security と単体テスト・E2E smoke を実行する。フックの
  各ジョブは対応する mise タスクと同じ検査を呼ぶ。
- **Preflight command**: なし（段 1 では設けない）。clone 後は `mise run setup`（lockfile からの install、
  テスト用ブラウザ、フックの登録）。補助タスクは `runtime`（版の記録、合否なし）と `outdated`（更新候補の
  一覧）。フックは mise を有効にした環境が前提。
- **Typing**: TS `strict`。`any`（Biome `noExplicitAny`）と根拠のない型アサーションを入れない。
  Biome の `noUnusedVariables` / `noUnusedImports` / `noExplicitAny` は `error`。
- **Boundaries**: HTTP リクエスト・環境変数・ツール入力・LLM 構造化出力は Zod で検証する。
  リクエストスキーマは厳格（未知フィールドを拒否）。内部では検証済みの型を信頼する。
- **Model injection**: LLM を呼ぶ関数はモデルを引数で受け取る。

  ```ts
  // Pattern: the caller decides the model; tests pass a mock.
  export async function summarize(model: LanguageModel, input: string) { /* ... */ }
  ```

- **Provider selection**: どのプロバイダのどのモデルを使うかは `src/lib/ai/model.ts` だけが決める（段 6）。入口（`api/chat/route.ts` と
  `scripts/hello.ts`・`extract-task.ts`・`task-agent.ts`）は `selectModelFromEnv()` を呼んで `model` を得て、関数に引数で渡す。段 6 の実装
  （`model.ts`）が守る形:
  - 設定は 5 つの環境変数: `AI_PROVIDER`（`openai` / `anthropic` / `google` / `ollama`。未設定か空は `ollama`）、`AI_MODEL`（そのプロバイダの
    allowlist の値。未設定か空はその先頭）、キー `OPENAI_API_KEY`・`ANTHROPIC_API_KEY`・`GOOGLE_GENERATIVE_AI_API_KEY`。読むのは選んだ
    クラウドのプロバイダのキーだけで、`ollama` は何も要らない。`.env.example` は 5 つの名前だけを持ち、値を書かない。
  - 5 つの設定は `selectModel(read)` が Zod のスキーマ 1 つ（`z.object`）で検証する。`read` は変数を返す関数の引数で、
    `process.env` を読むのは薄い入口 `selectModelFromEnv()` だけ。空の文字列は未設定と同じで、そのほかは変えない（trim も大文字化もしない）。
    検証は 1 回で、`AI_PROVIDER` が不正ならモデルとキーは調べず、`AI_MODEL` の不正とキーの欠けは両方報告する。
  - キーは Zod を通した値を `createOpenAI({ apiKey, baseURL })`・`createAnthropic({ apiKey, baseURL })`・
    `createGoogleGenerativeAI({ apiKey, baseURL })` に渡す。`baseURL` は公式の URL（`PROVIDER_BASE_URLS`）を明示して渡すので、環境の
    `OPENAI_BASE_URL` や `ANTHROPIC_BASE_URL` は送り先を変えられない。`ollama` は `createOllamaModel(modelId)` を呼ぶだけで、接続先は
    `ollama.ts` に固定のまま（`OLLAMA_BASE_URL` という変数は読まない）。モデルを作ってもネットワークには接続しない。
  - 不正な設定は `ModelConfigError`。持つのは不正だった変数の名前と受け付ける値だけで、設定された値も `cause` も持たない（キーの値を
    エラー・ログ・画面・クライアントに出さない）。型は判別付きの `SelectedModel`（`provider`・`modelId`・`model`）で、キーは `model` の中に
    閉じる。
  - 起動時の検証: `src/instrumentation.ts` の `register` が、Node.js の実行環境（`NEXT_RUNTIME` が `nodejs`）のときだけ
    `model-startup.ts` の `checkModelEnvAtStartup()` を動的に import して呼ぶ。`ModelConfigError` は固定の文を標準エラーに出して終了コード 1、
    ほかのエラーは投げ直し、成功では何も出さない。`process.exit` を持つモジュールを `instrumentation.ts` に直接書かないのは、Turbopack が
    Edge Runtime の警告を毎回出すため（ADR 6-4）。ルートは要求ごとに `selectModelFromEnv()` を呼び、結果を覚えない
    （ADR-5）。設定を変えたら Web サーバーもスクリプトも再起動する（`.env.example` の案内と同じ）。
  - スクリプトは `scripts/model-choice.ts` の `chooseModel` でモデルを得て、呼ぶ前にプロバイダとモデル ID を表示する（どちらも allowlist の
    値）。不正な設定は固定の文を標準エラーに出し、モデルを呼ばずに終了コード 1 で終わる。失敗の後の案内（`connectionHelp`）は、
    Ollama には起動と pull の手順を、クラウドにはキーの変数名を出す（キーの値は出さない）。
  - 学習者の環境の変数が E2E に届かないよう、`playwright.config.ts` の `webServer.env` は 5 つの変数を空の文字列にする（Next.js は
    設定済みの変数を `.env.local` で上書きしない。ADR-8）。
  - 守らせる検査は `tests/unit/model-contract.test.ts` の走査と `tests/unit/model-startup.test.ts` など（structure.md の Single Points of
    Definition）。

- **System prompt**: `generateText` には非推奨の `system` ではなく `instructions` で渡す。ラボの設定項目の名前は
  `system` のままで、`callModel` が `instructions` に渡す（spec 002 ADR-2）。
- **Scripts run by Node**: `scripts/*.ts` は Node の型の除去で直接実行する。消せる構文だけを使い、型だけの import は
  `import type`、相対 import は `.ts` 拡張子つき。`tsconfig.json` の `erasableSyntaxOnly`・`verbatimModuleSyntax`・
  `allowImportingTsExtensions` が `mise run typecheck` で守らせる。ただし型だけの相対 import の拡張子は typecheck が見ないので、
  `tests/unit/node-run-imports.test.ts` がスクリプトからたどれるすべてのファイルで確かめる（段 5 の振り返り、S28）。`server-only` を import するモジュールは
  `node --conditions=react-server` で読む（`mise run hello`、`mise run extract`、`mise run agent`）。Vitest は `server-only` だけを空のモジュールに
  置き換える alias を持つ。この 3 つのタスクは `--env-file-if-exists=.env.local` も付けて動かし、`.env.local` があれば読み、シェルがすでに持つ値を優先する（段 6、ADR-7）。
- **Dependency agent skills**: 依存が同梱する agent skill は承認しない（`pnpm-workspace.yaml` の `permissions`、
  `ai` は `skills: false`）。AI SDK の API は `node_modules/ai/docs/` の同梱文書で確かめる。
- **Next.js canary**: Next.js のコードを書く前に、導入版の同梱文書 `node_modules/next/dist/docs/` の該当ガイドを読み、
  非推奨の告知に従う（canary は API・規約・ファイル構成が記憶と違うことがある）。版は `next upgrade` ではなく週次の
  `mise run outdated` と `build(deps):` コミットで上げる。`next.config.ts` の `agentRules: false` と
  `experimental.agentUpgrade: false` は、`next dev` がリポジトリのファイルを書き換えないための設定。
- **Structured output**: `generateText` に `output: Output.object({ schema })` を渡す。`generateObject` /
  `streamObject` は使わない（憲章 原則 5）。`ai` 7 はこの 2 つをまだ公開していて型検査では防げないので、走査テスト
  `tests/unit/forbidden-apis.test.ts` が `src/`・`scripts/`・`tests/` のコメントを含む全ファイルから名前を拒否する。
  この 2 つの名前は走査テストと `tests/fixtures/forbidden-apis/` の中にだけ書く（解説・spec・steering は走査の対象外）。
  段 4 の実装（`src/lib/ai/extract-task.ts`）が守る形:
  - スキーマは `z.strictObject` 1 つで、2 つの役目を持つ。JSON スキーマとしてモデルへの生成要求（`responseFormat`）に入り、
    SDK がモデルの応答の検証にも使う。規則は Zod 標準の `z.iso.date()`・`regex`・`z.enum` で書き、`refine` と `.trim()` は
    使わない（`refine` は JSON スキーマに出ずモデルに伝わらない。`.trim()` は値を変える）。型は `z.infer` で導く。
  - Ollama にスキーマを届けるため、`ollama.ts` の `createOpenAICompatible` が `supportsStructuredOutputs: true` を持つ。
    既定ではスキーマが捨てられ、`json_object` だけが送られる。
  - 失敗は 3 種のエラーに分け、`instanceof` で区別する。応答が task でない（`ExtractFailedError`、`reason` は
    `unparsable` / `schema-mismatch`）、呼び出しの失敗（段 2 の `CallFailedError`）、設定が不正（`ExtractConfigError`。
    モデルを呼ばない）。`ExtractFailedError` は `cause` を持たず、`reason` と `violations`（閉じた語彙）だけを持つ。
    SDK のエラーが持つ生の応答・モデルが出した値・余分な項目の名前を、エラーのメッセージに出さないため。
  - 現在時刻を関数の中で読まず、基準日を引数（`referenceDate`）で受け取る。テストの結果が実行した日付に依存しない。
- **Agents**: `createGuardedAgent`（`src/lib/ai/agent.ts`）経由でのみ作る。停止条件はステップ数・
  累積トークン・実行時間の 3 種。停止理由は閉じた語彙
  `completed | step-limit | token-budget | timeout | aborted | error`（`STOP_REASONS`。変えるには憲章の改正が要る）。
  `ToolLoopAgent` の生成は `agent.ts` の 1 か所だけで、ほかのファイルは走査テストが拒否する（structure.md の
  Single Points of Definition）。段 5 の実装（`agent.ts`）が守る形:
  - 呼び出し側が決めるのは `model`・`store`・`limits` の 3 つだけ。ツール・承認の規則・system 文は `agent.ts` が固定し、余分なキーは
    `Exact` 型が（変数に入れたオブジェクトでも）コンパイルエラーにする。`Exact` が見るのはトップレベルのキーだけで、`limits` の中の
    未知のキーは型では拒まない（実行時には `limits` から既知の 3 項目だけを読む）。モデルは引数で受け取り、モデル ID も接続先も持たない。
  - 上限は `maxSteps`・`maxTotalTokens`・`timeoutMs`。省略すると既定値（`DEFAULT_AGENT_LIMITS`）になり、1 以上の整数でない値や天井
    （`AGENT_LIMIT_CEILINGS`）を超える値は `AgentConfigError`（メッセージに値を含めない）。「無制限」を表すキーも値も無い。検査は
    `maxSteps` → `maxTotalTokens` → `timeoutMs` の順で、モデルを呼ぶ前に行う。数値の正本はこの 2 つの定数で、文書やテストに写さない。
  - 停止条件の書き方: ステップ数は SDK の `isStepCount`、累積トークンは `agent.ts` の `StopCondition`（モデルが報告しないトークンは
    0 と数えるので、報告しないモデルではほかの 2 つが止める）、実行時間は `generate()` の `timeout: { totalMs }`。
  - 結果の形: 承認待ちは停止ではなく一時停止なので、`status: "awaiting-approval"` は停止理由を持たず、`pending` と、`resume` に
    返す `history` を持つ（憲章 原則 6 の「停止理由を結果に含める」はこう読む）。`status: "stopped"` は `stopReason`・`steps`・`usage` を
    持ち、`text` は `completed` のときだけ、`failure`（`reason`・`attempts`・`statusCode` だけ。SDK のエラーは入れない）は `error` の
    ときだけ持つ。
  - 停止の分類: 投げられたときは `stoppedByThrow` が、呼び出し側の合図が発火済みなら `aborted`（時間切れと同時でも）、`TimeoutError` の
    `DOMException` なら `timeout`、SDK の `InvalidToolApprovalError`（`resume` が組んだ承認の応答を SDK が拒んだとき）なら停止の結果にせず
    `AgentConfigError`（`field` は `decisions`）で reject し、それ以外は段 2 の `toCallFailedError` で分けた `error` にする。投げられ
    なかったときは SDK の `stoppedBy` で見分ける: `model` は `completed`（同じステップで上限に達していても）、`stop-condition` は
    累積トークンが上限以上なら `token-budget`、そうでなければ `step-limit`、`approval` は承認待ち、`tool-without-execute` は
    `error`（`not-retryable`、試行 1。3 つのツールはどれも `execute` を持つので、現行のツールでは通常到達しない）。開始前に発火済みの
    合図は、モデルを呼ばずに `aborted`。`stoppedBy` の網羅は `switch` の型が守る。
  - 実行の記録: 終わったステップの数と usage は、`generate()` ごとの `onStepEnd` で数える（非推奨の別名 `onStepFinish` は使わない）。
    例外で終わった実行も、終わったステップだけを数える。
- **Tool approval**: 書き込み・破壊的なツールは `toolApproval` で承認待ち。要否はサーバー側で決める。段 5 の実装が守る形:
  - `addTask` と `deleteTask` は `"user-approval"`、`listTasks` は承認なし。要否を決めるのは `agent.ts` の定数 `TOOL_APPROVAL` だけで、
    オプション・リクエスト・履歴・ツールの入力では変えられない。
  - 再開は `resume(previous, decisions)`。`decisions` は承認 ID から `approve` / `deny` への対応で、SDK を呼ぶ前に、
    `previous.history` の最後の assistant メッセージにある応答待ちの承認の要求の ID と突き合わせる。決定の欠けも、要求していない ID の
    決定も `AgentConfigError`（`field` は `decisions`）で、モデルにもツールにも届かない。SDK の `tool-approval-response` は `resume`
    が組み、拒否に付く文は固定の英語（`DENIAL_REASON`）なので、呼び出し側が選べるのは決定だけ。
  - 履歴の改ざん（偽の要求と承認を両方書いた履歴）は検出しない。ブラウザに履歴を預ける形（チャット画面での承認）では署名
    （`experimental_toolApprovalSecret`）が要る。段 5 は採っていない（spec 005 ADR-7）。
  - タスクのストアは `createTaskStore`（`src/lib/ai/task-store.ts`）。メモリだけで、ID は `task-1`、`task-2` … と連番にして使い直さず、
    `list()` は写しを返す。import は `import type { Task }` だけで、時計・環境変数・ネットワークに触れない。
  - 手動の入口は `mise run agent`（`scripts/task-agent.ts`）。承認の往復は `scripts/agent-session.ts` の `runAgentSession` が、
    エージェント・問い・端末かどうか・出力を引数で受け取って動かす（偽の依存でテストする）。`y` / `yes` だけが承認で、空・ほかの答え・
    端末でないとき・入力が終わったとき（Ctrl-D）は拒否する。往復は最大 `MAX_APPROVAL_ROUNDS` 回。ツール引数の値を見せるのは承認の問いと
    最後のタスクの一覧だけで、停止とエラーの表示には出さない。モデルの答え（`completed` の `text`）は表示しない。
- **Untrusted data**: ツール結果と外部入力はデータとして扱う（段 5 の system 文もそう伝える）。`eval(` と `new Function` を使わない。
  走査テスト `tests/unit/agent-scans.test.ts` が `src/`・`scripts/`・`tests/` のコメントを含む全ファイルから、この 2 つの書き方と
  `new ToolLoopAgent`（`agent.ts` 以外）を語として拒否する（`evaluate(` は拒否しない。例外は走査テスト自身と `tests/fixtures/`）。
  ほかの文字列評価の書き方は見つけない。`docs/`、spec、steering はこの走査の対象外で、モデル ID の検査（`check:model-ids`）は
  `docs/` を含む。
- **Input limits, rate limiting, and structural prompt-injection defense（段 8）**:
  - すべての上限数値（`/api/chat` の本文 UTF-8 バイト数・件数・1 メッセージ文字数・合計文字数・固定ウィンドウレート、`extractTask` と
    `createGuardedAgent` の入力文字数、`DEFAULT_AGENT_LIMITS`・`AGENT_LIMIT_CEILINGS`・`MAX_APPROVAL_ROUNDS`）は
    `src/lib/ai/limits.ts` だけに定義し、他ファイルでの重複定義を `tests/unit/limits-contract.test.ts` の AST 走査で禁止する。
    「無制限」設定や上限無効化オプションは設けない。
  - `/api/chat`（`handleChatRequest`）はモデル呼び出し前に `rate limit（429 + Retry-After、既定キー "chat" のみで未検証の X-Forwarded-For / X-Real-IP を無視）→ body size（413 payload-too-large / 上限前ストリーム失敗は 400 invalid-body、Content-Length 過小偽装時は実 UTF-8 バイト超過で reader.cancel()）→ strict schema + 件数・文字数上限（400: 既存 7 コード → too-many-messages → message-too-long → total-text-too-long）` の順で拒否する。拒否時はログ 0 件・入力とヘッダ値の非漏えいを保つ。
  - プロンプトインジェクション対策は構造的防御（サーバー固定 system 文・厳格 Zod・`Output.object`・サーバー決定 `toolApproval`・`eval` 禁止・入力／レート上限・非漏えいエラー）を主軸とし、回避されやすく誤検知を生むキーワード／正規表現の遮断フィルターは実装しない（`tests/unit/prompt-injection.test.ts` が直接・間接注入とフィルター不在を検証する）。
- **Server / client**: RSC 既定。`"use client"` は対話が必要な末端だけ。API キー参照や AI 呼び出しの
  モジュールは `server-only`。
- **Errors**: テストが予期せず落ちたら、スキップ・リトライ・期待値の緩和ではなく原因を直す。
- **Testing**: TDD（RED → GREEN → REFACTOR）。unit は `ai/test` のモックモデル、E2E は UI message stream（SSE）を
  モックする。一度に返してよい応答は Playwright `page.route`、完了前の表示や Stop のように断片を少しずつ流す
  応答はページの `fetch` を包む仕組み（`/api/chat` だけ。憲章 1.1.1）。`passWithNoTests` を有効にしない。
  テストは対象ロジックを壊すと落ちること（非空虚）を確認する。版番号をテストで検査しない。
  - モックだけのテストは `{ timeout: 1000 }` で 1 秒以内を強制する。
  - エラーの漏えいは、エラー全体を `toEqual` で検査する。
  - 注入する偽物は、本物の失敗の形（reject など）を再現する。
  - 呼び出しの失敗のモックは、再試行されない失敗（`APICallError` の `isRetryable: false`、たとえば 401）にする。
    SDK の既定の再試行は待ち時間を持つので、再試行される失敗を使うとテストが遅くなる。再試行の尽きる経路は段 2・4 のテストが持つ。
  - 子プロセスの遮断（段 7）: テストのプロセスのネットワークガードは子に届かない。手動スクリプトを動かすテストは
    `tests/unit/helpers/sandbox.ts` の `runScriptTask`（任意の子は `runGuardedNode`）で起動する。これが
    `tests/unit/helpers/child-network-guard.mjs` を子に先読みさせ、子が接続を試みるとテストを失敗させる。
  - 分岐カバレッジ（段 7）: `mise run test` だけが `src/lib` の分岐カバレッジを測り、しきい値を下回ると失敗する。
    しきい値は `vitest.config.ts` の `coverage.thresholds.branches` だけに置く（根拠は ADR 7-1）。
  - E2E の時間上限（段 7）: `mise run e2e`（`@smoke`）は全体の時間に上限を持つ。上限は `mise.toml` の `e2e` の
    `--global-timeout` だけに置く（根拠は ADR 7-4）。`e2e:all` には掛けない。
  - 観測できない環境（段 7）: OS の状態を読む補助（`readProcessState`）は、道具を起動できないとき空の値でなく
    `{ available: false }` を返し、テストは片付けてから理由つきで skip する。子プロセスのテストは準備の合図を待ち、止めた後は期限つきで確かめる。
  - 解説の例（段 7）: `docs/stages/` の優先度の例は `TASK_PRIORITIES` の値だけにする（`docs-structure.test.ts` が検査する）。
  - 簡易評価（段 7）: ルールで採点する。評価ケースは `parseEvalSet` が形を検査し、`mise run eval` は合格率で合否を決めない。
- **Logging**: 生のプロンプト、ツール引数の値、秘密情報をログに出さない。
- **Commits**: Conventional Commits（英語）。版上げは `build(deps):` / `fix(security):` で、
  advisory ID や release note を本文に書く。

## Supply Chain

- 依存とツールは exact pin。`latest` / `canary` / `beta` タグや範囲指定を使わない。
- install スクリプトは既定で遮断し、`allowBuilds` で許可するものには理由を記す。
- CI は `--frozen-lockfile`、`osv-scanner`、`pnpm audit --audit-level=high` を通す（`mise run security`。
  CI の verify ジョブと毎日の `security-daily` で実行）。
- GitHub Actions の `uses:` はコミット SHA で固定し、ジョブごとに `permissions:` を最小にする。
- gitleaks は 2 か所で実行する。pre-commit はステージ済みの変更だけ
  （`gitleaks git --pre-commit --staged --redact`）。verify の `check:secrets` は HEAD から到達できる全履歴
  （`gitleaks git --redact --log-opts=HEAD`。CI は `fetch-depth: 0` で取得）。gitleaks 既定の `git log --all`
  は他のブランチや stash も読み、結果が ref の有無で変わるため使わない。どちらも `--ignore-gitleaks-allow`
  で行内の許可コメントを無効にする。`gitleaks dir` は使わない。
- 新しい第三者依存・CI ジョブ・外部サービスは、plan に宣言してから追加する（憲章 原則 10）。

## Constraints

- `mise run verify` は API キーとネットワークを必要としない。同一コミットで常に同じ合否を返す。
  ネットワークが必要な検査は `mise run security` に置き、到達できないときは失敗させる。
- API キーは環境変数からのみ、サーバー側でのみ参照する（`model.ts` だけが読む）。`.env.example` は変数名だけを置く。
- `AI_PROVIDER` / `AI_MODEL` は allowlist 内の値だけを受け付け、不正値は `model.ts` が Zod で拒否する。Web サーバーは起動時（`instrumentation.ts`）に、スクリプトはモデルを呼ぶ前に検査し、不正なら終了コード 1 で止まる。
- 段 8 以降、`/api/chat` は rate limit → body size → strict schema の順でモデル呼び出し前に拒否し、
  件数・文字数・バイト数・レート・反復回数に明示的な上限を持つ（400 / 413 / 429）。
- ライブラリの API・版・モデル ID に関する主張は、公式ドキュメントと実インストール・実行で確かめて
  段のブランチの `research.md` の Evidence に残す（マージ前に要点を `docs/design/` へ移す）。記憶や ZIP ガイドの記述を根拠にしない。
- 分岐カバレッジのしきい値と E2E の時間上限は、`vitest.config.ts` の `coverage.thresholds.branches` と
  `mise.toml` の `e2e` の `--global-timeout` に置く（憲章 1.2.0）。値はこのファイルに書かない。
