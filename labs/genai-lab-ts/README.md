# genai-lab-ts
Experimental Generative AI app lab built with Next.js, React, TypeScript, Vercel AI SDK, Zod, Node, and DevSecOps Git hooks.

生成 AI のスキルを 1 段ずつ積み上げる、初学者向けのハンズオンラボ。1 つの Next.js アプリの上で、LLM の呼び出しから
承認つきのツール呼び出しまでを順に作る。すべてのテストは API キーとネットワークなしで、決定論的に通る。

## 学習マップ(このラボの位置)

初学者はこのラボから始めるのがよい。前提は Node と mise だけで、API キーもネットワークも要らない。

| 順 | 場所 | 内容 |
| --- | --- | --- |
| 前提(任意) | [security/](../../security/README.md) | セキュリティの基礎。段 8 を読む前に目を通すと理解が深まる |
| 1 | **このラボ**(`labs/genai-lab-ts`) | 8 段のハンズオン |
| 2 | [from-genai-to-agentic-ai](https://github.com/Fukuchan77/from-genai-to-agentic-ai) | 19 モジュールの学習パス(RAG・ワークフロー・エージェント・評価) |
| 3 | [vaz-agentic-ai-next](https://github.com/Fukuchan77/vaz-agentic-ai-next) | 本番の判断(ADR)・防御・運用のリファレンス |

## 全 8 段のロードマップ

段ごとの解説は [docs/stages/](docs/stages/) にある。1 段ずつ「読む → 動かす → 改造する → テストで合格を確かめる」の順で進める。

| 段 | テーマ | 主な学び | 解説 |
| --- | --- | --- | --- |
| 段 1 | 開発環境とゲート | mise・lockfile・Biome・型・モデル ID・秘密値・オフライン `verify` | [docs/stages/1-dev-environment-and-gates.md](docs/stages/1-dev-environment-and-gates.md) |
| 段 2 | LLM 呼び出しの基礎 | `generateText`・モデル注入・設定 5 種・使用量・失敗の正規化 | [docs/stages/2-llm-call-basics.md](docs/stages/2-llm-call-basics.md) |
| 段 3 | ストリーミング UI | `streamText`・`useChat`・厳格 Zod 検証・停止と再生成・E2E モック | [docs/stages/3-streaming-ui.md](docs/stages/3-streaming-ui.md) |
| 段 4 | 構造化出力 | `Output.object`・Zod スキーマ・型推論・失敗理由と非漏えい | [docs/stages/4-structured-output.md](docs/stages/4-structured-output.md) |
| 段 5 | ツールと承認 | `ToolLoopAgent`・`toolApproval` による承認待ち・停止条件 3 種 | [docs/stages/5-tools-and-approval.md](docs/stages/5-tools-and-approval.md) |
| 段 6 | プロバイダ抽象化 | `AI_PROVIDER` / `AI_MODEL`・allowlist・起動時設定検証・既定はローカル Ollama | [docs/stages/6-provider-abstraction.md](docs/stages/6-provider-abstraction.md) |
| 段 7 | テストと簡易評価 | モックモデル・3 層ネットワーク遮断・ルール採点・分岐カバレッジと時間上限 | [docs/stages/7-testing-and-simple-evals.md](docs/stages/7-testing-and-simple-evals.md) |
| 段 8 | 安全性と卒業 | 単一の上限定義・429 / 413 / 400 境界防御・構造的プロンプトインジェクション防御・卒業先案内 | [docs/stages/8-safety-and-next-steps.md](docs/stages/8-safety-and-next-steps.md) |

### 段ごとの完成時点のコード

`main` は全 8 段を終えた状態である。ある段を終えた時点のコードを見たいときは、段ごとのタグ `stage-1`〜`stage-8` を使う。

```bash
git fetch --tags
git switch --detach stage-3   # 段 3 を終えた時点のコード（読むだけなら、これで十分）
git switch main               # 最新に戻る
```

タグは、その段のマージ後の振り返りまでを含む時点を指す。後の段で直した点（たとえば段 8 で足した上限やオリジンの検査）は、前の段のタグには入っていない。解説の文章も、その時点のものである。最新の解説は `main` で読む。`stage-1`〜`stage-7` のタグには、当時の開発用の作業ファイル（`specs/` と `.sdd/reviews/` など）も含まれるが、学習には要らない。

全 8 段を終えた次のステップ（RAG・ワークフローパターン・マルチエージェント・MCP・長時間実行ハーネス・本格的な Agent Evals）は、卒業先リポジトリ [from-genai-to-agentic-ai](https://github.com/Fukuchan77/from-genai-to-agentic-ai) へ進む。対応モジュールの一覧は [段 8 の解説](docs/stages/8-safety-and-next-steps.md) にある。

## セットアップ

ツールの版は [mise](https://mise.jdx.dev/) で固定している。Node・pnpm・lefthook・gitleaks・osv-scanner を個別に
入れる必要はない。版の正本は `mise.toml` と `package.json`、`pnpm-lock.yaml` で、文書に書く版番号は確認日つきの
参考値に過ぎない（例: 2026-11-25 時点の既定レーンは Node 26 LTS）。

### 1. mise をシェルで有効にする

```bash
# zsh の例。bash なら zsh を bash に置き換える
echo 'eval "$(mise activate zsh)"' >> ~/.zshrc
exec zsh
```

### 2. ツールと依存を入れ、フックを登録する

```bash
git clone https://github.com/Fukuchan77/from-genai-to-agentic-ai.git
cd from-genai-to-agentic-ai/labs/genai-lab-ts
mise trust && mise install   # mise.toml を信頼し、固定した版のツールを入れる
mise run setup               # lockfile どおりの依存、テスト用ブラウザ（Chromium と WebKit）、Git フックの登録
```

`mise run setup` は `pnpm install --frozen-lockfile`、`pnpm exec playwright install chromium webkit`、`lefthook install`
を順に実行する。

from-genai の中で使うときの Git フックは、ルートの `.githooks/` である([labs/README.md](../README.md))。`lefthook install` は使わない。
以下の lefthook の説明は、ラボを単独で取り出して使う場合のものである。

### 3. ゲートを通す

```bash
mise run verify
```

lint・整形・型・モデル ID・秘密値・単体テスト・E2E smoke をまとめて検査する。ネットワークは要らない。

### 注意: mise を有効にしていない Git クライアントではフックが失敗する

Git フック（lefthook）は、mise が管理するツールを `PATH` から呼ぶ。mise を有効にしていないシェルや、
mise を読み込まない GUI の Git クライアントから commit・push すると、ツールが見つからずにフックが**失敗する**
（素通りはしない）。そのときは mise を有効にしたターミナルから操作する。

## コマンド

| 目的 | コマンド |
| --- | --- |
| ゲート一式（オフライン）: lint、整形、型、モデル ID、秘密値の履歴、単体テスト、E2E smoke | `mise run verify`（別名 `mise run gate`） |
| 依存の脆弱性検査（ネットワークが必要）: osv-scanner、`pnpm audit` | `mise run security` |
| lint と整形の検査だけ | `mise run check` |
| 型検査だけ | `mise run typecheck` |
| 単体テスト（`src/lib` の分岐カバレッジも測り、しきい値を下回ると失敗する） | `mise run test` |
| E2E smoke（全体が時間の上限を超えると失敗する） | `mise run e2e` |
| E2E の全 spec（`@smoke` 以外も）。CI の `verify` ジョブが実行する。`verify` とフックには含まれない | `mise run e2e:all` |
| 本番ビルド（`next build`）。CI の `verify` ジョブが `e2e:all` の後に実行する。`verify` とフックには含まれない | `mise run build` |
| モデル ID の直書きの検査 | `mise run check:model-ids` |
| 秘密値の検査（`HEAD` から到達できる履歴） | `mise run check:secrets` |
| 更新候補の一覧（何も書き換えない） | `mise run outdated` |
| 使っている版の表示（記録用。合否はない） | `mise run runtime` |
| `AI_PROVIDER` / `AI_MODEL` で選んだモデル（既定は Ollama）を 1 回呼び、プロバイダとモデル ID、応答、usage を表示する。`.env.local` があれば読む（既定では Ollama が、クラウドのプロバイダではその API キーが要る。`verify` には含まれない） | `mise run hello` |
| `AI_PROVIDER` / `AI_MODEL` で選んだモデル（既定は Ollama）に、1 つの文から 1 件のタスクを取り出させ、タスクと usage を表示する。`.env.local` があれば読む（既定では Ollama が、クラウドのプロバイダではその API キーが要る。`verify` には含まれない） | `mise run extract` |
| `AI_PROVIDER` / `AI_MODEL` で選んだモデル（既定は Ollama）に、メモリ上のタスク一覧を操作させ、書き込み（追加・削除）の前に、端末では y/n で承認を尋ね、標準入力が端末でなければ尋ねずにすべて拒否する。`.env.local` があれば読む（既定では Ollama が、クラウドのプロバイダではその API キーが要る。`verify` には含まれない） | `mise run agent` |
| `AI_PROVIDER` / `AI_MODEL` で選んだモデル（既定は Ollama）を、コミット済みの評価ケースで採点し、ケースごとの結果と合格率を表示する。合格率が低くても終了コードは 0。`.env.local` があれば読む（既定では Ollama が、クラウドのプロバイダではその API キーが要る。`verify` には含まれない） | `mise run eval` |
| 開発サーバーを起動する（http://127.0.0.1:3000。このコンピューターからだけ開ける）。チャットのルートは `AI_PROVIDER` / `AI_MODEL` で選んだモデル（既定は Ollama）を呼び、設定が不正なら起動時に終了する。`verify` には含まれない | `mise run dev` |
| 単体テストを 1 ファイルだけ | `pnpm exec vitest run tests/unit/<subject>.test.ts` |

- `verify` はオフラインで決定論的な検査だけを持つ。ネットワークが必要な検査は `security` に分けてある。
  CI の必須ジョブは `verify`、`security`、`e2e:all`、`build` を順に実行する。手元では、pre-commit が lint・型・モデル ID・
  staged の秘密値を、pre-push が `security` と単体テスト・E2E smoke を実行する（下の「Git フック」）。
- `mise run outdated` の後半の `pnpm outdated` は、更新候補があると **exit 1** になる。これは「候補がある」という
  答えであり、故障ではない。

## Git フック

| フック | 実行するもの |
| --- | --- |
| pre-commit（並列） | gitleaks（staged の変更）、Biome（staged のファイル）、型検査、モデル ID の検査 |
| commit-msg | Conventional Commits の形式の検査 |
| pre-push（順に。最初の失敗で止まる） | osv-scanner、`pnpm audit`、単体テスト、E2E smoke |

## 先行機能（Node 27 など）を試すには

このリポジトリは stable の版に固定した学習用で、学習の道筋は [docs/stages/](docs/stages/) の 1 本だけである。
Node 27 alpha や TypeScript の先行版のような「まだ stable でないもの」の検証は、検証用リポジトリの
[next-agentic-stack](https://github.com/Fukuchan77/next-agentic-stack) が担う。結果は同リポジトリの `docs/beta-lane/` に日付ごとに記録される。
stable になったものは、このリポジトリの版の更新（下の「依存の更新」）で取り込み、段の解説に反映する。

## 依存の更新

- 依存とツールは、公開から 24 時間以上たった版に exact で固定する。
- Dependabot は npm と GitHub Actions の更新を週 1 回提案する。version updates には 1 日の cooldown がかかる。
- Dependabot の **security updates は cooldown の対象外**で、公開から 24 時間未満の修正版の PR が来ることがある。
  その PR は、修正版の公開から 24 時間たってからマージする。

## リポジトリの読み方

学習者が読むのは次の 3 つである。

- [docs/stages/](docs/stages/): 段ごとの解説。ここから始める。
- [src/](src/) と [tests/](tests/): 解説が案内するコードとテスト。
- [docs/design/](docs/design/): 設計の背景（何を選び、なぜそうしたか）。気になったときだけ読めばよい。

次は開発の作法を決める文書で、学習には要らない。

- [AGENTS.md](AGENTS.md): コーディングエージェント向けの作業規則
- [.sdd/](.sdd/): 開発の原則（憲章）と規約（steering）
