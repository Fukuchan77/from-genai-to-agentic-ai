# Structure

コードの置き方のパターン。ファイルツリーを列挙せず、パターンと例を残す。

> 状態（2026-12-06 確認）: 段 1（spec 001）で足場を取り込み、段 2（spec 002、PR #10 でマージ済み）で
> `src/lib/ai/basics.ts` と `scripts/hello.ts` を足し、段 3（spec 003、PR #11 でマージ済み）で
> チャット画面とルートを足し、段 4（spec 004、PR #13 でマージ済み）で構造化出力の抽出関数とスクリプト、禁止 API の
> 走査テストを足し、段 5（spec 005、ツールと承認、PR #17 でマージ済み）でガード付きの
> エージェントとタスクのストア、承認の往復を持つ手動のスクリプト、エージェントの走査テストを足し、段 6（spec 006、プロバイダの
> 抽象化、PR #21 でマージ済み）でプロバイダとモデルの選択、起動時の検証、スクリプトの共通部分、環境変数・プロバイダ生成の走査テストを足し、段 7（spec 007、テストと簡易評価、PR #23 でマージ済み）で簡易評価のモジュールと
> スクリプト、子プロセスの遮断の補助、ゲートの値の検査を足し、段 8（spec 008、安全性と卒業）で
> `src/lib/ai/limits.ts`、`/api/chat` の 429 / 413 / 400 防御、段 4・5 入力上限、プロンプトインジェクション境界テスト、
> 卒業先リンクと `README.md` ロードマップ表を足した。下表を
> 実物と照合した。`src/app/` は `layout.tsx`、`page.tsx`（Server Component）、
> `chat.tsx`（`src/` で唯一の `"use client"`）、`globals.css`、`api/chat/route.ts`。`src/` の直下には `instrumentation.ts`
> （段 6）がある。`src/lib/ai/` は `model-allowlist.ts`、`basics.ts`、`ollama.ts`、`chat.ts`、`chat-request.ts`、`extract-task.ts`、
> `agent.ts`、`task-store.ts`、段 6 の `model.ts`、`model-startup.ts`、段 7 の評価の `eval-cases.ts`、`eval-score.ts`、`eval-run.ts`、
> 段 8 の `limits.ts` である。`scripts/` の実モデルを呼ぶスクリプトは `hello.ts`、`extract-task.ts`、`task-agent.ts`、段 7 の `eval.ts`（承認の往復を持つ
> `agent-session.ts`、評価の表示と終了コードを決める `eval-session.ts`、段 6 の共通部分 `model-choice.ts` はモデルを呼ばない）。この 4 本とチャットのルートは、モデルを `model.ts` から得る。

## Organization Pattern

**段（stage）単位の積み上げ。** 1 つの段は、互いに参照し合う 4 点で完成する（憲章 原則 2）。

```
docs/design/decisions.md               # 設計判断（段 5 の ADR 5-1〜5-12）
docs/stages/5-tools-and-approval.md    # 解説: 読む → 動かす → 改造する → テストで合格を確かめる
src/lib/ai/agent.ts                    # 実装（段が持つ責務の単一の置き場）
tests/unit/agent-approval.test.ts      # 合格判定テスト（解説から参照される）
```

アプリ自体は単一の Next.js App Router アプリ。AI 関連のロジックは `src/lib/ai/` に、UI と
ルートハンドラは `src/app/` に分ける。

## Directory Map (high level)

| Path | Holds |
|------|-------|
| `src/app/` | App Router のページとルートハンドラ（`layout.tsx`、`page.tsx`、チャット画面の `chat.tsx`、`globals.css`、`api/chat/route.ts`） |
| `src/instrumentation.ts` | 段 6。Next.js が Web サーバーの起動時に一度呼ぶ `register`。Node.js の実行環境（`NEXT_RUNTIME` が `nodejs`）のときだけ、`model-startup.ts` を分岐の中で動的に import して起動時の検証を呼ぶ。読む環境変数は `process.env.NEXT_RUNTIME` だけ |
| `src/lib/ai/` | LLM 呼び出し・構造化出力・エージェント・プロバイダ・上限などのサーバー側ロジック（`basics.ts`、`chat.ts`、`chat-request.ts`、`ollama.ts`、`model-allowlist.ts`、段 4 の構造化出力 `extract-task.ts`、段 5 のガード付きエージェント `agent.ts` とメモリのタスクストア `task-store.ts`、段 6 のプロバイダとモデルの選択 `model.ts`（`selectModel`、`selectModelFromEnv`、`ModelConfigError`）と、起動時の検証 `model-startup.ts`（`checkModelEnvAtStartup`）、段 7 の簡易評価 `eval-cases.ts`（評価ケースと `parseEvalSet`）・`eval-score.ts`（ルールでの採点）・`eval-run.ts`（`runEval`）、段 8 の単一上限定義・レート制限・本文読み取り `limits.ts` と、別サイトからの要求を断る `same-origin.ts`） |
| `tests/unit/` | Vitest。モックモデルでロジックを検証。段 4 のテストは 4 ファイル: `extract-task.test.ts`（抽出関数の振る舞い）、`extract-task-contract.test.ts`（import・型・`server-only`・`Output.object`・Ollama の設定の契約）、`extract-task-script.test.ts`（抽出スクリプトと `extract` タスクの静的な検査）、`forbidden-apis.test.ts`（禁止 API の走査）。段 5 のテストは 8 ファイル: `task-store.test.ts`（ストア単体）、`agent-approval.test.ts`（承認と再開）、`agent-stop.test.ts`（停止と上限）、`agent-contract.test.ts`（オプションの型・import・`server-only`・時計を読まないこと・エージェントの生成が 1 件であることの契約）、`agent-scans.test.ts`（エージェントの生成と文字列のコード評価の走査）、`agent-session.test.ts`（承認の往復を偽の依存で確かめる）、`agent-script.test.ts`（エージェントスクリプトと `agent` タスクの静的な検査）、`node-run-imports.test.ts`（Node が直接実行するコードの相対 import の `.ts`。段 5 の振り返りで足した）。段 6 の前に `review-size.test.ts`（`.sdd/reviews/*.md` の行数の上限。上限の導入前の全記録 8 件は名指しで除く）を足した。段 6 のテストは 4 ファイル: `model.test.ts`（選択の振る舞い、公式 URL への送り先、エラーが設定された値を持たないこと）、`model-contract.test.ts`（3 つの依存の宣言、`server-only`、モデル ID を書かないこと、環境変数・プロバイダの生成・`createOllamaModel` の呼び出しの走査、入口 4 件の import、`.env.example`）、`model-startup.test.ts`（起動時の検証と、不正な `AI_PROVIDER` の `next dev` が要求を受けずに終わること）、`model-choice.test.ts`（スクリプトの共通部分）。段 2〜5 のスクリプトとルートの契約テスト（`chat-contract.test.ts`、`hello-task.test.ts`、`extract-task-script.test.ts`、`agent-script.test.ts`）は、モデルを `model.ts` から得る形に合わせて直した |
| `tests/unit/`（段 7・8 の追加） | 段 7: 評価のテスト `eval-cases.test.ts`・`eval-score.test.ts`・`eval-run.test.ts`・`eval-session.test.ts`・`eval-script.test.ts`・`eval-contract.test.ts`、子プロセスの遮断のテスト `child-network-guard.test.ts`・`sandbox.test.ts`、ゲートの値と自己検査のテスト `gate-values.test.ts`・`gate-self-check.test.ts`。段 8: `limits.test.ts`・`chat-limits.test.ts`・`limits-contract.test.ts`・`prompt-injection.test.ts`・`graduation-links.test.ts`。モックだけのテストは `{ timeout: 1000 }` で 1 秒以内を強制する |
| `tests/unit/setup/` | Vitest の実行設定から読む部品: 未モック通信を失敗させるガード（`network-guard.ts`）、実行 0 件を失敗にするレポーター（`require-executed-tests.ts`）、`server-only` の代わりに読まれる空のモジュール（`server-only-stub.ts`） |
| `tests/unit/helpers/` | テスト間で共有する補助（段 7 で、`child-network-guard.mjs`（子プロセスに先読みさせ、接続の試みを標準エラーの 1 行に残す）と、`sandbox.ts` の `runScriptTask`・`runGuardedNode`（子にこのガードを付けて起動する）を足した。`sandbox.ts`: 一時 git リポジトリ、ツールの絶対パス解決、隔離した環境変数、子プロセスの実行。`repo-scan.ts`: 走査の補助で、ファイルの一覧・除外・行番号つきの検出・失敗の文を持ち、`forbidden-apis.test.ts`・`agent-scans.test.ts`・`agent-contract.test.ts` が使う。`agent-mock.ts`: エージェントのテスト用のモックモデルと、呼び出しを記録するストア。段 6 で足した 2 つ: `base-url-probe.ts` は `model.test.ts` の子プロセスで、クラウドのプロバイダのモデルを偽の `fetch` で 1 回呼び、リクエストの URL を JSON で出す（環境変数を自分では読まない）、`loopback-probe.mjs` は `model-startup.test.ts` の子プロセスで、`127.0.0.1` の空きポートを選ぶか、そのポートへ `GET /` を試して結果を JSON で出す。`sandbox.ts` には、子プロセスを非同期に起動してテストの終わりに必ず止める `startCommand` も足した） |
| `tests/e2e/` | Playwright。`/api/chat` を SSE モックして UI フローを検証。`test` / `expect` は外部通信を遮断する `fixtures.ts` から import し、`helpers/` に `/api/chat` のモック（`chat-mock.ts`）、`reporters/` に実行 0 件を失敗にするレポーターを置く |
| `tests/fixtures/` | テストが入力として使うファイル。`gate/` はゲートの自己検査（`gate-self-check.test.ts`、`network-guard.test.ts`）が入れ子の Vitest / Playwright で実行する fixture と専用設定で、通常の `mise run test` / `mise run e2e` の対象には含めない。`forbidden-apis/` は禁止 API の走査（`forbidden-apis.test.ts`）が検出を確かめる入力（`uses-forbidden-api.txt`。`.txt` なので Biome と `tsc` の対象外。走査テスト自身と並んで、禁止 API の名前を書いてよい置き場）。`agent-scans/` はエージェントの走査（`agent-scans.test.ts`）が検出を確かめる入力（`uses-forbidden-agent-code.txt`。同じく `.txt` で、エージェントの生成と文字列のコード評価のパターンを書いてよい置き場）。`model-scans/` は環境変数・プロバイダの生成・`createOllamaModel` の走査（`model-contract.test.ts`）が検出を確かめる入力（`uses-provider-and-env.txt`。同じく `.txt` で、これらの書き方を書いてよい置き場。テストは検出を行番号で固定するので、行を変えるときはテストの一覧と一緒に変える） |
| `scripts/` | 実行用の小さなスクリプトとリポジトリ検査（例: `check-model-ids.mjs`）。段 7 の `eval.ts` は `mise run eval` で評価を動かし、表示と終了コードは `eval-session.ts` が決める（モデルも環境変数も持たず、依存を引数で受け取る）。`hello.ts`・`extract-task.ts`・`task-agent.ts` は `AI_PROVIDER` / `AI_MODEL` が選ぶ実モデル（既定は Ollama）を呼ぶ手動の実行例で、それぞれ `mise run hello`・`mise run extract`・`mise run agent` からだけ動かし、`verify`・フック・CI は実行しない。`agent-session.ts` は `task-agent.ts` の承認の往復で、モデルも端末も持たずに依存を引数で受け取る（単体テストが偽の依存で動かす）。`model-choice.ts`（段 6）は 4 本のスクリプト（段 7 の `eval.ts` を含む）の共通部分で、`chooseModel`（`selectModelFromEnv` を引数で受け取り、モデルを呼ぶ前にプロバイダとモデル ID を表示する。不正な設定は固定の文を出して `null` を返す）と `connectionHelp`（失敗の後の案内をプロバイダごとに選ぶ）を持つ。環境変数は読まない。4 本の mise タスクは `.env.local` を `--env-file-if-exists` で読む |
| `docs/stages/` | 段ごとの解説（`1-dev-environment-and-gates.md`〜`8-safety-and-next-steps.md`） |
| `docs/design/` | 設計の背景: 設計判断（`decisions.md`）、依存の方針（`dependency-policy.md`）、教訓（`lessons.md`）。学習者は読まなくてよい |
| `specs/`（段のブランチだけ） | 作業中の段の spec・plan・tasks など。マージ前に要点を `docs/design/` へ移して消す（憲章 原則 2） |
| `.github/workflows/` | `ci.yml`（verify）、`security-daily.yml` |

ルート直下の設定ファイル（`mise.toml`、`package.json`、`pnpm-workspace.yaml`、`lefthook.yml`、
`biome.json`、`tsconfig.json`、各テストランナー設定）は版とゲートの正本。`.env.example` はモデルの設定の 5 つの変数名だけを持つ（値を書かない）。`playwright.config.ts` の `webServer.env` はその 5 つを空の文字列にして、学習者の環境が E2E の Web サーバーに届かないようにする。

## Single Points of Definition

規約を 1 か所に集約し、検査で守らせるもの。新しいコードはここを経由する。

| 概念 | 唯一の置き場 | 守らせる検査 |
|------|--------------|--------------|
| モデル ID | `src/lib/ai/model-allowlist.ts` | `check:model-ids`（テスト fixture は除く） |
| Ollama の接続先とモデルの生成 | `src/lib/ai/ollama.ts`（`OLLAMA_BASE_URL`、`OLLAMA_MODEL_ID`、`createOllamaModel`） | `tests/unit/chat-contract.test.ts` の走査（`createOpenAICompatible(` と `11434` は `src/`・`scripts/`・`tests/` のほかのファイルに現れない。テスト fixture は除く）。段 6 から、`createOllamaModel` を呼ぶのは `model.ts` だけで、`tests/unit/model-contract.test.ts` の走査が `src/` と `scripts/` で確かめる |
| 構造化出力の API | `generateText` + `Output.object`（`src/lib/ai/extract-task.ts`）。`generateObject` / `streamObject` は使わない | `tests/unit/forbidden-apis.test.ts` の走査（`src/`・`scripts/`・`tests/` の全ファイルから 2 つの名前を拒否する。`tests/fixtures/` は除く） |
| エージェント生成 | `src/lib/ai/agent.ts` の `createGuardedAgent`（`new ToolLoopAgent` は `agent.ts` の 1 か所だけ） | `tests/unit/agent-scans.test.ts` の走査（`new ToolLoopAgent` を `src/`・`scripts/`・`tests/` の全ファイルから、コメントを含めて、`agent.ts` 以外では拒否する。同じ走査が `eval(` と `new Function` も拒否する。走査テスト自身と `tests/fixtures/` は除く）と、`tests/unit/agent-contract.test.ts` の「`agent.ts` にちょうど 1 件」の検査 |
| プロバイダとモデルの選択、その環境変数 5 つ（`AI_PROVIDER`、`AI_MODEL`、3 つの API キー）の読み取り | `src/lib/ai/model.ts`（`selectModel`、`selectModelFromEnv`、`ModelConfigError`）。3 つのクラウドのプロバイダのパッケージを読み込み、`create*({ apiKey, baseURL })` を呼ぶのもここだけ | `tests/unit/model.test.ts`（選択・検証・エラー）、`tests/unit/model-contract.test.ts` の走査（`src/`・`scripts/` で環境オブジェクトに触れない。`instrumentation.ts` だけは `process.env.NEXT_RUNTIME` を読んでよい。`src/`・`scripts/`・`tests/` で 5 つの変数を名前で読まず、プロバイダの生成とパッケージの読み込みを書かない。入口 4 件が `selectModelFromEnv` を `model.ts` から import し `ollama.ts` を読み込まないこと。`model.ts` が `server-only` を持ち、モデル ID の文字列を書かず、`z.object` を 1 つだけ持つこと。テスト fixture は除く）と、`tests/unit/model-startup.test.ts`（起動時の検証） |
| 入力上限・レート・エージェント反復上限 | `src/lib/ai/limits.ts`（全 12 上限定数 + `CHAT_RATE_LIMIT_KEY`、`LimitConfigError`、`createRateLimiter`、`readBodyWithinLimit`） | `tests/unit/limits.test.ts`、`tests/unit/chat-limits.test.ts`（429 / 413 / 400 と拒否順・偽装耐性・非漏えい）、`tests/unit/limits-contract.test.ts`（`server-only`・環境変数とモデル ID 非参照・正の有限整数不変条件・`src/` と `scripts/` での重複宣言禁止の AST 走査） |

## Naming Conventions

- **spec**: `specs/<NNN>-<slug>/`（段のブランチだけに置く作業ファイル）。NNN は段番号（001〜008）、計画外の作業は 009 以降を順に使う。
- **解説**: `docs/stages/<n>-<slug>.md`。`n` は先頭ゼロなしの段番号、`slug` は spec と揃える。
- **ソース・テスト**: kebab-case のファイル名（`extract-task.ts`、`agent-approval.test.ts`）。
  テストは `<subject>.test.ts`。
- **シンボル**: 関数・変数は camelCase（`createGuardedAgent`）、型は PascalCase。
- **E2E タグ**: pre-push で走らせる 1〜2 本に `@smoke` を付ける。
- **言語**: spec・解説・steering の散文は日本語。コード・識別子・コメント・パス・コミットは英語。
  ルートの `AGENTS.md` は英語。

## Import / Dependency Rules

- `src/app/` は `src/lib/ai/` を呼んでよい。逆方向（`lib` → `app`）は持たない。
- `src/lib/ai/` のうち API キー参照や AI 呼び出しを含むモジュールは `server-only` を import し、
  クライアントコンポーネントから import しない。
- `"use client"` のコンポーネントは対話が必要な末端に置き、サーバー専用モジュールに依存しない
  （段 5 の時点でも `src/app/chat.tsx` だけが持つ）。
- LLM を呼ぶ関数はモデルを引数で受け取る。モジュール内でプロバイダを直接生成しない（`extract-task.ts` の `extractTask` と `agent.ts` の
  `createGuardedAgent` はモデルを引数で受け取る）。
- 入口（ルート `api/chat/route.ts` と `scripts/hello.ts`・`scripts/extract-task.ts`・`scripts/task-agent.ts`）は、モデルを `model.ts` の
  `selectModelFromEnv()` から得る。入口は `ollama.ts` もプロバイダのパッケージも import せず、環境変数を自分で読まない。`src/` と `scripts/` で
  `ollama.ts` を import するのは `model.ts` だけで、Ollama の接続先とモデルの生成は `ollama.ts` に残り、`model.ts` は `createOllamaModel(modelId)` を
  呼ぶだけ（`model.ts` が接続先を持たない）。3 つのクラウドのプロバイダのパッケージ（`@ai-sdk/openai`・`@ai-sdk/anthropic`・`@ai-sdk/google`）を
  読み込むのも `model.ts` だけで、`ollama.ts` が読み込むプロバイダのパッケージは `@ai-sdk/openai-compatible` だけ。
- 環境変数は `model.ts` の `selectModelFromEnv()` だけが `process.env` から読む。`instrumentation.ts` が読んでよいのは `process.env.NEXT_RUNTIME`
  だけで、`process.exit` を持つ `model-startup.ts` は Node.js の分岐の中で動的に import する。`model-startup.ts` は `model.ts` を import し、
  `scripts/model-choice.ts` は `model.ts` から `API_KEY_VARIABLES`・`ModelConfigError` と型を import する。`model.ts` を import するスクリプトは、
  Node の型の除去で動くよう `.ts` 拡張子と `import type` を守る。
- `limits.ts` は `server-only` のみを import し、モデル ID・環境変数・ネットワーク・ファイルシステム・AI SDK に触れない。`chat.ts`・`chat-request.ts`・`extract-task.ts`・`agent.ts`・`scripts/agent-session.ts` はすべて上限数値を `limits.ts` から参照する（`scripts/agent-session.ts` の実行時 import は `../src/lib/ai/limits.ts` のみ許可）。
- テストは実 LLM・実ネットワークに依存しない。

## Where Things Go

- 新しい段 → `docs/design/` の設計判断 + `docs/stages/<n>-<slug>.md` + `src/` の実装 + `tests/` の合格テスト（作業中は `specs/<NNN>-<slug>/` を使い、マージ前に消す）
- 新しい AI ロジック → `src/lib/ai/<concept>.ts`（責務ごとに 1 ファイル）
- 新しいルート / ページ → `src/app/`（ルートハンドラは境界で Zod 検証する）
- リポジトリ全体の規約検査（禁止 API・モデル ID の走査など）→ `scripts/` か `tests/unit/` の走査テスト
- テスト → `tests/unit/`（Vitest）または `tests/e2e/`（Playwright）。ソースの隣には置かない
- テストの共有補助 → `tests/unit/helpers/`。全テストに効く実行設定（ガード、レポーター）→ `tests/unit/setup/`。
  テストの入力にするだけのファイル → `tests/fixtures/`（`*.test.ts` / `*.spec.ts` の名前を付けない）
- 段の範囲外になった内容 → 実装せず、卒業先の該当モジュールへのリンクを解説に書く
