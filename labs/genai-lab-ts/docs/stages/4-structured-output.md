# 段 4: 構造化出力

この段では、自由な文から「タスク」（題名・優先度・期限）を取り出す関数 `extractTask` を読み、手元の Ollama で動かし、
スキーマを書き換えて挙動を確かめる。学ぶのは `Output.object({ schema })`、スキーマが担う 2 つの役目、スキーマに合わない
応答の扱い、そして `generateObject` / `streamObject` を使わない理由。設計の背景（読まなくてもよい）は[設計判断の段 4](../design/decisions.md#段-4-構造化出力)にある。

段 4 の合格条件は、モックモデルで次の 2 つを検証できること。ネットワークも API キーも Ollama も要らない。

1. スキーマ違反が例外になる: タスクの形に合わない応答は、例外 `ExtractFailedError` になる。
2. 禁止 API の使用が走査で失敗する: `src`・`scripts`・`tests` のどこかに `generateObject` か `streamObject` の名前が
   あると、`mise run verify` が失敗する。

## 読む

読むのは次の 4 ファイル。モデルは `extractTask` の第 1 引数で受け取る（段 2 の `callModel` と同じ）。関数の中でモデルを
作らないので、テストでは `ai/test` のモックモデルに差し替えられる。

| ファイル | 何が書いてあるか |
| --- | --- |
| [src/lib/ai/extract-task.ts](../../src/lib/ai/extract-task.ts) | この段の本体。抽出スキーマ `TASK_SCHEMA`、抽出関数 `extractTask`、2 つのエラー `ExtractFailedError` と `ExtractConfigError` |
| [scripts/extract-task.ts](../../scripts/extract-task.ts) | `mise run extract` が動かす手動のスクリプト。固定の 1 文を読ませ、タスクと usage を表示する |
| [src/lib/ai/ollama.ts](../../src/lib/ai/ollama.ts) | Ollama のモデルを作る `createOllamaModel`。段 4 で `supportsStructuredOutputs: true` が加わった。段 6 からは、`model.ts` が呼ぶ |
| [src/lib/ai/basics.ts](../../src/lib/ai/basics.ts) | 段 2 のもの。`ModelObject`、`CallUsage`、`DEFAULT_MAX_RETRIES`、呼び出しの失敗を包む `toCallFailedError` を、`extractTask` が再利用する |

```text
scripts/extract-task.ts ── extractTask(selected.model, { text, referenceDate, maxRetries })   [extract-task.ts]
  │  selected = chooseModel(...)（model.ts の selectModelFromEnv() からモデルを得る。段 6）
  │  validate(config) ── 不正 ──▶ ExtractConfigError（モデルを呼ばない）
  ▼
generateText({ model, instructions: systemText(referenceDate), prompt: text,
               output: Output.object({ schema: TASK_SCHEMA }), maxRetries })
  │  ① TASK_SCHEMA が JSON スキーマになり、応答の形式としてモデルへ届く
  │  ② 返ってきた応答を、SDK が同じ TASK_SCHEMA で検証する
  ▼
成功 ──▶ { task, usage }
失敗 ──▶ toExtractError
          ├─ 応答が読めない・形が合わない（NoObjectGeneratedError など）──▶ ExtractFailedError
          └─ 呼び出し自体の失敗（接続、503、401 など）──▶ CallFailedError（段 2 の toCallFailedError）
```

次の表は、学ぶことが、コードのどこに当たるかを示す。

| 学ぶこと | どこを読むか | 要点 |
| --- | --- | --- |
| `Output.object({ schema })` | `extractTask` の `generateText({ ... output: Output.object({ schema: TASK_SCHEMA }) })` | `generateText` を 1 回呼び、結果の `output` をスキーマの型の値として受け取る |
| 抽出スキーマの 4 つの規則 | `TASK_SCHEMA`、`CALENDAR_DATE`、`TASK_PRIORITIES` | `z.strictObject`、`regex(/\S/)`、`z.enum`、`z.iso.date().nullable()` |
| スキーマの 2 つの役目 | `extractTask` の `output:`、`ollama.ts` の `supportsStructuredOutputs` | 応答の形式としてモデルへ渡り、受け取った応答の検証に使われる |
| スキーマ違反の 2 つの理由 | `toExtractError`、`violationsOf`、`ExtractFailedError` の `reason` と `violations` | 読めない（`unparsable`）か、読めたが形が合わない（`schema-mismatch`） |
| 生の応答を持たない理由 | `ExtractFailedError`（`cause` を持たない） | 応答にはデータが入りうるので、エラーに持たせない |
| 基準日を引数で渡す理由 | `ExtractConfig.referenceDate`、`systemText`、`validate` | 「次の金曜」を日付にするには今日が要る。関数が時計を読まないので、テストが実行した日に依存しない |
| 禁止 API を使わない理由 | `extractTask` の `Output.object`、`tests/unit/forbidden-apis.test.ts` | [憲章](../../.sdd/memory/constitution.md)の原則 5。型検査では防げないので、走査で防ぐ |

### `Output.object({ schema })`

段 2 の `callModel` は、`generateText` が返した文字列をそのまま返した。段 4 の `extractTask` は、同じ `generateText` に
`output: Output.object({ schema: TASK_SCHEMA })` を足す。すると結果の `result.output` が、スキーマに合う値になる。
`extractTask` はそこから `title`・`priority`・`dueDate` を取り出して、`{ task, usage }` を返す。

`extractTask` が SDK に渡すのは、モデル、固定の system 文（`systemText`。SDK では `instructions`）、自由文（user の
メッセージとして、前後の空白も含めて変えずに渡す）、`output`、`maxRetries` だけ。ストリーミングもツールも使わず、
生成の要求は 1 回である。設定は `text`・`referenceDate`・`maxRetries` の 3 つで、温度などは受け付けない
（型エラーになる）。

### 抽出スキーマの 4 つの規則

`TASK_SCHEMA` は、1 つのタスクの形を 4 つの規則で決める。

| 規則 | 書き方 | 受け入れないもの |
| --- | --- | --- |
| 3 項目だけを持つ | `z.strictObject({ ... })` | 3 項目以外のキー（値は何でも） |
| `title` は空白だけでない | `z.string().regex(/\S/)` | `""`、`"  "`、タブや全角の空白だけの文字列 |
| `priority` は 3 つのうちの 1 つ | `z.enum(TASK_PRIORITIES)`（`low` / `medium` / `high`） | `"High"`、`" high"`、`"urgent"` |
| `dueDate` は実在する日付か `null` | `z.iso.date().nullable()`（`CALENDAR_DATE` を使う） | `"2026-02-30"`、`"2026-2-3"`、キーそのものが無い応答 |

`null` は「期限がない」という答えで、キーが無いこととは違う。`.nullable()` はキーの欠落を受け入れない。

書かなかった方法にも理由がある。`z.string().trim().min(1)` は空白だけの文字列を拒否できるが、`"  a "` を `"a"` に変えて
しまう。`regex(/\S/)` は値を変えずに検査だけする。独自の `refine` で実在する日付を調べる方法は、規則が JSON スキーマに
出ないので、次の「2 つの役目」の片方にしか効かない。そこで、JSON スキーマに出る組み合わせだけを使っている
（[設計判断 4-2](../design/decisions.md#段-4-構造化出力)）。

型は `export type Task = z.infer<typeof TASK_SCHEMA>` で、スキーマから導く。規則と型が別々に書かれないので、ずれない。
`TASK_FIELDS`（項目名の並び）だけは手で書くが、スキーマと同じ並びであることをテストが確かめる。

### スキーマの 2 つの役目

同じ `TASK_SCHEMA` が、2 つの場面で働く。

1. **モデルへの形式の指定**: `Output.object` を使うと、SDK は JSON スキーマに直した `TASK_SCHEMA` を、生成の要求の
   `responseFormat`（`{ type: "json", schema: ... }`）に入れる。JSON スキーマには、項目がすべて `required`、
   `additionalProperties: false`、`title` の `pattern: "\\S"`、`priority` の `enum`、`dueDate` の日付の形式と `null`
   が出る。モデルは、これを見て応答の形を決められる。
2. **受け取った応答の検証**: SDK は、返ってきた応答を JSON として読み、同じ `TASK_SCHEMA` で検証する。合えば
   `result.output` になり、合わなければ例外になる。`extractTask` が返す `task` は、必ずこの検証を通ったものである。

2 の保証は、モデルがどう答えても成り立つ。1 は、モデルに期待に沿う応答を促すだけで、保証ではない。`refine` で書いた規則は
2 にだけ効き、1 の JSON スキーマには出ないので、この段のスキーマは `refine` を使わない。

Ollama では、1 に 1 つ条件が付く。`@ai-sdk/openai-compatible` は、既定ではスキーマを捨てて `response_format` に
`json_object` だけを入れ、警告を出す。そこで `createOllamaModel` は `supportsStructuredOutputs: true` を渡し、
`json_schema` としてスキーマを送らせる（[設計判断 4-7](../design/decisions.md#段-4-構造化出力)）。
この設定は `output` を使わない要求（段 3 のチャット）には影響しない。モデルが持つこの設定は、
[tests/unit/extract-task-contract.test.ts](../../tests/unit/extract-task-contract.test.ts) が確かめる。Ollama がスキーマに
従って生成を制約するかどうかは、この段のテストでは確かめない。2 の検証が最後の砦だからである。

SDK は、スキーマに合わない応答を再試行しない。`maxRetries` が効くのは呼び出しの失敗（接続の失敗や 503 など）だけで、
違反の応答 1 つに対する生成の要求は 1 回である。呼び出しが 1 度失敗してから違反の応答が来たときは、失敗した試行の数
に 1 を足した回数になる（[設計判断 4-6](../design/decisions.md#段-4-構造化出力)）。

### スキーマ違反の 2 つの理由

`ExtractFailedError` は、応答がタスクでなかったことを表す。`reason` は 2 つの値を取る。

- `unparsable`: 応答が JSON として読めない。空の応答、途中で切れた応答、コードフェンス（```` ```json ````）で囲まれた応答が
  これにあたる。SDK の `NoObjectGeneratedError` の `cause` が `JSONParseError` になる。応答が空で、終了の理由が
  `stop` 以外（出力の上限に達した `length` など）のときは、`generateText` は例外にならず、`result.output` を
  読んだときに `NoOutputGeneratedError` が投げられる。`extractTask` は `result.output` を `generateText` と同じ
  `try` の中で読み、これも `unparsable` にする。
- `schema-mismatch`: JSON としては読めたが、タスクの形に合わない。`NoObjectGeneratedError` の `cause` が
  `TypeValidationError` で、その `cause` が `ZodError` になる。

この見分けは、`toExtractError` が SDK の `isInstance` と `cause` の型だけで行う。メッセージの文面は読まない。

`schema-mismatch` のとき、`violations` が、何が合わなかったかを閉じた語彙で持つ。順序は固定で、同じものは 1 回だけ現れる。

| `violations` の要素 | 意味 |
| --- | --- |
| `title`、`priority`、`dueDate` | その項目が規則に合わない（キーの欠落を含む） |
| `extra-field` | 3 項目以外のキーがある（キーの名前は持たない） |
| `shape` | 応答の全体がタスクの形でない（配列など）、または原因を読めない |

`violationsOf` が読むのは、各 issue の `code` と `path` の先頭だけである。issue のメッセージ、余分なキーの名前、検証した
値は読まない。

### 3 つのエラーの見分け方

`extractTask` が投げるエラーは 3 種類で、別のクラスなので `instanceof` で見分けられる。

| クラス | 意味 | モデルを呼んだか |
| --- | --- | --- |
| `ExtractConfigError` | 設定が不正（`field` は `text`・`referenceDate`・`maxRetries`）。メッセージは `<項目> must be <要件>` で、値を含まない | 呼ばない |
| `CallFailedError`（段 2） | 呼び出し自体が失敗した。`reason` と `attempts` は段 2 と同じ規則で決まる | 呼んだ |
| `ExtractFailedError` | 応答がタスクでなかった | 呼んだ |

`toExtractError` は、`NoObjectGeneratedError` を先に調べる。この例外は SDK の `RetryError` に包まれないので、先に段 2 の
規則に渡すと、「再試行できない呼び出しの失敗」と取り違えてしまうからである（[設計判断 4-3](../design/decisions.md#段-4-構造化出力)）。

### `ExtractFailedError` が生の応答を持たない理由

SDK の `NoObjectGeneratedError` は、モデルの生の応答（`text`）を持つ。`TypeValidationError` は検証した値を、`ZodError` は
余分なキーの名前を持つ。どれも外から来るデータで、送った自由文の一部が入りうる。これらを `cause` に持つと、エラーを受け取った
側が画面やログに出せてしまう。そこで `ExtractFailedError` は `cause` を持たず、`reason` と `violations` だけを持ち、
メッセージもこの 2 つだけで組み立てる（[設計判断 4-4](../design/decisions.md#段-4-構造化出力)）。

代わりに、エラーからは生の応答を見られない。調べたいときは、「改造する」の課題 3 のように、テストのモックで応答を
作って確かめる。

### 基準日を引数で渡す理由

「次の金曜」を日付にするには、今日の日付が要る。モデルは今日を知らないので、`systemText` が system 文に
`The reference date is <日付>.` と書く。この日付は、`extractTask` が時計から読むのでなく、呼び出し側が `referenceDate`
（`YYYY-MM-DD`）で渡す。実在する日付かどうかは、`dueDate` と同じ `z.iso.date()` で検査する。

時計を読まないので、同じ入力から同じ要求ができる。テストは固定の日付を渡し、実行した日の時計を変えても要求が変わらない
ことを確かめる。`scripts/extract-task.ts` は、`today()` で実行した機械のローカルの日付を作って渡す。`toISOString()` は UTC
の日付を返し、日本では 0 時から 9 時までは前の日になるので、使わない。

### 禁止 API を使わない理由

憲章の原則 5 は、構造化出力に `Output.object` を使い、`generateObject` と `streamObject` を使わないことを求める。非推奨の
API を使うと、卒業先と異なる書き方を教えることになるからである。ところが `ai` 7 は、この 2 つをまだ公開している。型検査では防げないので、走査のテストが要る。

[tests/unit/forbidden-apis.test.ts](../../tests/unit/forbidden-apis.test.ts) は、`src`・`scripts`・`tests` のすべての
ファイルを読み、2 つの名前を探す。コメントの中の名前も見つける。見つかると、`path:line name` の形で報告して失敗する。
そのため、この 3 つのディレクトリには、コメントにも 2 つの名前を書けない。この解説や spec は走査の対象外なので、
書いてよい。走査が空振りしていないことは、対照で確かめる（「テストで合格を確かめる」を見る）。

## 動かす

既定では Ollama を使うので、API キーも課金も要らない。モデルは `AI_PROVIDER` と `AI_MODEL` で選ばれ、何も書かなければ Ollama になる
（切り替え方は[段 6 の解説](6-provider-abstraction.md)）。`mise run extract` は手で実行するもので、`verify`、Git フック、CI は
実行しない。

1. [Ollama](https://ollama.com/) を導入して起動する。アプリを開くか、`ollama serve` を実行する。段 2・3 で済んでいれば
   省略してよい。
2. モデルを取得する。`ollama pull` に渡すモデル ID は、[src/lib/ai/model-allowlist.ts](../../src/lib/ai/model-allowlist.ts) の
   `MODEL_ALLOWLIST` の `ollama` の先頭のエントリである（[src/lib/ai/ollama.ts](../../src/lib/ai/ollama.ts) の
   `OLLAMA_MODEL_ID` が指すもの）。未取得のまま次の手順を実行すると、正確な `ollama pull` のコマンドが表示される。
3. `mise run extract` を実行する。

`scripts/extract-task.ts` は、固定の 1 文（`TEXT`）と今日の日付を `extractTask` に渡し、結果を表示する。成功すると、
次の 7 行が表示されて終了コード 0 で終わる。モデルを呼ぶ前の 2 行（段 6 で `provider:` の行が加わった）、タスクの 3 項目、usage の
順である。

```text
provider: ollama
model: <allowlist のモデル ID>
title: Send quote to client by Friday
priority: high
dueDate: 2026-11-26
inputTokens: 138
outputTokens: 35
```

これは段 4 を作ったときの手動の確認（以下「手動の確認」）で得た出力の例で、`model:` の行は
allowlist のモデル ID である（`provider:` の行は、段 6 のあとの実行で加わる行で、手動の確認の時点にはなかった）。期限がない文のときは、`dueDate: none` と表示される。モデルがトークン数を報告しなかった
ときは、数ではなく `unknown` と表示される。

この例には、読み取るべき点がある。手動の確認をした 2026-11-29 は日曜日で、基準日はその日だった。「by Friday」を基準日から
数えれば 2026-12-04 のはずだが、モデルは基準日より前の 2026-11-26 を返した。この日付は実在するので、スキーマの検証を通る。
スキーマが保証するのは値の形で、値が正しいことではない。小さなモデルは、日付の計算を間違えることがある。

失敗したときは、標準エラーに理由を表示して、終了コード 1 で止まる。応答の中身、送った 1 文、エラーオブジェクトは表示しない。

- Ollama が起動していない（プロバイダが `ollama` のとき）: `Could not connect to Ollama.` と、起動の方法、`ollama pull` の
  コマンドが表示される。SDK が再試行を 2 回してから案内するので、数秒かかる（手動の確認では 6 秒）。クラウドのプロバイダのときは、
  Ollama の案内は出ない（[段 6 の解説](6-provider-abstraction.md)）。
- モデルが未取得（プロバイダが `ollama` のとき）: `Ollama is running, but the model is not pulled yet. Pull it:` と `ollama pull` の
  コマンドが表示される。
- 応答がタスクでない: `The reply was not a task: schema-mismatch (priority)` のように、理由と、合わなかった項目の
  名前だけが表示される。読めない応答なら `The reply was not a task: unparsable` になる。実モデルが違反の応答を返すかどうかは、
  モデルと文による。手動の確認では起きなかった。起きたときの挙動は、モックのテストが確かめる。

`node scripts/extract-task.ts` と直接実行してはいけない。`extract-task.ts` が `server-only` を読み込み、Node の既定の条件では
「サーバー専用のモジュールをクライアントから読んだ」という例外になるため。`mise run extract` は
`--conditions=react-server` を付けて実行する。

## 改造する

コードの一部を書き換えて、型検査とテストの結果の違いを見る。書き換えたら元に戻す（`git diff` が空になればよい）。

### 課題 1: スキーマを書き換える

テストは、スキーマが決めた形を前提にしている。スキーマを変えると、前提を持つテストが落ちる。落ちる場所が、その前提の
一覧である。

**(a) 項目を足す。** [src/lib/ai/extract-task.ts](../../src/lib/ai/extract-task.ts) の `TASK_SCHEMA` に
`tags: z.array(z.string())` を足して、保存する。

1. `mise run typecheck` を実行する。型エラーが出る。`extractTask` が返す `task: { title, priority, dueDate }` に `tags` が
   無いこと、そして `Task` の型を 3 項目に固定している
   [tests/unit/extract-task-contract.test.ts](../../tests/unit/extract-task-contract.test.ts) の検査である。`Task` は
   `z.infer` から導かれるので、スキーマを変えると型もすぐ変わる。
2. `pnpm exec vitest run tests/unit/extract-task.test.ts` を実行する。成功を期待するテストが、まとめて落ちる。
   テストが作るモックの応答 `taskReply()` は 3 項目だけで、必須になった `tags` が無い応答は `schema-mismatch` に
   なるからである。スキーマを変えたら、モックの応答も変える必要がある。
3. 直してみる。`taskReply()` に `tags: []` を足し、`extractTask` の `TASK_FIELDS`、取り出し、戻り値に `tags` を足す。
   `TASK_FIELDS` を足し忘れると、`tags` の違反は項目名でなく `shape` と報告される。`violationsOf` が知っている項目は
   `TASK_FIELDS` だけだからである。直したあとも、3 項目を前提にしたテストが残って落ちる。
   `lists the fields in TASK_FIELDS in the order of the schema`（項目が 3 つであること）、
   `asks for JSON that follows the task schema (1.4)`（JSON スキーマの項目が 3 つであること）、
   `returns title, priority and dueDate as the model gave them` と `returns dueDate null as null`（2.1。結果の `task` を
   3 項目の値と比べる）、`returns a fresh plain result with exactly task and usage (2.3)`（結果の `task` が 3 項目だけであること）、
   `lists several violations once each, ... (3.2, 3.4)`（違反の項目の一覧が 3 項目を前提にしていること）、
   契約テストが自分で作る 3 項目の応答を使う `accepts a call that leaves maxRetries out (1.2)` などである。
   仕様を変えるときは、先にこれらの期待値を新しい仕様に書き換える。

system 文（`systemText`）は 3 項目を言葉でも書いている。テストは落ちないが、`tags` もモデルに言葉で伝えたいなら、
そこも直す。

**(b) 規則を変える。** `TASK_PRIORITIES` に `"urgent"` を足す。

- `mise run typecheck`: `Task` の `priority` を 3 つの値に固定している契約テストの型検査が失敗する。
- `mise run test`: `rejects the priority "urgent" (2.5)` が落ちる。このテストは `urgent` を「不正な値」の例にしているので、
  通るようになった `urgent` は、違反を期待するテストの前提を壊す。同じ値を違反の例に使う、再試行しないことを確かめる
  テスト（3.3）、メッセージを確かめるテスト（3.6）、3 つのエラーの見分けを確かめるテスト（3.5）もまとめて落ちる。
  `asks for JSON that follows the task schema (1.4)` も落ちる。JSON スキーマの `enum` が 3 つの値であることを調べるからである。
  契約テストの `lists the fields in TASK_FIELDS in the order of the schema` も、`TASK_PRIORITIES` が 3 つの並びであることを
  確かめるので落ちる。

### 課題 2: 自由文を書き換える

[scripts/extract-task.ts](../../scripts/extract-task.ts) の `TEXT` を書き換えて、`mise run extract` の出力を比べる。

1. `TEXT` を `"Water the plants when you get a chance."` に変える。期限を表す語が無いので、`dueDate` が `none` になることを
   期待する。`priority` も変わりうる。どう答えるかはモデルによるので、毎回同じとは限らない。
2. 相対的な日付を入れた文（`"Call the dentist tomorrow."` など）にする。基準日は今日なので、`dueDate` が明日の日付なら
   正しい。`date` コマンドで確かめる。計算を間違えても、実在する日付ならスキーマは通る（「動かす」の例）。
3. `mise run test` を実行する。通り続ける。スクリプトのテストは、`TEXT` が空白だけでない 1 つの文字列定数であることは
   見るが、文の中身は見ない（[tests/unit/extract-task-script.test.ts](../../tests/unit/extract-task-script.test.ts)）。

### 課題 3: 生の応答を調べる

`ExtractFailedError` は生の応答を持たないので、違反の応答が何だったかは、エラーからは分からない。調べたいときは、
`tests/` の下に一時的なテストファイルを作り、モックで応答を作って、SDK の `NoObjectGeneratedError` の `text` を読む。
`extractTask` を通さず、`generateText` を直接呼ぶのがこつである。

```ts
import { generateText, NoObjectGeneratedError, Output } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { it } from "vitest";
import { TASK_SCHEMA } from "@/lib/ai/extract-task";

it("shows the raw reply", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text: '{"title":"x","priority":"High","dueDate":null}' }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
      warnings: [],
    },
  });
  try {
    await generateText({ model, prompt: "x", output: Output.object({ schema: TASK_SCHEMA }) });
  } catch (error) {
    if (NoObjectGeneratedError.isInstance(error)) console.log(error.text);
  }
});
```

`text` に、モデルが返した文字列がそのまま出る。`priority` の `High` が大文字なので `schema-mismatch` になる応答である。
調べ終わったら、ファイルを消す。本物のモデルの応答を調べるときも、生の応答は外から来るデータなので、ログに残さない。

## テストで合格を確かめる

合格条件ごとに、判定するテストを示す。どれもモックモデルを使うので、ネットワークも API キーも Ollama も要らない。

| 合格条件 | 判定するテスト | 実行 | 見ているもの |
| --- | --- | --- | --- |
| スキーマ違反が例外になる | [tests/unit/extract-task.test.ts](../../tests/unit/extract-task.test.ts) | `pnpm exec vitest run tests/unit/extract-task.test.ts` | キーの欠落、`priority` の大文字、余分な項目、空白だけの `title`、実在しない日付、JSON でない応答が `ExtractFailedError`（`reason` と `violations` つき）になる。違反では再試行しない。エラーに自由文・system 文・生の応答が出ない。不正な設定はモデルを呼ばずに `ExtractConfigError` になる。呼び出しの失敗は `CallFailedError` になる |
| 禁止 API の使用が走査で失敗する | [tests/unit/forbidden-apis.test.ts](../../tests/unit/forbidden-apis.test.ts) | `pnpm exec vitest run tests/unit/forbidden-apis.test.ts` | fixture（`tests/fixtures/forbidden-apis/uses-forbidden-api.txt`）に、コードとコメントの両方で書かれた 2 つの名前が、パスと行番号つきで見つかる。`src`・`scripts`・`tests` には 1 件も無い。走査が `src`・`scripts`・`tests` の実在のファイルを読んでいる |
| 型・読み込み・使い方の契約 | [tests/unit/extract-task-contract.test.ts](../../tests/unit/extract-task-contract.test.ts) | `pnpm exec vitest run tests/unit/extract-task-contract.test.ts` | 余分な設定項目と文字列のモデル ID が型エラーになる。`server-only` を読む。`Task` が `TASK_SCHEMA` から導かれる。`Output.object({ schema: TASK_SCHEMA })` を使う。Ollama のモデルが `supportsStructuredOutputs` を持つ |
| スクリプトと mise タスクの形 | [tests/unit/extract-task-script.test.ts](../../tests/unit/extract-task-script.test.ts) | `pnpm exec vitest run tests/unit/extract-task-script.test.ts` | スクリプトを読むだけで実行せず、1 文と基準日を渡していること、モデルを `chooseModel`（`model.ts` から得る。段 6）から得ること、失敗の案内、自由文や生の応答を出力しないことを見る。`extract` が `verify`・Git フック・CI から呼ばれない |

走査の対照は、`tests/fixtures/forbidden-apis/` の fixture である。fixture は、Biome と `tsc` の対象にならない拡張子
（`.txt`）で置かれ、2 つの名前をコードにもコメントにも書いている。同じ走査関数を fixture に向けて、見つかる行を確かめる。
これがないと、走査が壊れて何も見つけなくなっても、「見つからない」の合格が続く。

モックだけを使うテストには、1 件あたり 1 秒の制限（`{ timeout: 1000 }`）が付いている。再試行を確かめるテストは、
待ち時間 0 のヘッダー（`retry-after-ms: "0"`）を返すモックで、実際には待たない。

実行は次のとおり。

```bash
mise run test       # 単体テスト
mise run verify     # lint、型、モデル ID、秘密値、単体テスト、E2E smoke を順に実行
```

段 4 は E2E を足さない。`mise run extract` の実モデルの呼び出し（既定は Ollama）は、自動テストを持たない。上の「動かす」で自分で確かめる。

## この段で扱わないこと

次の話題は、この段では扱わない。インストール済みの AI SDK の同梱の文書（`node_modules/ai/docs/`）と、卒業先の
[from-genai-to-agentic-ai](https://github.com/Fukuchan77/from-genai-to-agentic-ai) の該当モジュールを見る。

- ストリーミングの構造化出力と `useObject`: `extractTask` は `generateText` で、完成した 1 つの結果を受け取る。
  `streamText` に `output` を渡して途中の値を受け取る方法は、
  `node_modules/ai/docs/03-ai-sdk-core/10-generating-structured-data.mdx` の「Stream Structured Outputs」の節にある。
  ブラウザで受け取る `useObject` は `node_modules/ai/docs/04-ai-sdk-ui/08-object-generation.mdx` と
  `node_modules/ai/docs/07-reference/02-ai-sdk-ui/03-use-object.mdx` を見る。途中の値はスキーマで検証できない
  （`10-generating-structured-data.mdx` の注）ので、`extractTask` の検証の保証は引き継がれない。
- 複数件の抽出（`Output.array`）: 1 回の呼び出しで、スキーマに合う値を複数件受け取る方法。
  `10-generating-structured-data.mdx` の「`Output.array()`」の節と
  `node_modules/ai/docs/07-reference/01-ai-sdk-core/28-output.mdx` を見る。同じ文書には `Output.choice()` と
  `Output.json()` もある。
- 違反のときの再要求（repair）: `extractTask` は、違反の応答を受け取っても、モデルにもう一度尋ねない。例外にして終わる。
  インストール済みの版の同梱の文書では、`Output` と構造化出力の節に、違反の応答を直す専用の設定は見つからなかった。
  ツールの呼び出しの入力を直す仕組みは、`node_modules/ai/docs/03-ai-sdk-core/15-tools-and-tool-calling.mdx` の
  「Tool Call Repair」の節にある。違反の応答を見て尋ね直す処理は、自分で書くことになる。
- ツールの入力スキーマ: ツールは、入力を同じ 2 つの役目を持つスキーマで決める（`inputSchema`）。ツールと承認は段 5 で扱う。
  [README の全 8 段のロードマップ](../../README.md#全-8-段のロードマップ)の表を見る。同梱の文書は
  `node_modules/ai/docs/03-ai-sdk-core/15-tools-and-tool-calling.mdx`。
