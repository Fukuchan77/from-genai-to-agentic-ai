# 段 6: プロバイダ抽象化

この段では、モデルを得る場所を 1 つにまとめる `src/lib/ai/model.ts` を読み、環境変数だけでプロバイダとモデルを切り替え、
わざと不正な値を書いて起動時の拒否を確かめる。学ぶのは、`AI_PROVIDER` による 4 つのプロバイダ（OpenAI、Anthropic、Google、
Ollama）の切り替え、モデル allowlist、環境変数を Zod で 1 回だけ検証すること、API キーをサーバー側だけで読むこと。設計の背景（読まなくてもよい）は[設計判断の段 6](../design/decisions.md#段-6-プロバイダ抽象化)にある。

段 6 の合格条件は、モックと偽のキーで次の 2 つを検証できること。ネットワークも本物の API キーも Ollama も要らない。

1. 環境変数だけで切り替わる: `AI_PROVIDER` と `AI_MODEL`（と、クラウドのプロバイダならその API キー）を変えるだけで、
   コードを変えずに、選んだプロバイダとモデルのモデルオブジェクトが得られる。何も書かなければ、段 2〜5 までと同じに Ollama で動く。
2. 不正な値は起動時に Zod で拒否される: 未知のプロバイダ、選んだプロバイダの allowlist にないモデル、クラウドのプロバイダの
   空のキーは、モデルを呼ぶ前に、変数の名前だけを示して止まる。Web サーバーは要求を受け付ける前に終わり、手動スクリプトは
   モデルを呼ばずに終わる。

## 読む

読むのは `src/lib/ai/model.ts` を中心に、次の 6 つ。

| ファイル | 何が書いてあるか |
| --- | --- |
| [src/lib/ai/model.ts](../../src/lib/ai/model.ts) | この段の本体。プロバイダとモデルを選ぶ唯一の場所。`selectModel(read)`、環境変数を読む薄い入口 `selectModelFromEnv()`、設定エラー `ModelConfigError`、5 つの変数の名前 `MODEL_ENV_NAMES`、キーの変数の表 `API_KEY_VARIABLES`、送り先の表 `PROVIDER_BASE_URLS` |
| [src/lib/ai/model-allowlist.ts](../../src/lib/ai/model-allowlist.ts) | 段 1 のもの。`PROVIDERS` と `MODEL_ALLOWLIST`。モデル ID を書いてよい唯一の場所 |
| [src/lib/ai/ollama.ts](../../src/lib/ai/ollama.ts) | 段 3 のもの。Ollama の接続先と、モデルを作る `createOllamaModel`。段 6 からは `model.ts` だけが呼ぶ |
| [src/instrumentation.ts](../../src/instrumentation.ts)、[src/lib/ai/model-startup.ts](../../src/lib/ai/model-startup.ts) | Web サーバーの起動時の検査。`register` が `checkModelEnvAtStartup` を呼ぶ |
| [scripts/model-choice.ts](../../scripts/model-choice.ts) | 手動スクリプトに共通の `chooseModel`（モデルを得て、使うプロバイダとモデル ID を表示する）と `connectionHelp`（失敗の案内を、プロバイダに合わせて選ぶ） |
| [.env.example](../../.env.example) | 読まれる 5 つの変数の名前と説明。値は置かない |

```text
入口 ── モデルを得る ──▶ model.ts の selectModelFromEnv() ──▶ 検証（Zod）──┬─ 不正 ──▶ ModelConfigError（変数の名前だけを持つ）
                                                                          └─ 通った ─┬─ ollama ─────────────▶ createOllamaModel(modelId)  [ollama.ts]
                                                                                     └─ openai / anthropic / google ──▶ create*({ apiKey, baseURL })
                                                                                            │
                                                                                            ▼
                                       SelectedModel { provider, modelId, model } ──▶ callModel / streamChat / extractTask / createGuardedAgent
入口は 4 つ:
  チャットのルート（route.ts）   要求ごとに selectModelFromEnv() を呼ぶ。起動時には instrumentation.ts の register が 1 回検証する
  手動スクリプト 3 本            selectModelFromEnv を chooseModel の select に渡す（hello.ts、extract-task.ts、task-agent.ts）
環境変数の出どころ: シェルと .env.local（サーバー側だけ。両方にあればシェルの値が勝つ）
```

次の表は、段 6 の読みどころが、`model.ts` のどこに当たるかを示す。

| 学ぶこと | どこを読むか | 要点 |
| --- | --- | --- |
| モデルの注入 | `SelectedModel`、`buildModel`、`selectModelFromEnv` | 段 2〜5 の関数は、モデルを引数で受け取る。モデルの出どころだけが変わり、関数は変わらない |
| allowlist | `MODEL_ENV_SCHEMA` の `superRefine`、`allowedModelId` | 選べるモデルは、選んだプロバイダの allowlist の中だけ。未指定なら先頭の 1 件 |
| 境界で 1 回の検証 | `MODEL_ENV_SCHEMA`、`toConfigError`、`ModelConfigError` | 環境変数は外から来る値。Zod のスキーマ 1 つで検証し、通った値だけを使う |
| キーをサーバー側だけで読む | `import "server-only"`、`API_KEY_VARIABLES`、`selectModel` が読む変数、`selectModelFromEnv` | キーを読むのは `model.ts` だけで、選んだクラウドのプロバイダの 1 つだけ。キーは戻り値にもエラーにも入らない |
| 送り先を固定する | `PROVIDER_BASE_URLS` | `create*` に `baseURL` を明示して、環境の `*_BASE_URL` にキーの送り先を変えさせない |
| 起動時の拒否 | `register`、`checkModelEnvAtStartup`、`chooseModel` | Web サーバーは `register` で 1 回、手動スクリプトはモデルを呼ぶ前に検証する |

### モデルを引数で注入しているので、段 2〜5 の関数は変わらない

段 2 の `callModel`、段 3 の `streamChat`、段 4 の `extractTask`、段 5 の `createGuardedAgent` は、どれもモデルオブジェクト
（`ModelObject`）を引数で受け取る。関数の中でモデルを作らないので、モデルがどのプロバイダのものかを知らない。段 6 で足したのは、
モデルを作って渡す側の 1 か所（`model.ts`）だけで、この 4 つの関数は変えていない。

`selectModel` は `SelectedModel`（`provider`、`modelId`、`model` の 3 つ）を返す。チャットのルートと手動スクリプト 3 本の
4 つの入口は、どれも `selectModelFromEnv()` からモデルを得て、段 2〜5 の関数に渡す。入口がほかの方法でモデルを作ると、切り替えの
手段が 2 つになるので、[tests/unit/model-contract.test.ts](../../tests/unit/model-contract.test.ts) が、入口は `model.ts` から
得ること、`createOllamaModel` は `model.ts` からだけ呼ばれることを走査で確かめる。

### allowlist で選べるモデルを限る理由

`AI_MODEL` を自由な文字列にすると、綴りの誤りや、プロバイダに存在しない ID、確認していない ID が、そのまま API に届く。
モデル ID の定義も散らばる。そこで、選べるモデルを `model-allowlist.ts` の `MODEL_ALLOWLIST` の中に限る。

- `MODEL_ENV_SCHEMA` の `superRefine` は、`AI_MODEL` が空でないとき、**選んだプロバイダの** allowlist のどれかと完全に一致する
  ことを求める。別のプロバイダの allowlist にある ID も受け付けない。
- `AI_MODEL` が空なら、選んだプロバイダの allowlist の先頭の 1 件が既定になる（`allowedModelId`）。`AI_PROVIDER` も空なら
  `ollama` である。`.env.example` をそのまま写した空の値で動くのは、このためである。
- `model.ts` はモデル ID の文字列を 1 つも書かない。ID は `MODEL_ALLOWLIST` から取る。この解説にも書かない。ID を見るには
  `model-allowlist.ts` を開く。
- allowlist に ID を足すのは、段 1 の手順（公式の文書で確かめてから）で、別に行う。段 6 の範囲ではない。

### 境界で一度だけ Zod で検証する理由

環境変数は、コードの外から来る値である。タスクの入力（段 4・5）や HTTP の本文（段 3）と同じに、境界で 1 回だけ検証し、
その内側では型を信頼する。

- 検証は `MODEL_ENV_SCHEMA`（`z.object` 1 つと `superRefine`）だけが行う。空の文字列は未設定と同じに扱う（`unsetWhenEmpty`）。
  それ以外の値は、前後の空白を取らず、大文字・小文字も区別して、完全に一致するものだけを受け付ける。`Anthropic` は `anthropic` と
  違う値として拒否される。
- 検証を通った値は、allowlist からの探索で `AllowedModelId<P>` の型に絞る。型アサーションは使わない。
- プロバイダが不正なら、モデルとキーは調べない（プロバイダが決まらないと検証できないため）。モデルとキーがどちらも不正なら、
  両方を 1 つのエラーで示す。学習者が 1 回で直せるようにするためである。
- エラー `ModelConfigError` は、不正だった変数の名前（`variables`）と、受け付ける値（`accepted`）だけを持つ。渡された値も API キーも
  持たず、`cause` も持たない。Zod のエラーをそのまま持たせると、値の扱いが Zod の側に左右されるので、`toConfigError` が不正だった
  変数の名前だけを取り出し、Zod のエラーは捨てる。`instanceof ModelConfigError` で、段 2 の `CallFailedError` などと見分けられる。
- キーの検査は、空でないことだけである。形式（接頭辞や長さ）は見ない。キーが正しいかどうかは、モデルを呼んだときに段 2 の
  `CallFailedError` として分かる。

### API キーをサーバー側だけで読む理由

キーがブラウザに届くと、誰でも読める。そこで、キーを読む場所を `model.ts` の 1 か所に閉じ、サーバー側だけに置く。

- `model.ts` は `import "server-only"` を持つ。クライアントのコンポーネントが読み込むとビルドが失敗する。`"use client"` は
  `src/app/chat.tsx` だけで、`chat.tsx` は `model.ts` を import しない。
- `selectModel(read)` は、`AI_PROVIDER` と `AI_MODEL` を読み、`AI_PROVIDER` が `openai`・`anthropic`・`google` のどれかと完全に
  一致するときだけ、`API_KEY_VARIABLES` の対応する変数を 1 つ読む。`ollama` と未設定では、キーの変数を 1 つも読まない。
  選ばなかったプロバイダのキーは、設定されていても読まない。
- `process.env` を読むのは `selectModelFromEnv` だけである（`(name) => process.env[name]`）。テストは `read` の偽物で値を渡すので、
  プロセスの環境変数を書き換えない。`model-contract.test.ts` の走査が、5 つの変数をほかのファイルが読んでいないこと、
  プロバイダのモデルの生成が `model.ts` の外に無いことを確かめる。
- キーは `SelectedModel` にも、`ModelConfigError` にも、スクリプトの表示にも入らない。スクリプトは、使うプロバイダとモデル ID（どちらも
  allowlist の値）だけを表示する。`.env.example` は変数の名前と説明だけで、値を置かない。

### `baseURL` を明示する理由

OpenAI と Anthropic のパッケージは、`baseURL` を渡さないと、環境変数 `OPENAI_BASE_URL`・`ANTHROPIC_BASE_URL` を読み、あればそこへ
リクエストを送る。学習者の環境にその変数があると、キーの送り先が公式の URL から変わってしまう。そこで `model.ts` は、3 つのクラウドの
プロバイダの `create*` に `{ apiKey, baseURL }` を渡し、`baseURL` には `PROVIDER_BASE_URLS` の公式の URL を明示する。明示した値が
あると、パッケージは環境変数を読まない。パッケージの既定のインスタンス（`openai(...)` のような書き方）は、キーを読む場所が
`model.ts` の外（パッケージ）になるので、使わない（[設計判断 6-1](../design/decisions.md#段-6-プロバイダ抽象化)）。

Ollama の接続先は、段 3 から変わらず `ollama.ts` の固定値である。環境変数から読まない（段 3 の 7.3）。

### 起動時の拒否と、変えたら再起動すること

- **Web サーバー**: Next.js は、サーバーの実体が起動するときに `register`（`src/instrumentation.ts`）を 1 回呼び、それが終わってから
  要求を受け付ける（`node_modules/next/dist/docs/app/guides/instrumentation.md`）。`register` は、Node.js のランタイムのときだけ
  `model-startup.ts` を読み込み、`checkModelEnvAtStartup` が `selectModelFromEnv()` を呼ぶ。`ModelConfigError` なら、変数の名前と
  受け付ける値だけの固定の文を標準エラーに出して、終了コード 1 で終わる。値が正しければ何も出さない。
- **手動スクリプト**: 各スクリプトが `selectModelFromEnv` を `chooseModel` の `select` に渡し、`chooseModel` がモデルを呼ぶ前にそれを呼ぶ。`ModelConfigError` なら同じ文を標準エラーに
  出して `null` を返し、スクリプトは終了コード 1 で終わる。通れば `provider:` と `model:` の 2 行を表示してから、段 2・4・5 の関数に
  モデルを渡す。
- **チャットのルートは、要求ごとに `selectModelFromEnv()` を呼ぶ**。モデルを記憶しない。起動時の検査が 1 回だけなのは、サーバーの
  起動時である。`next dev` は `.env.local` の変更を読み直すので、サーバーを動かしたまま `.env.local` を書き換えて不正な値にすると、
  次の要求は 500 になる（変数の名前だけで、値は出ない）。**環境変数を変えたら、サーバーを止めて `mise run dev` をやり直す**。
  手動スクリプトは、1 回の実行で 1 回だけ選ぶ。実行のたびに読み直される。
- **`.env.local` の読み込み**: 手動スクリプトの mise のタスクは、`node --env-file-if-exists=.env.local` で `.env.local` を読む。
  シェルに同じ変数があれば、シェルの値が勝つ（`next dev` と同じ規則）。`.env.local` が無いと、Node が標準エラーに
  `.env.local not found. Continuing without it.` の 1 行を出して、そのまま続ける。エラーではない。`.env.example` を `.env.local` に
  写すと、この行は出なくなる。

### プロバイダによって、対応する機能が違いうる

プロバイダを替えても、`generateText` や `streamText` の呼び方は同じである。ただし、段 4 の構造化出力（`Output.object`）や、
段 5 のツール呼び出しにどこまで対応するかは、プロバイダとモデルによって違いうる。段 6 は、どのプロバイダでも同じに動くことを
保証しない。合否を決めるテストはモックで書いてあるので、プロバイダの違いは合否に影響しない。違いを知りたいときは、次を見る。

- インストール済みの AI SDK の同梱の文書（`node_modules/ai/docs/`）: プロバイダとモデルごとの対応は
  `02-foundations/02-providers-and-models.mdx` の「Model Capabilities」の表（Object Generation、Tool Usage の列）。ツールの
  `strict` は、対応しないプロバイダでは無視される（`03-ai-sdk-core/15-tools-and-tool-calling.mdx` の「Strict Mode」）。構造化出力は
  `03-ai-sdk-core/10-generating-structured-data.mdx`、プロバイダ固有の設定は `02-foundations/06-provider-options.mdx`。
- AI SDK の公式のプロバイダのページ:
  [OpenAI](https://ai-sdk.dev/providers/ai-sdk-providers/openai)、
  [Anthropic](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic)、
  [Google](https://ai-sdk.dev/providers/ai-sdk-providers/google)。
- 卒業先の [from-genai-to-agentic-ai](https://github.com/Fukuchan77/from-genai-to-agentic-ai) の該当モジュール。この解説は、その本文を
  写さない。

Ollama では、段 4 のとおり `createOllamaModel` が `supportsStructuredOutputs: true` を渡して、構造化出力のスキーマを届けている。
クラウドの 3 つのパッケージには、この設定を足していない。

## 動かす

### 既定: 何も書かずに Ollama で動かす

API キーも課金も要らない。段 2〜5 で Ollama を使っていれば、何も変えずに、同じに動く。`AI_PROVIDER` と `AI_MODEL` が空（未設定）なら、
プロバイダは `ollama`、モデルは allowlist の `ollama` の先頭の 1 件になる。

1. [Ollama](https://ollama.com/) を導入して起動する。アプリを開くか、`ollama serve` を実行する。段 2〜5 で済んでいれば省略してよい。
2. モデルを取得する。`ollama pull` に渡すモデル ID は、[src/lib/ai/model-allowlist.ts](../../src/lib/ai/model-allowlist.ts) の
   `ollama` の項目を見る。未取得のまま次の手順を実行すると、正確な `ollama pull` のコマンドが表示される。
3. `mise run hello` を実行する。

成功すると、次の 5 行が表示されて終了コード 0 で終わる。先頭の 2 行は、モデルを呼ぶ前に表示される（`provider:` の行は段 6 で
加わった）。

```text
provider: ollama
model: <allowlist のモデル ID>
reply: <応答のテキスト>
inputTokens: <入力のトークン数>
outputTokens: <出力のトークン数>
```

`.env.local` を作っていないと、標準エラーに `.env.local not found. Continuing without it.` と出る（「読む」のとおり、
エラーではない）。`mise run extract`、`mise run agent`、`mise run dev`（チャット）も、同じ既定で動く。

### 任意: API キーを持つ学習者だけ、クラウドのプロバイダに切り替える

この手順は、OpenAI・Anthropic・Google のどれかの API キーを持っている学習者だけが行う。キーが無くても、段 6 の合格は確かめられる
（「テストで合格を確かめる」）。クラウドへの呼び出しは、API の利用料金がかかりうる。`mise run verify`、Git フック、CI は、
クラウドを呼ばない。

1. `.env.example` を `.env.local` に写す（`.env.local` は Git が無視するファイルで、コミットされない）。

   ```bash
   cp .env.example .env.local
   ```

2. `.env.local` を編集する。使うプロバイダの行だけを書く。次は Anthropic を使う例で、`<your-api-key>` の部分を自分のキーに置き換える。
   - `AI_PROVIDER=anthropic`
   - `AI_MODEL=` は空のままにすると、そのプロバイダの allowlist の先頭の 1 件になる。別のモデルを使うときは、
     [src/lib/ai/model-allowlist.ts](../../src/lib/ai/model-allowlist.ts) の `anthropic` の項目にある ID から選んで書く。
   - `ANTHROPIC_API_KEY=<your-api-key>`

   OpenAI なら `AI_PROVIDER=openai` と `OPENAI_API_KEY`、Google なら `AI_PROVIDER=google` と `GOOGLE_GENERATIVE_AI_API_KEY` を書く。
   選ばなかったプロバイダのキーは、書いても読まれない。キーを、リポジトリ、会話、ログのどこにも貼らない。
3. `mise run hello` を実行する。先頭の 2 行が `provider: anthropic` と `model: <選んだモデル ID>` に変わる。続けて `mise run extract` と
   `mise run agent` も、同じ `.env.local` で、選んだプロバイダのモデルで動く。
4. チャット画面も切り替えるには、`mise run dev` を止めて、もう一度 `mise run dev` を実行する（「読む」の、変えたら再起動すること）。

クラウドのプロバイダで接続に失敗したときは、Ollama の案内（起動や `ollama pull`）は出ない。キーが拒否されたとき（HTTP 401・403）は
`<プロバイダ> refused the API key. Check <キーの変数の名前> in .env.local.` と、変数の名前だけを示す。キーの値は、どこにも表示されない。

動作を確かめたら、`.env.local` を消すか、`AI_PROVIDER` の行を空に戻す。Ollama で動く既定の状態に戻る。

## 改造する

`.env.local` に、わざと不正な値を書いて、起動時の拒否を確かめる。確かめたら、`.env.local` を消すか元に戻す（Git が無視する
ファイルなので、`git status` には出ない。戻し忘れに注意する）。どの課題も、モデルは一度も呼ばれず、キーは要らない。拒否の文には、
不正だった変数の名前と、受け付ける値だけが出る。書いた値は出ない。

### 課題 1: 未知のプロバイダを書く

`.env.local` に `AI_PROVIDER=Anthropic`（大文字で始まる）と書いて、`mise run hello` を実行する。`anthropic` ではないので、
拒否される。

```text
Invalid model settings (the values you set are not shown):
- AI_PROVIDER: must be one of openai, anthropic, google, ollama
See .env.example and docs/stages/6-provider-abstraction.md.
```

`echo $?` は `1` になる。モデルは呼ばれず、`provider:` の行も出ない。`mise run dev` でも同じ文が標準エラーに出て、サーバーは要求を
受け付けずに終わる。`AI_PROVIDER=ANTHROPIC` と全部大文字にしても、`AI_PROVIDER=other` のような未知の名前でも、拒否される。

### 課題 2: ほかのプロバイダのモデルを書く

`.env.local` に `AI_PROVIDER=ollama` と書き、`AI_MODEL` には、[src/lib/ai/model-allowlist.ts](../../src/lib/ai/model-allowlist.ts) の
`ollama` 以外のプロバイダの項目から、ID を 1 つ写して書く。`mise run hello` を実行する。

```text
Invalid model settings (the values you set are not shown):
- AI_MODEL: must be one of <ollama の allowlist の ID>
See .env.example and docs/stages/6-provider-abstraction.md.
```

そのモデルは別のプロバイダのものなので、選んだプロバイダの allowlist に無く、拒否される。文に出る ID は、書いた値ではなく、選んだ
プロバイダの allowlist の値である。`AI_PROVIDER` も不正（たとえば `AI_PROVIDER=other`）にすると、文に出るのは `AI_PROVIDER` だけ
になる。プロバイダが決まらないと、モデルを検証できないからである。

### 課題 3: クラウドのプロバイダで、キーを空にする

`.env.local` に `AI_PROVIDER=openai` と書き、`OPENAI_API_KEY=` は空のままにして、`mise run hello` を実行する。

```text
Invalid model settings (the values you set are not shown):
- OPENAI_API_KEY: must not be empty
See .env.example and docs/stages/6-provider-abstraction.md.
```

続けて、課題 2 のように、`AI_MODEL` に OpenAI 以外のプロバイダのモデルの ID も書く。モデルとキーがどちらも不正なので、1 つの文に
両方の変数の名前が並ぶ（`AI_MODEL` の行、`OPENAI_API_KEY` の行の順）。`AI_PROVIDER=ollama` に戻すと、キーが空でも拒否されない。
Ollama はキーを要らず、読みもしない。

### 課題 4: allowlist の検査を壊して、テストが守っていることを見る

[src/lib/ai/model.ts](../../src/lib/ai/model.ts) の `MODEL_ENV_SCHEMA` の `superRefine` で、`AI_MODEL` を allowlist と照らす
`if` の条件を、常に偽にする（条件の先頭に `false &&` を足す）。保存して
`pnpm exec vitest run tests/unit/model.test.ts` を実行する。別のプロバイダのモデルを拒否するはずのテスト
（`rejects a model of another provider for ...`）、モデルとキーを 1 つのエラーで示すテスト、エラーが値を含まないことを調べるテストが
落ちる。テストが「選んだプロバイダの allowlist の外のモデルは拒否する」という決まりを守っていることが分かる。確かめたら、
元に戻す（`git diff` が空になればよい）。

## テストで合格を確かめる

合格条件ごとに、判定するテストを示す。どれもモックと偽のキー（`changeme`）を使うので、ネットワークも本物の API キーも Ollama も
要らない。テストは、プロセスの環境変数を読まず、書き換えない。値は `read` の偽物か、子プロセスの環境で渡す。

| 合格条件 | 判定するテスト | 実行 | 見ているもの |
| --- | --- | --- | --- |
| 環境変数だけで切り替わる | [tests/unit/model.test.ts](../../tests/unit/model.test.ts) | `pnpm exec vitest run tests/unit/model.test.ts` | 4 つのプロバイダのそれぞれで、値だけを変えて `selectModel` を呼ぶと、選んだプロバイダとモデル ID のモデルが返る。未設定と空の文字列は、`ollama` と先頭のモデルになる。キーは、選んだクラウドのプロバイダの 1 つだけを読み、`ollama` では 1 つも読まない。リクエストは公式の URL へ向かい、環境の `*_BASE_URL` に左右されない。モデルの生成はネットワークに触れない |
| 不正な値を Zod で拒否する | 同上（`rejections`、`the error text`、`the error carries no value it was given`） | 同上 | 大文字・小文字の違い、前後の空白、別のプロバイダのモデル、空のキーが `ModelConfigError` になる。2 つ以上が不正なときの変数の並び。エラーのメッセージ、原因、列挙できるすべてのプロパティに、渡した値もキーも無い。`CallFailedError` と見分けられる |
| 不正な値で、Web サーバーが起動時に止まる | [tests/unit/model-startup.test.ts](../../tests/unit/model-startup.test.ts) | `pnpm exec vitest run tests/unit/model-startup.test.ts` | `checkModelEnvAtStartup` が、偽の依存で、設定エラーを固定の文と終了コード 1 にし、それ以外のエラーはそのまま投げ、正しい値では何も出さない。実際に `next dev` を子プロセスで、不正な `AI_PROVIDER` で起動すると、30 秒以内に 0 でない終了コードで終わり、文に変数の名前があり、値は無く、その間に `GET /` が一度も成功しない。実行中は `mise run dev` を止めておく |
| 不正な値で、手動スクリプトがモデルを呼ばずに止まる | [tests/unit/model-choice.test.ts](../../tests/unit/model-choice.test.ts) | `pnpm exec vitest run tests/unit/model-choice.test.ts` | `chooseModel` が、偽の依存で、正しい値ではプロバイダとモデル ID を表示し（キーは表示しない）、不正な値では固定の文だけを出して `null` を返す。`connectionHelp` が、Ollama には起動と `ollama pull` の案内を出し、クラウドには出さない。`hello.ts` を子プロセスで不正な値のまま起動すると、5 秒以内に終了コード 1 で終わる |
| プロバイダの選択が 1 か所にある、キーがサーバー側だけにある | [tests/unit/model-contract.test.ts](../../tests/unit/model-contract.test.ts) | `pnpm exec vitest run tests/unit/model-contract.test.ts` | `model.ts` が `server-only` を読み、モデル ID の文字列を持たず、スキーマが 1 つ。5 つの変数の読み取りと、プロバイダのモデルの生成が `model.ts` の外に無い。4 つの入口が `selectModelFromEnv` を import し、`ollama.ts` を読み込まない。3 つのプロバイダのパッケージが exact の版で宣言されている。`.env.example` が 5 つの名前だけを持つ |
| チャットのルート | [tests/unit/chat-contract.test.ts](../../tests/unit/chat-contract.test.ts) | `pnpm exec vitest run tests/unit/chat-contract.test.ts` | ルートが `handleChatRequest` と `selectModelFromEnv` だけを import し、本体が 1 文で、環境変数を読まない（要求の本文からプロバイダやモデルを受け取らない）。Ollama の接続先の定義は `ollama.ts` だけにある |
| `mise run verify` が学習者の環境に左右されない | [tests/unit/repo-policy.test.ts](../../tests/unit/repo-policy.test.ts) | `pnpm exec vitest run tests/unit/repo-policy.test.ts` | `playwright.config.ts` の `webServer.env` が 5 つの変数を空の文字列にしていることを、設定を読んで確かめる（子プロセスは動かさない） |

モデル ID が `model-allowlist.ts` のほかに無いことは、`mise run check:model-ids` が調べる。この解説にもモデル ID は書けない。
このコマンドは `docs/` も読む。

実行は次のとおり。

```bash
mise run test                 # 単体テスト
mise run check:model-ids      # モデル ID が allowlist のほかに無い
mise run verify               # lint、型、モデル ID、秘密値、単体テスト、E2E smoke を順に実行
```

クラウドのプロバイダと Ollama への実際の呼び出しは、自動テストを持たない。上の「動かす」で自分で確かめる。

## この段で扱わないこと

次の話題は、この段では扱わない。

- Ollama の接続先を環境変数で変えること: 接続先は `ollama.ts` の固定値のまま（段 3 の 7.3）。
- チャット画面でプロバイダやモデルを表示・選択すること、要求ごとに切り替えること: 選択はサーバーの環境変数だけで決まり、
  要求の本文では変わらない。
- プロバイダのフォールバック（1 つが失敗したら別のプロバイダへ）、コストの比較、プロバイダ固有の設定（推論の強さ、キャッシュなど）:
  AI SDK の同梱の文書（`node_modules/ai/docs/`）と、卒業先の
  [from-genai-to-agentic-ai](https://github.com/Fukuchan77/from-genai-to-agentic-ai) の該当モジュールを見る。
- 入力の上限とレート制限: 段 8。[README の全 8 段のロードマップ](../../README.md#全-8-段のロードマップ)の表を見る。
