# 4-2 長時間実行ハーネス

- **フェーズ**: Phase 4 運用・品質編。IBM 成熟度モデルの Level 3（Agentic AI）を扱います。1 回の会話に収まらないタスクを、セッションをまたいで進めるハーネスを作ります
- **実装**: `packages/ai-core/src/harness/`、`packages/ai-core/src/sandbox/docker/`、`scripts/harness/run.ts`、`docker/harness/`

## 学習目標

このモジュールを終えると、次のことができます。

- Initializer と Worker の 2 層構成で、記憶を持たない次のセッションへ作業を引き継ぐ方法を説明できる。
- 「完了した」というエージェントの自己申告ではなく、ハーネス側の検証テストだけで `passes` を更新する理由と、その仕組みを示せる。
- ハーネスに Docker が必須である理由と、生成されたコードがどこで動き、ホストに何が書き込まれるかを説明できる。
- `mise run harness:build` と `mise run harness:run` を実行し、報告と書き出された git bundle を読める。
- 検証テストを根拠にする方法の限界（弱いテストは未完成の実装を通す）を説明できる。

## 主要トピック

扱う概念は次の 5 つです。

1. Initializer → Worker の 2 層構成
2. 検証に基づく `passes` の更新
3. 隔離と書き出し
4. Docker が必須であること
5. 停止、上限、報告

### Initializer → Worker の 2 層構成

長いタスクを 1 つの会話で進めると、コンテキストが尽きるか、作りかけのまま「完了しました」と言って終わります。ハーネスは、**交代勤務のエンジニア**のように扱います。前任者の記憶がない交代要員でも、ファイルを読めば続きができる状態を、システムの側で保ちます。

制御の流れはコードが決めます（`harness/run-harness.ts`）。何セッション動かすか、いつ終わるか、何をコンテナの外へ出すかを、モデルは決めません。

1. コンテナを作り、作業ディレクトリ `/work` に本体とは別の git リポジトリを作る。
2. **Initializer**（`harness/initializer.ts`）が、要件から次の 3 つを作る。
   - 機能リスト `feature_list.json`（全項目 `passes: false`）
   - 機能ごとの検証テスト `tests/<id>.test.mjs`
   - 進捗ログ `progress.md`
3. ホストが成果物を検査する。欠落、形式の違反、大きすぎるファイル、**実装前に成功するテスト**があれば、問題を伝えて 1 回だけ作り直させる。2 回目も使えなければ `initializer-failed` で終わる。
4. ホストの持つファイルを最初のコミットにする。
5. **Worker**（`harness/worker.ts`）のセッションを、未合格の機能がなくなるか、最大セッション数に達するまで繰り返す。
6. 終了前に検証をやり直し、git リポジトリを 1 つのファイルにして書き出す。

Worker の各セッションは、**新しいエージェントの run** です。前のセッションの会話は渡りません。引き継ぐのは次の 3 つだけです。

| 引き継ぐもの | 中身 | 要求に入れる上限 |
|---|---|---|
| 機能リスト | ホストが持つ正本 | 説明は 1 件あたり 500 文字 |
| 進捗ログ | ハーネスの記録（合格、退行、改ざん、次の候補、自動拒否）。最初のセッションには Initializer のメモも渡る | メモと記録のそれぞれ 8,000 文字 |
| git の履歴 | `git log --oneline` の直近 30 件 | 8,000 文字 |

長い文脈を要約して持ち越すのではなく、**短い文脈で作り直し、状態はファイルに置く**設計です（モジュール 4-1 の Compaction とは別の方法です）。

セッションの開始時には、合格済みの全機能の検証テストを先に実行します。失敗した機能は `passes` を `false` に戻し、進捗ログに退行として記録します。その後で、Worker は未合格の機能を**1 つだけ**実装します。合格にできる機能は 1 セッションに 1 つで、合格するとツールがすべて無効になり、セッションが終わります。

| 役割 | ツール |
|---|---|
| Initializer | `readFile`、`listFiles`、`writeFile`、`runCommand` |
| Worker | 上の 4 つと `markFeaturePassing` |

`runCommand` は、プログラム名と引数の配列を受け取り、シェルを通しません。

### 検証に基づく `passes` の更新

`passes` を `true` にする方法は、`markFeaturePassing` だけです（`harness/tools.ts`）。入力は機能の ID 1 つで、「テストに通った」という申告は受け取りません。ツールはハーネス側で次を行います。

1. ホストが持つ検証テストの正本を、コンテナへ書き戻す。
2. コンテナの中で `node --test tests/<id>.test.mjs` を実行する。
3. 終了コードが 0 で、時間切れでないときだけ、ホストの機能リストを更新してコミットする。失敗したら、何も更新せず、出力の末尾を Worker に返す。

Worker が合否を書き換える経路は、次のようにふさぎます。

- **機能リストの正本はホストが持ちます。** コンテナの `feature_list.json` は写しで、書き換えられても正本に戻し、改ざんとして進捗ログに残します。
- **`writeFile` は、Worker に `feature_list.json`、`tests/`、`.git/` を書かせません。**
- **`runCommand` を使えば書き換えられます。** そのため、検証の前に毎回テストの正本を書き戻し、弱めたテストで合否が決まらないようにします。
- **終了前にもう一度確かめます。** 書き出す bundle を別のコンテナで clone し、合格している機能を 1 つずつ別の clone で検証します。コミットに含まれないファイルに頼っていた機能は、未合格に戻します。セッションが残っていれば、続きを実行します。

保証の範囲は、**テストが終了コード 0 で終わった**ことまでです。テストは Initializer（モデル）が書きます。実装前に失敗することは確かめますが、機能の説明どおりに確かめているかは判定しません。弱いテストは、未完成の実装も合格にします。

### 隔離と書き出し

生成されたコードとテストは、すべてコンテナの中で実行します。ホストでは実行しません。コンテナは次の設定です（`sandbox/docker/workspace.ts`）。

- ネットワークなし。依存パッケージは追加できず、テストは `node:test` と `node:assert` で書きます
- ルートファイルシステムは読み取り専用。書けるのは `/work`（匿名ボリューム）と、実行できない `/tmp`
- root でないユーザー（10001）、capability はすべて削除、`no-new-privileges`
- メモリ 512 MiB、CPU 1、プロセス数 128

ハーネスがホストに書くのは、エクスポート先の **git bundle 1 つ**（`harness-<日時>.bundle`）だけです。エクスポート先は、次の場合に拒否します。

- 相対パス、`.` や `..` を含むパス
- 存在しないディレクトリ、ディレクトリでないもの、書き込めないもの
- パスのどこかにシンボリックリンクがある（macOS の `/tmp` はリンクなので使えません）
- このリポジトリの中（コマンドを実行した場所の git リポジトリを含む）

同じ名前のファイルがあれば、上書きしません。

### Docker が必須であること

ハーネスは、コンテナ実行環境がなければ起動しません（`sandbox/select-workspace.ts`）。条件は 2 つで、Docker の Engine に接続できることと、ハーネス用のイメージ（`agentic-ai-harness:local`）があることです。

**E2B だけでは、このモジュールは実行できません。** データ分析（モジュール 3-3）で使う E2B の提供者はコードの実行だけを持ち、ハーネスが要る「続けて使える作業ディレクトリと git」の実装がありません。`E2B_API_KEY` があっても、選択には使いません。

条件を満たさないときは、理由と次にすること（Docker の起動、または `mise run harness:build`）を表示して、終了コード 1 で終わります。コンテナは作りません。

イメージは**有無しか調べません**。`docker/harness/` を変えたら、`mise run harness:build` をやり直してください。やり直さないと、古いイメージのまま動きます。

### 停止、上限、報告

| 上限 | 既定 | 対象 |
|---|---|---|
| 最大セッション数（`--max-sessions`、`HARNESS_MAX_SESSIONS`） | 10 | Worker のセッションの総数（1 つずつ順に実行） |
| ステップ数（`AGENT_MAX_STEPS`） | 10 | Initializer と Worker の run ごと |
| 累積トークン（`AGENT_MAX_TOTAL_TOKENS`） | 50,000 | 同上 |
| 実行時間（`AGENT_MAX_DURATION_MS`） | 120,000 | 同上 |
| 検証テスト 1 件の時間（`HARNESS_VERIFY_TIMEOUT_MS`） | 60,000 | 検証ごと |
| 機能の数 | 50 | 機能リスト |
| 成果物の大きさ | 64 KiB | 機能リスト、テスト、進捗ログの各ファイル |
| 要件の長さ | 20,000 文字 | `--requirements` のファイル |

`runCommand` の時間の上限は 10 秒と `AGENT_TOOL_TIMEOUT_MS` の短いほうです。`markFeaturePassing` は、遅いテストの結果を捨てないように、ツールの時間の上限を検証の上限より長くします。

実行には承認する利用者がいないので、承認が必要な呼び出しは自動で拒否し、件数とツール名を報告します。

終了時の報告の `status` と終了コードは次のとおりです。

| `status` | 意味 | 終了コード |
|---|---|---|
| `all-passed` | すべての機能が合格した。書き出し済み | 0 |
| `max-sessions` | 上限に達した。未合格の機能を残して書き出し済み | 0 |
| `initializer-failed` | Initializer の成果物が使えなかった。書き出しなし | 1 |
| `sandbox-unavailable` | Docker かイメージがない | 1 |
| `aborted` | 利用者が中断した。書き出しなし | 130 |

ホストの記録どおりに書き出せなかったファイルがあるときは、`status` にかかわらず終了コード 1 です。**終了コード 0 は、全機能の合格を意味しません。** 「合格した機能」と「未合格の機能」の件数を読んでください。

## ハンズオン手順

各手順に、必要な実行モードと外部サービスを書きます。

### 手順 1: `mock` で制御の流れをテストで確かめる

- 実行モード: `mock`
- 外部サービス: なし

`mock` にはハーネス用のシナリオがないので、`harness:run` を `mock` で動かすことはできません。制御の流れは、コードを実行しない疑似ワークスペース（`sandbox/fake-workspace.ts`）と台本のモデルを使うテストで確かめます。

```text
mise run test
```

`packages/eval-suite/tests/regression/harness-control.test.ts` を読み、検証に失敗した機能の `passes` が変わらないこと、退行した機能が未合格に戻ることを、テストの名前と突き合わせます。

### 手順 2: ハーネス用のイメージを作る

- 実行モード: なし（モデルは呼びません）
- 外部サービス: Docker と、ベースイメージと git を取得するネットワーク

```text
mise run harness:build
```

`docker/harness/Dockerfile` から、Node.js と git だけを持つイメージを作ります。名前は `agentic-ai-harness:local` です。`HARNESS_IMAGE` で名前を変える場合は、シェルの環境変数で指定してください（`harness:build` は `.env.local` を読みません）。

### 手順 3: `local` のモデルでハーネスを実行する

- 実行モード: `local` または `live`
- 外部サービス: Docker、手順 2 のイメージ、`local` なら Ollama（`catalog: local.ollama.chat` のモデル）、`live` ならプロバイダの API キー

要件のファイルと、エクスポート先のディレクトリを、リポジトリの外に用意します。

```text
mkdir -p "$HOME/harness-lab/out"
cat > "$HOME/harness-lab/requirements.md" <<'EOF'
依存パッケージを使わずに、HTML の文字列を返す部品を Node.js の ES モジュールで作ってください。

- src/escape.mjs の escapeHtml(text) は、& < > " ' を HTML の文字参照に置き換える。
- src/button.mjs の renderButton({ label, disabled }) は、label をエスケープした button 要素を返す。disabled が true なら disabled 属性を付ける。
- src/list.mjs の renderList(items) は、各項目をエスケープした li を持つ ul を返す。items が空なら空の ul を返す。
EOF
mise run harness:run -- --requirements "$HOME/harness-lab/requirements.md" --export "$HOME/harness-lab/out" --max-sessions 3
```

**Rancher Desktop では、`harness:run` に `DOCKER_HOST` が要ります**（`harness:build` には要りません）。ソケットが `~/.rd/docker.sock` にあり、探索先（`DOCKER_HOST`、`~/.docker/run/docker.sock`、`/var/run/docker.sock` の順）に含まれないためです。

```text
DOCKER_HOST=unix://$HOME/.rd/docker.sock mise run harness:run -- --requirements "$HOME/harness-lab/requirements.md" --export "$HOME/harness-lab/out" --max-sessions 3
```

`.env.local` に書く場合は、`$HOME` が展開されないので、絶対パスで書きます。

実行中は、機能リストの作成、セッションの開始と終了（停止理由と合格にした機能）、退行、書き出し先が順に出ます。最後に、`status`、セッション数、合格と未合格の件数、自動拒否した呼び出しの数を報告します。

**小さいローカルモデルが、すべての機能を完成させるとは限りません。** 「確認できていないこと」の実測のとおり、1 件も合格しないことがあります。停止理由を見て、上限を引き上げるか、機能を小さくするか、`AI_RUN_MODE=live` を使います（`live` は API の費用がかかります）。

```text
AGENT_MAX_STEPS=15 AGENT_MAX_TOTAL_TOKENS=80000 AGENT_MAX_DURATION_MS=180000 \
  mise run harness:run -- --requirements "$HOME/harness-lab/requirements.md" --export "$HOME/harness-lab/out" --max-sessions 3
```

`AI_RECORD=1`（`mise run record` の録画の設定）が有効なときは、始める前に拒否します。録画したモデルの応答は、このリポジトリの中に書かれるためです。

### 手順 4: 中断と後片付けを確かめる

- 実行モード: `local` または `live`
- 外部サービス: 手順 3 と同じ

実行中に、端末で **Ctrl-C** を 1 回押します。コンテナを破棄してから、何も書き出さずに終了コード 130 で終わります。もう一度押すと、後片付けを待たずに終了するので、コンテナが残ることがあります。

- **シグナルは、端末の Ctrl-C（プロセスグループ）で送ります。** `harness:run` は mise の `raw` のタスクなので、mise のプロセスだけにシグナルを送っても止まりません。
- **SIGTERM では、コンテナが残ることがあります。** ハーネスが後片付けをするのは Ctrl-C（SIGINT）だけです。

残っていないかは、次で確かめます。

```text
docker ps --filter label=agentic-ai.sandbox=1
```

残っていたら `mise run sandbox:clean` で削除します。このタスクは、データ分析のサンドボックスのコンテナも削除するので、実行中の分析は途中で切れます。

### 手順 5: 書き出された結果を読む

- 実行モード: なし
- 外部サービス: なし（git）

```text
git clone "$HOME"/harness-lab/out/harness-*.bundle "$HOME/harness-lab/result"
git -C "$HOME/harness-lab/result" log --oneline
```

bundle が複数あるときは、ファイル名を 1 つ指定してください。`progress.md` でセッションごとの出来事を、`feature_list.json` で合否を確かめ、`src/` の実装が要件どおりかを自分で読みます。**書き出されたコードはモデルが生成したものです。ホストでは実行しないでください。** 動かして確かめるときは、ネットワークを切ったコンテナの中で実行します。

Docker がある環境では、コンテナの隔離のテストも実行できます（Rancher Desktop では同じく `DOCKER_HOST` を付けます）。

```text
mise run test:container
```

## 習熟度判定チェックリスト

自動テストの参照が付いた項目のうち、`*.container.test.ts` を指す項目は、**Docker やイメージがない環境ではスキップされます**。スキップは合格を意味しません。

- [ ] 全機能が合格するまでセッションを繰り返し、合格したら終わる <!-- test: packages/ai-core/src/harness/run-harness.test.ts#repeats sessions until every feature passes, and stops there -->
- [ ] 最大セッション数で止まり、残りを報告する <!-- test: packages/ai-core/src/harness/run-harness.test.ts#starts no more sessions than the limit and reports what is left -->
- [ ] Initializer が何と書いても、`passes` は `false` から始まる <!-- test: packages/ai-core/src/harness/initializer.test.ts#forces every passes to false, on the host and in the workspace copy -->
- [ ] 実装前に成功する検証テストは受け付けない <!-- test: packages/ai-core/src/harness/initializer.test.ts#refuses a test that already passes, and asks once more, naming only that test -->
- [ ] 検証に失敗したら `passes` は変わらず、失敗の出力が返る <!-- test: packages/eval-suite/tests/regression/harness-control.test.ts#keeps passes false and returns the failing output when the verification fails -->
- [ ] 検証が時間切れでも `passes` は変わらない <!-- test: packages/eval-suite/tests/regression/harness-control.test.ts#keeps passes false when the verification runs out of time -->
- [ ] 合否の更新は機能 ID だけを受け取り、エージェントの申告を根拠にしない <!-- test: packages/eval-suite/tests/regression/harness-control.test.ts#takes a feature ID only, not the agent's own verdict -->
- [ ] セッションの開始時に、テストが失敗する合格済みの機能を未合格に戻す <!-- test: packages/eval-suite/tests/regression/harness-control.test.ts#opens a passing feature again when its test fails, before the agent is asked -->
- [ ] Worker は機能リストに書き込めない <!-- test: packages/ai-core/src/harness/tools.test.ts#refuses the workers write to the feature list, with the reason, and writes nothing -->
- [ ] Worker は検証テストに書き込めない <!-- test: packages/ai-core/src/harness/tools.test.ts#refuses the workers write to tests/, whether to a new file or an existing one -->
- [ ] Worker が弱めたテストは、合否を決めない <!-- test: packages/ai-core/src/harness/verify.test.ts#runs the canonical bytes: a test the Worker weakened does not decide the verdict -->
- [ ] コミットに含まれない実装の機能は、合格に数えない <!-- test: packages/ai-core/src/harness/run-harness.test.ts#does not count a feature whose implementation was never committed -->
- [ ] エクスポート先のパスの途中のシンボリックリンクを拒否する <!-- test: packages/ai-core/src/harness/export.test.ts#refuses a symbolic link anywhere on the path, not only the last segment -->
- [ ] E2B のキーは、コンテナの代わりにならない <!-- test: packages/ai-core/src/sandbox/select-workspace.test.ts#says that an E2B key cannot stand in for the container -->
- [ ] Docker に接続できないときは、起動を案内して無効になる <!-- test: packages/ai-core/src/sandbox/select-workspace.test.ts#asks to start Docker when the Engine cannot be reached -->
- [ ] コンテナは、ネットワークなし、読み取り専用のルート、root でないユーザー、capability なしで作る <!-- test: packages/ai-core/src/sandbox/docker/workspace.test.ts#has no network, a read-only root, a numeric non-root user and every capability dropped -->
- [ ] （`container` 専用）コンテナの中から外へ接続できない <!-- test: packages/ai-core/src/sandbox/docker/workspace.container.test.ts#cannot reach the outside: no connection and no name lookup -->
- [ ] Ctrl-C で中断すると、コンテナを削除し、何も書き出さない <!-- test: scripts/harness/run.test.ts#aborts the run, removes the container and exports nothing -->
- [ ] 録画が有効なときは実行しない <!-- test: scripts/harness/run.test.ts#refuses to run while recording is on, which would write into this repository -->
- [ ] 自分の Docker の環境で `harness:run` を実行し、`status`、合格の件数、停止理由を記録する（手で確かめる）
- [ ] 書き出した bundle のテストが、機能の説明を十分に確かめているかを読んで評価する（手で確かめる）

## リファレンス実装とテストの所在

| 項目 | パス |
|---|---|
| 公開 API | `packages/ai-core/src/harness/index.ts`（`@platform/ai-core/harness`） |
| セッションの繰り返し、最後の検証、報告 | `packages/ai-core/src/harness/run-harness.ts` |
| Initializer と成果物の検査 | `packages/ai-core/src/harness/initializer.ts` |
| Worker のセッション | `packages/ai-core/src/harness/worker.ts` |
| ツール（`markFeaturePassing` を含む） | `packages/ai-core/src/harness/tools.ts` |
| 機能リストの正本 | `packages/ai-core/src/harness/feature-list.ts` |
| 検証テストの正本と実行 | `packages/ai-core/src/harness/verification-scripts.ts`、`verify.ts` |
| 進捗ログ | `packages/ai-core/src/harness/progress-log.ts` |
| システムプロンプト | `packages/ai-core/src/harness/prompts.ts` |
| 書き出し | `packages/ai-core/src/harness/export.ts` |
| ワークスペースのポート | `packages/ai-core/src/ports/workspace-sandbox.ts` |
| Docker の有無の判定 | `packages/ai-core/src/sandbox/select-workspace.ts` |
| Docker のワークスペース | `packages/ai-core/src/sandbox/docker/workspace.ts`、`local.ts` |
| 疑似ワークスペース | `packages/ai-core/src/sandbox/fake-workspace.ts` |
| イメージの定義 | `docker/harness/Dockerfile` |
| CLI | `scripts/harness/run.ts`、`mise.toml` の `harness:build`、`harness:run`、`sandbox:clean` |
| ユニットテスト（gate） | `packages/ai-core/src/harness/`、`packages/ai-core/src/sandbox/`、`scripts/harness/run.test.ts` |
| 回帰評価 | `packages/eval-suite/tests/regression/harness-control.test.ts` |
| コンテナのテスト | `packages/ai-core/src/sandbox/docker/workspace.container.test.ts` |
| `local` の評価 | `packages/eval-suite/tests/capability/harness.local.test.ts`（疑似ワークスペースを使い、コードは実行しない） |

## 本番ではどう作るか

本リポジトリの実装は学習用で、本番の判断と運用はハブ `vaz-agentic-ai-next` の手法ページにあります（文書の転載はしません。確認日 2026-12-27）。

- HE（ハーネスエンジニアリング）: [`harness-engineering.md`](https://github.com/Fukuchan77/vaz-agentic-ai-next/blob/main/docs/guide/harness-engineering.md)

本リポジトリのハーネスは、学習者のコンテナの中で完結し、成果をエクスポート先へ書き出すだけです。次は扱いません。

- セッションのスケジューリングと、ジョブの耐久実行の基盤
- 中断や失敗からの再開。機能リストと進捗ログの正本は実行中のプロセスが持ち、書き出しは最後の 1 回だけです
- 承認待ちの永続化、認証と RBAC、本番の監査ログの保管

## 確認できていないこと

`mise run gate` は `mock` で動き、Docker を使いません。gate が緑でも、実際のコンテナと実際のモデルでの動きは保証されません。

### 実測した結果（小さな観察）

2026-12-27 に、実際の Docker と `catalog: local.ollama.chat` のモデルで実行した記録です。少数回の観察で、手法やモデルの能力の根拠ではありません。

| 実行 | 上限 | 結果 |
|---|---|---|
| 1 | 8 ステップ、40,000 トークン、150 秒 | 約 183 秒で `initializer-failed`（終了コード 1） |
| 2 | 15 ステップ、80,000 トークン、180 秒 | 約 362 秒で終了コード 0。セッションは時間切れで、**合格した機能は 0 件**。書き出した bundle は clone できた |

同じ日に、Ctrl-C とプロセスグループへの SIGINT では終了コード 130 で終わり、コンテナとボリュームは残りませんでした。

この結果から、**小さいローカルモデルでタスクが完了するとは言えません**。実モデルで全機能が合格した記録はありません。

### 受け入れた制限

- **途中のモデルやワークスペースのエラーで、何も書き出さずに終わります。** 先に合格した機能の成果も失われます。
- **検証テストの質は判定しません。** 実装前に失敗することと、終了コードが 0 であることだけを確かめます。
- **SIGTERM や強制終了では、コンテナが残ることがあります。** `docker ps` で確かめてください。
- **依存パッケージが要るタスクは扱えません。** コンテナにはネットワークがなく、Node.js と git だけがあります。
- **コンテナはホストのカーネルを共有します。** カーネルやコンテナランタイムの脆弱性による脱出は、この設定では防げません。

## 元教材との対照表

| 元教材（Python / LangChain / LangGraph）の対応箇所 | TypeScript / AI SDK 版での置き換え | 移植で諦めたもの |
|---|---|---|
| Agentic AI Development Guide モジュール4（Initializer と Coding Agent の 2 層ハーネス） | `runHarness`、`runInitializer`、`runWorkerSession`（`createGuardedAgent` の run を、コードの繰り返しで起動） | LangGraph の checkpointer による中断と再開、ジョブの耐久実行 |
| Coding Agent がテストの合格後に `passes` を更新する | `markFeaturePassing`（ハーネスが検証テストを実行） | Worker が自分で合否を書き込む手軽さ |
| 仕様の細かい要件への分解 | Initializer の機能リスト（1〜50 件） | 200 項目以上への分解（数は定めない） |

## 移植時の変更点

[changes-from-drafts.md](../../specs/curriculum/changes-from-drafts.md) に記録された変更と、実装時に確定したことです。採用したモデルはモデル ID ではなくカタログへの参照で示します（用途 `chat`。`local` なら `catalog: local.ollama.chat`）。

- **合否は Worker の自己申告にしません。** 更新は、ハーネス側で検証テストを実行する専用ツールに限り、Worker は機能リストを書き換えられません。作業はコンテナ内の別のリポジトリで行います。
- **機能の数は定めません。** 全項目を `passes: false` で始めることだけを要件にします。
- **サンドボックスは E2B ではなく Docker に限ります。** 続けて使う作業ディレクトリと git が要るためです。
- **検証は 2 段です。** セッションの中の検証に加え、書き出す前に bundle の clone で検証します。
- **作業の成果は git bundle 1 つで書き出します。** ホストに書く場所を 1 ファイルに限れるためです。

## 完成時点のタグ

- **タグ**: `module/4-2`
- **含まれるもの**: `harness/`、Docker と疑似のワークスペース、`docker/harness/`、`harness:build` と `harness:run`、回帰テスト、コンテナのテスト、この解説
- **含まれないもの**: 画面と E2E テスト、中断からの再開、E2B での実行、実モデルでタスクが完了することの保証
