# 段 7: テストと簡易評価

この段では、これまでの段で使ってきたテストの作りを読み直し、同じ文を何度でも採点できる「簡易評価」を足す。学ぶのは、モックモデルで
LLM を使うコードをテストすること、E2E でチャットの返答をモックすること、ネットワークを遮断する 3 つの層、ルールで採点する評価、
そしてその評価の限界である。設計の背景（読まなくてもよい）は[設計判断の段 7](../design/decisions.md#段-7-テストと簡易評価)にある。

段 7 の合格条件は、API キーもネットワークも Ollama も使わずに、次の 3 つを検証できること。

1. 評価の流れがモックモデルで通る: 評価ケースの検査、1 件ずつの実行、ルールでの採点、合格率の計算が、固定の返答を返すモックモデルで
   毎回同じ結果になる。
2. ゲートが落ちるべきときに落ちる: 分岐カバレッジがしきい値を下回る変更と、E2E 全体が時間の上限を超える変更で、`mise run verify` が
   失敗する。実行したテストが 0 件のときも失敗する。
3. テストはネットワークに出ない: ユニットテスト、E2E、子プロセスの 3 つの層のどれでも、外への接続の試みが失敗として見つかる。

## 読む

読むのは、評価の本体 5 ファイル（モジュール 3 つと手動スクリプト 2 つ）と、テストの作りを支える 4 か所である。

| ファイル | 何が書いてあるか |
| --- | --- |
| [src/lib/ai/eval-cases.ts](../../src/lib/ai/eval-cases.ts) | 評価ケースの形（Zod）、検査する `parseEvalSet`、コミット済みのケース `EVAL_CASES`。ケースの型は `unknown` で、検査を通さないと使えない |
| [src/lib/ai/eval-score.ts](../../src/lib/ai/eval-score.ts) | ルールで採点する `scoreTask`。3 つのルール（`priority-match`、`due-date-match`、`title-words`）だけを持つ純粋な関数 |
| [src/lib/ai/eval-run.ts](../../src/lib/ai/eval-run.ts) | `runEval`。ケースを 1 件ずつ、集合の順に `extractTask`（段 4）へ通して採点し、合格率と使用量を返す |
| [scripts/eval.ts](../../scripts/eval.ts)、[scripts/eval-session.ts](../../scripts/eval-session.ts) | 手動スクリプト。`eval-session.ts` が表示と終了コードを決め、`eval.ts` は本物の部品をつなぐだけ |

### モックモデルでテストする

LLM を呼ぶ関数は、モデルを引数で受け取る（段 2 から変わらない）。そのためテストは、固定の返答を返す `MockLanguageModelV4`
（`ai/test`）を渡せる。ネットワークも API キーも要らず、返答が毎回同じなので、結果も毎回同じになる。読む例は 2 つ。

- [tests/unit/extract-task.test.ts](../../tests/unit/extract-task.test.ts): 段 4 の `extractTask` を、返答の JSON を変えながら確かめる。
- [tests/unit/eval-run.test.ts](../../tests/unit/eval-run.test.ts): 評価の 1 回の実行を、ケースごとに決めた返答のモックで確かめる。

モックは、本物のモデルが返さない形の返答（JSON でない文字列、スキーマに合わない値）も返せる。本物のモデルでは再現しにくい失敗を、
いつでも同じに作れることが、モックを使う理由である。

### E2E で返答をモックする 2 つの手段

E2E は、本物のチャットのルートも本物のモデルも呼ばない。`/api/chat` の返答を UI メッセージストリームとして作り、
[tests/e2e/helpers/chat-mock.ts](../../tests/e2e/helpers/chat-mock.ts) の 2 つの手段のどちらかで返す。

| 手段 | 使いどころ |
| --- | --- |
| `routeChat` | 返答を 1 回で返す。完成した返答、失敗の状態コード、接続の拒否を試すとき。`page.route` で答える |
| `installStreamingChat` | 返答を少しずつ返す。「返答の途中で停止を押すと、その後の文字が出ない」のように、時間の順序を試すとき。ページを読み込む前に `fetch` を包む（`route.fulfill` は本文を一度に返すので、この用途には使えない） |

使い分けの基準は、テストが返答の「途中の状態」を見たいかどうかである。

### ネットワークの遮断は 3 層ある

「外に出ない」ことは、テストを書く人の注意に頼らず、仕組みで確かめる。層ごとに、守る場所が違う。

| 層 | 仕組み | 見つけ方 |
| --- | --- | --- |
| ユニットテスト | [tests/unit/setup/network-guard.ts](../../tests/unit/setup/network-guard.ts) が、テストの前に接続を失敗させる | 接続を試したテストが失敗する |
| E2E | [tests/e2e/fixtures.ts](../../tests/e2e/fixtures.ts) が、別のオリジンへの要求と、モックなしの `/api/chat` を失敗させる | 要求を出したテストが失敗する |
| 子プロセス | [tests/unit/helpers/child-network-guard.mjs](../../tests/unit/helpers/child-network-guard.mjs) を、手動スクリプトの子プロセスに先に読み込ませる。`runScriptTask`（[tests/unit/helpers/sandbox.ts](../../tests/unit/helpers/sandbox.ts)）が起動する | 子が試した接続が標準エラーの 1 行に残り、`runScriptTask` がテストを失敗させる |

1 つ目はテストのプロセスの中だけを守る。`mise run eval` のようなスクリプトを子プロセスで動かすテストは、その子の中までは守られない
ので、3 つ目の層が要る。

### ルールで採点する

`scoreTask` は、取り出したタスクを評価ケースの期待と比べる。ルールは 3 つで、すべて合格したときだけケースが合格になる。

- `priority-match`: 優先度が期待と同じ。
- `due-date-match`: 期限が期待と同じ（日付どうし、または両方とも `null`）。
- `title-words`: タイトルが、期待した単語をそれぞれ含む（大文字・小文字は区別しない）。

`title` の完全一致は求めない。モデルは同じ意味でも違う言い回しで書くので、完全一致にすると、正しい返答が毎回落ちる。採点の結果には、
文もタイトルも入れない（優先度、日付、数だけ）。結果を表示してよいようにするためである。

### 分岐カバレッジと E2E の時間上限

2 つの値は、それぞれ 1 か所だけで決まる。値は、ここには書かない。

- 分岐カバレッジのしきい値: [vitest.config.ts](../../vitest.config.ts) の `coverage.thresholds.branches`。`mise run test` だけが測る。
- E2E の時間の上限: [mise.toml](../../mise.toml) の `e2e` タスクの `--global-timeout`。

根拠は[設計判断 7-1、7-2、7-4](../design/decisions.md#段-7-テストと簡易評価)にある。

### 簡易評価の限界

この評価は目安であり、品質の保証ではない。次の限界を知ったうえで読む。

- 実モデルの結果は揺れる。同じ文でも、実行のたびに合格率が変わりうる。
- ケースは少数で、ルールは 3 つだけである。ルールが見ない部分（タイトルの自然さなど）は、採点されない。
- 合格率は、合否にしない。`mise run eval` は、合格率が低くても終了コード 0 で終わる。比べるための数字だからである。

本格的な評価（採点にモデルを使う方法、大きなデータの評価）は、この段の範囲の外である。卒業先は
[from-genai-to-agentic-ai](https://github.com/Fukuchan77/from-genai-to-agentic-ai) の評価のモジュール。この解説は、その本文やコードを
写さない。

## 動かす

### 実モデルで評価する

既定では、ローカルの Ollama を使う。段 2 の `mise run hello` が動く状態にしてから、次を実行する。

```bash
mise run eval
```

最初の 2 行に、使うプロバイダとモデル ID が出る（モデルを呼ぶ前に表示される）。続いて、ケースごとに 1 行と、合計の 3 行が出る。

```text
PASS <case-id>
FAIL <case-id>: priority-match (expected high, actual medium)
passed: <合格した数>/<ケースの数> (<パーセント>%)
inputTokens: <数>
outputTokens: <数>
```

- 採点できたケースの `FAIL` の行は、落ちたルールの名前だけを示す。優先度と期限のルールは、期待した値と実際の値も添える。返答がタスクの形でなかった
  ケースは `FAIL <case-id>: not a task (<理由>: <欄の名前>)` と出る。どちらも、入力の文とタイトルと返答は出ない。
- 終了コードは、最後のケースまで動けば 0 である。合格率が 0% でも 0 になる。設定が不正なときと、モデルを呼べなかったときは 1。
- クラウドのプロバイダで動かすには、段 6 と同じに `AI_PROVIDER`、`AI_MODEL`、そのプロバイダの API キーを環境変数か `.env.local` に書く。

### API キーなしで流れを確かめる

モデルを使わなくても、評価の流れはテストで確かめられる。

```bash
pnpm exec vitest run tests/unit/eval-run.test.ts tests/unit/eval-session.test.ts
```

モックモデルが返答を返すので、ネットワークも Ollama も要らない。全体は `mise run test`（ユニットテストと分岐カバレッジ）で動かす。

## 改造する

### 評価ケースを 1 件足す

[src/lib/ai/eval-cases.ts](../../src/lib/ai/eval-cases.ts) の `EVAL_CASES` に、1 件足す。

```ts
{
  id: "my-own-case",
  text: "Call the bank next Monday.",
  referenceDate: "2026-12-07",
  expected: { priority: "medium", dueDate: "2026-12-14", titleWords: ["bank"] },
},
```

- `id` は、ほかのケースと重ならない kebab-case にする。`referenceDate` は、その文を読む日で、実在する日付にする。
- 形が違うと、モデルを呼ぶ前に `parseEvalSet` が `EvalSetError` で止める。エラーは、ケースの ID（ID が不正か無いときは `#<0 から数えた位置>`）と
  欄の名前だけを示す。
- ケースの数は、[tests/unit/eval-cases.test.ts](../../tests/unit/eval-cases.test.ts) の性質のテストが見ている（件数の範囲、期限を持つケースと
  持たないケースの両方があること）。範囲を超えると、このテストが落ちる。

### ルールを壊して、テストが落ちるのを見る

[src/lib/ai/eval-score.ts](../../src/lib/ai/eval-score.ts) の `priority-match` の `===` を `!==` に変えて、次を動かす。

```bash
pnpm exec vitest run tests/unit/eval-score.test.ts
```

テストが落ちれば、そのテストはルールの正しさを実際に見ている。確かめたら、元に戻す。

### モックモデルを使うテストを 1 本書く

[tests/unit/extract-task.test.ts](../../tests/unit/extract-task.test.ts) の既存のテストを写して、返答の JSON を変えたテストを 1 本足す。
返答の形が違うときに `ExtractFailedError` になることを、モックで確かめる。本物のモデルは呼ばない。

## テストで合格を確かめる

合格条件ごとに、テストのパスと動かし方を示す。全体は `mise run verify`（ユニットテスト、分岐カバレッジ、E2E の `@smoke`）で動かす。

| 合格条件 | テスト | 動かし方 |
| --- | --- | --- |
| 評価ケースの検査 | [tests/unit/eval-cases.test.ts](../../tests/unit/eval-cases.test.ts) | `pnpm exec vitest run tests/unit/eval-cases.test.ts` |
| ルールでの採点 | [tests/unit/eval-score.test.ts](../../tests/unit/eval-score.test.ts) | `pnpm exec vitest run tests/unit/eval-score.test.ts` |
| 1 件ずつの実行と合格率 | [tests/unit/eval-run.test.ts](../../tests/unit/eval-run.test.ts) | `pnpm exec vitest run tests/unit/eval-run.test.ts` |
| スクリプトの表示と終了コード | [tests/unit/eval-session.test.ts](../../tests/unit/eval-session.test.ts)、[tests/unit/eval-script.test.ts](../../tests/unit/eval-script.test.ts) | `pnpm exec vitest run tests/unit/eval-session.test.ts tests/unit/eval-script.test.ts` |
| 評価が決まった場所だけにあること | [tests/unit/eval-contract.test.ts](../../tests/unit/eval-contract.test.ts) | `pnpm exec vitest run tests/unit/eval-contract.test.ts` |
| 子プロセスでネットワークに出ない | [tests/unit/child-network-guard.test.ts](../../tests/unit/child-network-guard.test.ts)、[tests/unit/sandbox.test.ts](../../tests/unit/sandbox.test.ts) | `pnpm exec vitest run tests/unit/child-network-guard.test.ts tests/unit/sandbox.test.ts` |
| カバレッジと時間の上限が 1 か所にあり、落ちるべきときに落ちる | [tests/unit/gate-values.test.ts](../../tests/unit/gate-values.test.ts)、[tests/unit/gate-self-check.test.ts](../../tests/unit/gate-self-check.test.ts) | `pnpm exec vitest run tests/unit/gate-values.test.ts tests/unit/gate-self-check.test.ts` |
| 解説の構造 | [tests/unit/docs-structure.test.ts](../../tests/unit/docs-structure.test.ts) | `pnpm exec vitest run tests/unit/docs-structure.test.ts` |

`mise run eval` は `verify` に入らない。本物のモデルを呼ぶので、手で動かす。
