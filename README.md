# From GenAI to Agentic AI

> **3 つの部分、最初に打つコマンドは 1 つ。**
> `mise install && mise run setup:all && mise run gate:all` で、学習パス本体（ルート）・前段ラボ（`labs/genai-lab-ts`）・
> セキュリティ補講（`security/`）の検査が順に通ります（`setup:all` が 3 つの依存をまとめて入れます）。
>
> | 部分 | 場所 | 役割 | 個別に動かす |
> |---|---|---|---|
> | 学習パス（本体） | ルート（`apps/`・`packages/`・`docs/`） | 19 モジュールを順に進める | `mise run gate` |
> | 前段ハンズオン | [`labs/genai-lab-ts`](labs/genai-lab-ts/README.md) | 1 アプリで 8 段、初学者向け | `mise run gate:lab` |
> | セキュリティ補講 | [`security/`](security/README.md) | 開発基盤とエージェントの安全 | `mise run gate:security` |

本番品質のAIエージェントをTypeScriptとWeb標準スタックで設計・構築・評価するための、
日本語エンジニアリングガイドとリファレンス実装です。

## 現在の状態

2026-12-28 時点で、Phase 1〜4(モジュール 1-0〜4-5、マイルストーン M1〜M4)の解説とリファレンス実装がそろっています
(1-0 と 4-5 は解説のみ)。モジュール 4-1〜4-4 の完成時点のタグは、まだ付けていません。
pnpm workspaces + Turborepo のモノレポで、`apps/web`、`packages/ai-core`、`packages/eval-suite` があります。

## 学習の始め方

1. [docs/README.md](docs/README.md) で読み方と実行モード(`mock` / `local` / `live`)を確認します。
2. [docs/modules/index.md](docs/modules/index.md) で19 モジュールの一覧と完成時点のタグを確認し、
   [1-0 導入](docs/modules/1-0-intro.md) から順に進めます。
3. 全体像と学習設計は [specs/curriculum/README.md](specs/curriculum/README.md) にあります。

前提: Node(`mise install` が用意)。`mock` モードはキー・ネットワーク・Docker が不要で、
`local` は Ollama、`live` は商用プロバイダの API キー、RAG(Phase 2 以降)は Postgres(Docker Compose)が必要です。
長時間実行ハーネス(4-2)は、Docker とハーネス用のイメージ(`mise run harness:build`)がなければ動きません。

確定済みの要件・設計・カリキュラムは次を参照してください。

- `specs/`: 進行中の作業記録と、完了した記録の読み方（[specs/README.md](specs/README.md)）
- `specs/curriculum/`: 4フェーズ・19モジュールのカリキュラム
- `.sdd/memory/constitution.md`: 変更できない開発原則

## 関連リポジトリとの役割分担

2026-10-03 に、Agentic AI 系リポジトリの役割を次のように定めました。本リポジトリは
**入門から本番品質までを順に学ぶ学習パス**です。

| リポジトリ | 役割 | 読者が得るもの |
|---|---|---|
| 本リポジトリ | 学習パス。19 モジュールを順に進める。リファレンス実装は教材用に最小限 | 概念の理解と、自分で組めるようになる手順 |
| [`vaz-agentic-ai-next`](https://github.com/Fukuchan77/vaz-agentic-ai-next) | 本番の統合ハブ（Next.js + AI SDK と FastAPI + Pydantic AI のモノレポ）。`docs/guide/` は 8 手法（PE / CE / LE / HE / AE / AO / MCP / EV）別の本番エンジニアリング・リファレンス | 本番で使う判断（ADR）・防御・運用の実例 |
| [`labs/genai-lab-ts`](labs/genai-lab-ts/README.md)(旧 `genai-lab-ts` リポジトリ。2026-12-13 に履歴ごと統合) | 本リポジトリの**前段**。1 つの Next.js アプリで LLM 呼び出しから承認つきツール呼び出しまでを 8 段で学ぶ、初学者向けハンズオン | まず手を動かして基礎をつかむ。終えたら本リポジトリへ進む |
| [`security/`](security/README.md)(旧 `secure-dev-roadmap` リポジトリ。2026-12-13 に履歴ごと統合) | セキュリティ基礎の学習ロードマップ。本リポジトリの `specs/curriculum/security.md`(セキュリティ補講)の元ネタ | 開発基盤とエージェントのセキュリティを体系的に学ぶ |
| [`next-agentic-stack`](https://github.com/Fukuchan77/next-agentic-stack) / [`pydantic-ai-sandbox`](https://github.com/Fukuchan77/pydantic-ai-sandbox) | TypeScript / Python のベータ検証レーン | 次の版で何が変わるか |

運用ルール:

- **相互リンクで済ませ、本文を複製しない。** 各モジュールの解説は、該当する手法のハブ側ページへ
  「本番ではどう作るか」としてリンクします。ハブの `docs/guide/` は、手法ごとに本リポジトリの該当
  モジュールへ「学習パス」としてリンクします。対応表は
  [`specs/curriculum/README.md`](specs/curriculum/README.md#本番実装との対応) にあります。
- **教材コードを第 3 の本番実装にしない。** `@platform/ai-core` は学ぶための最小構成です。
  本番の機能（認証・RBAC、耐久ワークフロー、承認の永続化など）が要るモジュールでは、簡略版であることを
  明示し、ハブの実装へリンクします。
- **UI 部品の標準は shadcn/ui + Tailwind CSS**（ハブの ADR-0008）で、本リポジトリの `apps/web` と同じです。

## セットアップ

```bash
mise install
mise run setup
cp .env.example .env.local
mise run gate
```

`.env.example`には変数名だけを収録しています。APIキーなしでも品質ゲートを`mock`モードで
実行できます。`mise run gate`は、Biomeのlint・format、モデルID検査、リポジトリ規則、型検査、
単体テスト（`mock`モード）、`check:cli-start`（`context:compact`と`harness:run`の起動検査）、`docs:check`（モジュール解説の検査）を順に実行します。Postgresが必要な
`test:db`やOllamaが必要な`test:local`、E2Eの`test:e2e`は`gate`に含まれません。

`mise run setup`はpre-commitフック（`.githooks/pre-commit`）を有効にします。フックは
`pnpm`と`gitleaks`をPATHから呼ぶため、miseを有効にしたシェル（`mise activate`）から
commitしてください。miseを有効にしていないGitクライアントでは、フックがコマンドを
見つけられずにcommitを拒否します。フックのBiomeとgitleaksはステージ済みの内容を検査しますが、
モデルID検査（`mise run check:model-ids`）は作業ツリー全体を走査します。ステージしていない
修正で違反が隠れることがあるため、commit前に`mise run gate`も実行してください。

`.env.local`（リポジトリのルート）は、`mise run dev`・`mise run record`（Nodeの`--env-file-if-exists`で
読み込んでから`next dev`を起動する。Next.js自身は`apps/web`の中のenvファイルしか読まない）と
`mise run services:*`（Composeへ`--env-file .env.local`として渡す）、`seed:samples`・`context:compact`・`harness:run`・`eval:*`が読みます。シェルで設定済みの変数は
ファイルの値より優先されます。`mise run dev`では、Next.jsと違い値の中の`${VAR}`は展開されません。ファイルがなければComposeは`compose.yaml`の既定値で起動します。既定の秘密値は
ローカル専用なので、共有環境では`.env.local`に独自の値を設定してください。

## ネットワーク公開について

Webアプリには認証がありません。`mise run dev`と`next start`は`127.0.0.1`だけで待ち受け、`/api/*`は`apps/web/proxy.ts`が
`Host`（`localhost`・`127.0.0.1`・`[::1]`）と、書き込み系の`Origin`/`Sec-Fetch-Site`を検査します
（DNS rebindingとクロスサイトのPOSTを遮断するため）。同じLANの別の端末からも使いたい場合だけ、
`.env.local`の`ALLOWED_HOSTS`に端末が使う名前（例: `my-mac.local`）を書いて`mise run dev:lan`を使ってください。
`dev:lan`はLANの誰からでも、あなたのAPIキーとワークスペースのファイルに触れられる状態にします。

## 主なコマンド

```bash
mise tasks              # 利用可能なタスクを表示
mise run gate           # 学習パス本体（このリポジトリのルート）の品質ゲート
mise run gate:all       # ルート gate に加え、labs/ と security/ のゲートも実行する
mise run dev            # Webアプリ（next dev）をルートの.env.local付きで起動（127.0.0.1のみで待ち受け）
mise run dev:lan        # 全インターフェースで待ち受ける（LANに公開。認証なし。ALLOWED_HOSTSが必要）
mise run lint:fix       # Biomeによるformat/lint修正
mise run typecheck      # Turborepo経由の型検査
mise run test           # mockモードのテスト
mise run test:local     # Ollamaを使う比較・品質テスト
mise run services:up    # Postgres・Langfuseサービス（Docker Compose）
mise run context:compact -- --log <file.json> --memory short-term   # 会話ログのCompaction（4-1）
mise run harness:run -- --requirements <file> --export <dir>   # 長時間実行ハーネス（4-2。Dockerが必要。<dir>はリポジトリの外にある既存ディレクトリの絶対パス）
mise run eval:capability  # 実モデルでの能力評価（4-3。gateとCIには含まれない）
```

ツールは直接実行せず、原則として`mise run <task>`から起動します。

## トラブルシュート

### Rancher Desktopでinit SQLがマウントされない

Rancher Desktopは既定でホームディレクトリと`/Volumes`だけをVMへ共有します。リポジトリを
`/Users/Shared`などに置いている場合、Postgresのinit SQLが見えず、`vector`拡張とLangfuse用DBが
作成されません。`~/Library/Application Support/rancher-desktop/lima/_config/override.yaml`に
次を追加し、Rancher Desktopを再起動してください。

```yaml
mounts:
  - location: "/Users/Shared"
    writable: true
```

確認:

```bash
docker run --rm \
  --mount type=bind,source="$PWD/infra/postgres/init",target=/mnt,readonly \
  pgvector/pgvector:pg17 ls -l /mnt/01-extensions.sql
```

## 実行モード

- `mock`: 決定論的なテスト専用モード。ネットワークへフォールバックしません。
- `local`: Ollamaを使うハンズオンの既定モードです。
- `live`: 設定済みの商用プロバイダを使用します。

## ライセンス

[MIT](LICENSE)
