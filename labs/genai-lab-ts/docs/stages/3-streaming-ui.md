# 段 3: ストリーミング UI

この段では、手元の Ollama の応答を、届いた分から画面に表示するチャットを読み、動かし、改造する。学ぶのは
`streamText`、UI message stream、`useChat`、Stop による中断、再生成、失敗したときの定型のエラー文。設計の背景（読まなくてもよい）は[設計判断の段 3](../design/decisions.md#段-3-ストリーミング-ui)にある。

段 3 の合格条件は、モックで次の 2 つを検証できること。ネットワークも API キーも Ollama も要らない。

1. トークン単位の表示: 応答の完了より前に、届いた途中までのテキストが画面に出る。
2. Stop での中断: Stop を押したあとは画面のテキストが増えない。中断の信号は、モデルを呼ぶ関数まで伝わる。

## 読む

読むのは次の 5 ファイル。この順に読むと、要求の流れを追える。モデルは `streamChat` の引数で受け取る（段 2 の
`callModel` と同じ）。関数の中でモデルを作らない。ルートは、`src/lib/ai/model.ts` の `selectModelFromEnv()` からモデルを得て渡す
（段 6。[段 6 の解説](6-provider-abstraction.md)）。何も設定しなければ、`model.ts` が `src/lib/ai/ollama.ts` で Ollama のモデルを作る。

| ファイル | 何が書いてあるか |
| --- | --- |
| [src/app/chat.tsx](../../src/app/chat.tsx) | チャット画面。段 3 でただ 1 つの `"use client"` のコンポーネント。`useChat` を呼ぶ |
| [src/app/api/chat/route.ts](../../src/app/api/chat/route.ts) | `POST /api/chat`。要求とモデルを `handleChatRequest` に渡すだけの薄い層 |
| [src/lib/ai/chat.ts](../../src/lib/ai/chat.ts) | `handleChatRequest`（要求を検証して、400 か応答を返す）と `streamChat`（`streamText` を呼んで UI message stream を返す） |
| [src/lib/ai/chat-request.ts](../../src/lib/ai/chat-request.ts) | `parseChatRequest`。要求の本文を境界で 1 回だけ strict に検証する |
| [src/lib/ai/ollama.ts](../../src/lib/ai/ollama.ts) | Ollama の接続先と、モデルを作る `createOllamaModel`。モデル ID の既定は allowlist の `ollama` の先頭のエントリ。段 6 からは、`model.ts` が選んだ allowlist の中の ID を渡して呼ぶ |

`src/app/page.tsx` は React Server Component のままで、`<Chat />` を置くだけ。AI の呼び出しも環境変数の読み取りもしない。

```text
ブラウザ（chat.tsx の useChat）
  │  POST /api/chat   { id, messages, trigger, messageId? }
  ▼
route.ts ── handleChatRequest(request, selectModelFromEnv().model)  [chat.ts]   モデルは model.ts から（段 6）
  │   parseChatRequest(本文) ── 不正 ──▶ 400 { error: <固定の符号> }  [chat-request.ts]
  ▼
streamChat(model, { messages, abortSignal: request.signal })         [chat.ts]
  │   streamText(...) → toUIMessageStream(...) → start-step を除く
  ▼
text/event-stream（UI message stream） ──▶ useChat が messages に足して画面に出す
```

次の表は、6 つの学ぶことが、コードのどこに当たるかを示す。

| 学ぶこと | どこを読むか | 要点 |
| --- | --- | --- |
| `streamText` | `streamChat` の `streamText({ ... })` | 呼ぶとすぐ結果の入れ物が返り、モデルの断片が届いた分から流れる |
| UI message stream | `streamChat` の `toUIMessageStream` と `createUIMessageStreamResponse` | 断片を、画面が読める部品の列（Server-Sent Events）に直して `Response` で返す |
| `useChat`（`status` を含む） | `Chat` の `useChat()` と、`status` から作る `isResponding`・`canSend`・`canRegenerate` | 会話の履歴を持ち、要求の送信と部品の受信を受け持つ。`status` は今どの段階かを返す |
| Stop と中断の伝わり方 | `chat.tsx` の Stop ボタンと `stop()`、`handleChatRequest` の `request.signal`、`streamChat` の `abortSignal` | 下の「Stop と中断の伝わり方」 |
| 再生成 | `chat.tsx` の `regenerate()`。サーバー側に再生成だけの処理はない | 下の「再生成」 |
| 定型のエラー文にする理由 | `chat.ts` の `CHAT_STREAM_ERROR_TEXT` と `failureKind`、`chat.tsx` の `ERROR_TEXT` | 下の「定型のエラー文にする理由」 |

### `generateText` と `streamText`

段 2 の `callModel` は `generateText` を呼ぶ。応答が最後まで生成されてから、1 つの結果として返る。呼び出し側は、その間
何も受け取らない。段 3 の `streamChat` は `streamText` を呼ぶ。呼ぶとすぐに結果の入れ物が返り、モデルが出した断片が
届いた分から流れてくる。画面は、応答の完了を待たずに、その断片を表示できる。

`streamChat` が SDK に渡すのは、モデル、固定の system 文（`CHAT_SYSTEM`。SDK では `instructions`）、会話の履歴、
中断の信号、ログ用の `onError` だけ。温度、出力トークンの上限、再試行の回数、ツールは設定せず、SDK の既定に任せる。
再試行の既定は段 2 と同じ 2 回で、失敗は例外にならず、ストリームの中の `error` の部品として届く。

### UI message stream

`streamChat` の応答は `content-type: text/event-stream` で、各行が `data: <JSON>` の部品になる。成功した応答は、
次の順に並ぶ。

```text
start → text-start → text-delta（断片ごとに 1 つ）→ text-end → finish-step → finish → [DONE]
```

`useChat` は `text-delta` が届くたびに、アシスタントのメッセージの末尾にその断片を足す。画面のテキストが少しずつ
伸びるのはそのためである。この並びは [tests/unit/chat-stream.test.ts](../../tests/unit/chat-stream.test.ts) が確かめる。
失敗したときは、`error` の部品が 1 つ流れる。

### `useChat` と `status`

`chat.tsx` は `const { messages, status, sendMessage, stop, regenerate } = useChat();` で会話を持つ。`useChat` は
既定で `/api/chat` へ POST し、毎回、それまでの履歴をすべて送る。履歴はブラウザのメモリにだけあり、再読み込みで消える。

`status` は 4 つの値を取る。`chat.tsx` はこの値から、何を押せるかを決める。

| `status` | 意味 | 画面 |
| --- | --- | --- |
| `submitted` | 要求を送った。最初の部品がまだ届いていない | 応答中: `Generating…` を出し、Stop だけ押せる |
| `streaming` | 部品が届いている | 応答中: 同上 |
| `ready` | 応答が完了した、または Stop で止まった | Send と Regenerate が押せる |
| `error` | 失敗した | Send と Regenerate が押せる。定型のエラー文を出す |

送信は Enter でも起きるので、`handleSubmit` も `canSend` を見る。ボタンを無効にするだけでは、応答中の送信を止められない。

### Stop と中断の伝わり方

Stop を押すと、次の順に止まる。

1. `chat.tsx` の Stop ボタンが `stop()` を呼ぶ。`useChat` はブラウザの要求を打ち切る。`status` は `ready` に戻り、`error`
   にはならない。表示済みのテキストは残る。
2. ブラウザが接続を閉じるので、サーバーの `request.signal` が発火する。
3. `handleChatRequest` が、その `request.signal` を `streamChat` の `abortSignal` として渡す。
4. `streamChat` が `streamText` に同じ信号を渡す。SDK がモデルへの呼び出しを打ち切り、それ以降のテキストの部品は
   送られない。Ollama の生成も止まる。

2 は、サーバーの実行環境が切断を `AbortSignal` に伝えて初めて成り立つ。`next dev` で発火することは、手動の確認で
確かめた。3 と 4 は
[tests/unit/chat-request.test.ts](../../tests/unit/chat-request.test.ts) と
[tests/unit/chat-stream.test.ts](../../tests/unit/chat-stream.test.ts) が確かめる。1 の画面の側は、E2E の `@smoke` が確かめる
（「テストで合格を確かめる」を見る）。

### 再生成

Regenerate は `regenerate()` を呼ぶ。`useChat` が最後のアシスタントのメッセージを一覧から取り除き、残りの履歴を
`trigger: "regenerate-message"` で送る。完了した応答も、Stop で止めた応答も、失敗した応答も同じように置き換わる。最後の
メッセージが利用者のもので、応答がまだないとき（最初の要求が失敗したときなど）は、何も取り除かずに同じ履歴を送り直す。

サーバーは `trigger` の値で処理を分けない。`parseChatRequest` は `"submit-message"` と `"regenerate-message"` の両方を
受け付けるだけで、`handleChatRequest` は履歴だけを `streamChat` に渡す。再生成は、サーバーから見れば、履歴を持つ
ふつうの要求である。

### 定型のエラー文にする理由

SDK のエラーのメッセージや原因には、送った本文、system 文、接続先が入りうる。これらは外から来るデータで、ブラウザにも
ログにも出したくない。そこで、失敗の理由によらず同じ文を使う。

- 応答の中: `toUIMessageStream` の `onError` が、固定の文 `CHAT_STREAM_ERROR_TEXT` を返す。`error` の部品に入るのは
  この文だけである。
- ログ: `streamText` の `onError` が、`failureKind` で決めた失敗の種類（`AI_APICallError` など）だけを
  `chat stream failed: <種類>` の 1 行で出す。メッセージ、本文、system 文は出さない。
- 画面: `chat.tsx` は `status === "error"` のとき、自分の定数 `ERROR_TEXT` を `role="alert"` で出す。`error.message` は
  描かない。

同じ文が `chat.ts` と `chat.tsx` に 1 つずつある。`chat.ts` は `server-only` で、クライアントのコンポーネントは読み込めない
ので、画面は自分の定数を持つ。画面の側は E2E が、サーバーの側は単体テストが確かめる。

### 要求の検証と `start-step`

ブラウザから来る要求は、外から来るデータである。`parseChatRequest` が境界で 1 回だけ、strict に検証する。未知のキーは
拒否し、メッセージの役割は `user` と `assistant` だけで、部品は `text` だけを受け付ける。ブラウザは system 文を送れない
ので、モデルに渡る system 文は、サーバーの `CHAT_SYSTEM` だけである。不正な要求には、固定の符号だけを入れた 400 を返し、
要求の内容は返さず、モデルも呼ばない。検証を通ったあとの値は、型を信頼してよい。Stop で止めた応答は `state` が
`streaming` のまま履歴に残るが、これも受け付ける。

`streamChat` は、`toUIMessageStream` の出力から `start-step` の部品を取り除く。残すと、クライアントがアシスタントの
メッセージに内容のない `step-start` の部品を足し、2 ターン目の要求で送り返される。それを strict な検証が拒否するので、
複数ターンの会話が成り立たない。`finish-step` はクライアントが何もしないので、そのまま残す。SDK の版を上げて要求の形が
変わると、[tests/unit/chat-roundtrip.test.ts](../../tests/unit/chat-roundtrip.test.ts) が、SDK 自身のクライアントを使って
それを見つける。

## 動かす

既定では Ollama を使うので、API キーも課金も要らない（`AI_PROVIDER` が空なら Ollama。ほかのプロバイダへの切り替えは
[段 6 の解説](6-provider-abstraction.md)）。`mise run dev` は手で起動するもので、`verify`、Git フック、CI は起動しない。

1. [Ollama](https://ollama.com/) を導入して起動する。アプリを開くか、`ollama serve` を実行する。段 2 で済んでいれば
   省略してよい。
2. モデルを取得する。`ollama pull` に渡すモデル ID は、[src/lib/ai/model-allowlist.ts](../../src/lib/ai/model-allowlist.ts) の
   `MODEL_ALLOWLIST` の `ollama` の先頭のエントリである（[src/lib/ai/ollama.ts](../../src/lib/ai/ollama.ts) の
   `OLLAMA_MODEL_ID` が指すもの）。`ollama list` に出ていれば取得済み。未取得なら、`mise run hello`（段 2）が正確な
   `ollama pull` のコマンドを表示する。`hello` もチャットも、`AI_PROVIDER` と `AI_MODEL` が空なら、同じエントリのモデルを呼ぶ。
3. `mise run dev` を実行する。開発サーバーが起動する。
4. ブラウザで `http://127.0.0.1:3000` を開く。サーバーは `127.0.0.1` だけで待ち受けるので、同じネットワークの別の機器からは開けない（API キーを他人に使わせないため）。必ず `127.0.0.1` で開く。`http://localhost:3000` で開くと、ブラウザの `Origin` がサーバーの待ち受け先（`127.0.0.1`）と合わず、`/api/chat` が `403 cross-origin` を返す（段 8 の ADR 7）。`pnpm start` と `pnpm dev` も同じく `127.0.0.1` だけで待ち受ける（段 8 の ADR 10）。

送信・Stop・再生成で見えるものを順に確かめる。ここに書く結果は、段 3 を作ったときの手動の確認（以下「手動の確認」）に合わせてある。手動の確認にない点（ターミナルに出る `chat stream failed: <種類>` の 1 行と、Ollama のログの場所）は、コード（`src/lib/ai/chat.ts`）と手元の Ollama で確かめた。

1. **送信**: 入力欄 `Message` に書いて、Send を押すか Enter を押す。自分のメッセージが `You` として一覧に加わり、入力欄が
   空になる。応答が終わるまで、`Generating…` が出て、Stop が押せて、Send は押せない。`Assistant` のテキストは、届いた分から
   少しずつ伸びる（手動の確認では、長い物語を頼み、250 ミリ秒ごとに文字数を 12 秒間測って、38 回増えた）。終わると
   `Generating…` が消えて、Stop が押せなくなる。2 回目以降の送信は、それまでの会話をすべて送る。
2. **Stop**: 長い応答の途中で Stop を押す。表示済みのテキストはそのまま残り、それ以降は増えない。定型のエラー文は出ず、
   Send と Regenerate がまた押せる。サーバー側も止まったことは、Ollama のサーバーログで確かめられる。macOS のアプリなら
   `~/.ollama/logs/server.log` の、`POST "/v1/chat/completions"` の行の所要時間を見る。手動の確認では、Stop した要求は
   2.47 秒で終わり、最後まで生成した同じ種類の応答は 8.8〜9.5 秒かかった。
3. **Regenerate**: 押すと、最後の `Assistant` のメッセージが新しい応答に置き換わる。一覧の件数は変わらず（手動の確認では
   `You` が 2、`Assistant` が 2 のまま）、エラー文は出ない。
4. **再読み込み**: 一覧が空に戻る。会話は保存していない。

`mise run dev` のログに `/favicon.ico` の 404 が出ることがある。段 3 の範囲外で、動作に影響しない。

Ollama が起動していないときも試す。Ollama を終了してから、メッセージを送る。アプリを終了しても `ollama serve` の
プロセスが残っていることがあるので、`lsof -nP -iTCP:11434 -sTCP:LISTEN` が空であることを確かめる（手動の確認で実際に
起きた）。

- 送信すると、`Generating…` が出たまま数秒待つ。`streamChat` は再試行の回数を決めず、SDK の既定の 2 回に任せるので、
  段 2 の `hello` と同じく、再試行してから失敗になる。
- そのあと、画面に定型のエラー文 `The response could not be generated.` が出る。Regenerate を押しても同じ文が出る
  （手動の確認）。このとき Send と Regenerate は押せるままである。
- `mise run dev` を動かしているターミナルには、失敗の記録として `chat stream failed: <失敗の種類>` の 1 行が出る。
  本文や接続先は出ない。
- Ollama を起動し直して、Regenerate か送信を押すと、応答が戻る（手動の確認）。
- 画面は失敗の原因を区別しない。モデルが未取得のときも、生成の途中で失敗したときも、同じ文になる。

## 改造する

コードの一部を書き換えて、画面とテストの結果の違いを見る。書き換えたら元に戻す（`git diff` が空になればよい）。

### 課題 1: `CHAT_SYSTEM` を書き換える

[src/lib/ai/chat.ts](../../src/lib/ai/chat.ts) の `CHAT_SYSTEM` は、すべての応答に付く固定の system 文である。

1. 別の指示に変える。例: `"Always answer in exactly one short sentence."`。開発サーバーを動かしたまま保存して、新しい
   メッセージを送る。反映されないときは、開発サーバーを止めて `mise run dev` をやり直す。
   - 画面: 応答が新しい指示に沿うかを見る。どこまで従うかはモデルによるので、毎回同じとは限らない。
   - テスト: `mise run test` は通り続ける。テストは `CHAT_SYSTEM` を import して、モデルの最初の system メッセージと
     比べる。文面は見ていない。テストが守るのは「固定の文が system メッセージとして先頭に届く」ことで、モデルが
     従うかどうかは、自動テストでは確かめられない。
2. `CHAT_SYSTEM` を `""`（空）にして、`mise run test` を実行する。[tests/unit/chat-stream.test.ts](../../tests/unit/chat-stream.test.ts)
   の 4 件が落ちる。
   - 1 件は「real text, not an empty string (1.3)」で、固定の文が空でないことを直接調べる。
   - 残りの 3 件は、応答やログに system 文が出ないことを調べる。空の文字列はどんな文字列にも含まれるので、「含まない」が
     成り立たない。

   元に戻すと、すべて通る。

### 課題 2: 表示を書き換える

[src/app/chat.tsx](../../src/app/chat.tsx) の文言を変える。E2E は要素を役割と名前で探すので、名前は画面の約束の一部である。

1. `Generating…` を `Thinking…` に変える。
   - 画面: 応答中の表示が変わる。
   - テスト: `mise run test` と `mise run e2e`（`@smoke`）は通り続ける。`@smoke` は `Generating…` を探さない。
     `mise run e2e:all` では、[tests/e2e/chat.spec.ts](../../tests/e2e/chat.spec.ts) の、応答中の表示を調べるテスト
     （3.6 や 3.7 のもの）が落ちる。`Generating…` の要素が 1 つあることを期待するからである。
2. Stop ボタンの文字 `Stop` を `Cancel` に変える。
   - 画面: ボタンの名前が変わる。
   - テスト: `mise run test` は通り続ける。`mise run e2e` が落ちる。
     [tests/e2e/chat-streaming.smoke.spec.ts](../../tests/e2e/chat-streaming.smoke.spec.ts) が、名前 `Stop` のボタンを探すからである。

1 と 2 の違いが、`@smoke` とそれ以外の E2E の分担である。pre-push と `mise run verify` は `@smoke` だけを実行して、手元の
ゲートを小さく保つ。`@smoke` 以外は、CI の必須ジョブが `mise run e2e:all` で実行する。表示を書き換えたら、push の前に
`mise run e2e:all` も実行すると、CI で初めて気づくことを避けられる。

## テストで合格を確かめる

合格条件ごとに、判定するテストを示す。どれもモックを使うので、ネットワークも API キーも Ollama も要らない。

| 合格条件 | 判定するテスト | 実行 | 見ているもの |
| --- | --- | --- | --- |
| トークン単位の表示 | [tests/e2e/chat-streaming.smoke.spec.ts](../../tests/e2e/chat-streaming.smoke.spec.ts) | `mise run e2e` | 応答の完了を待たず、断片が届くたびに画面のテキストが伸びる |
| Stop での中断 | [tests/e2e/chat-streaming.smoke.spec.ts](../../tests/e2e/chat-streaming.smoke.spec.ts) | `mise run e2e` | Stop のあと、モックがさらに断片を送れる状態でも、画面のテキストが増えない |
| ストリーミング関数 | [tests/unit/chat-stream.test.ts](../../tests/unit/chat-stream.test.ts) | `mise run test` | 履歴と固定の system 文がモデルに届く。断片が完了前に送られる。中断の信号がモデルに届き、以後のテキストが送られない。失敗時は固定の文だけが流れ、ログに本文が出ない |
| 要求の検証 | [tests/unit/chat-request.test.ts](../../tests/unit/chat-request.test.ts) | `mise run test` | 画面が送る形は通り、不正な本文は固定の符号の 400 になってモデルを呼ばない。要求の中断がモデルに伝わる |
| SDK のクライアントとの往復 | [tests/unit/chat-roundtrip.test.ts](../../tests/unit/chat-roundtrip.test.ts) | `mise run test` | SDK 自身のクライアントが送る複数ターン、Stop のあと、再生成の要求を、検証が拒否しない |
| 構成の約束 | [tests/unit/chat-contract.test.ts](../../tests/unit/chat-contract.test.ts) | `mise run test` | Ollama の定義が 1 ファイルにある。モデル ID は allowlist だけから来る。ルートは `handleChatRequest` と `model.ts` の `selectModelFromEnv` を呼ぶだけで、環境変数を読まない（段 6）。`"use client"` は `chat.tsx` だけにある |
| そのほかの画面の振る舞い | [tests/e2e/chat.spec.ts](../../tests/e2e/chat.spec.ts) | `mise run e2e:all` | 複数ターンの履歴、空の入力、応答中の送信の拒否、再生成、失敗時の表示 |

`@smoke` の E2E は、[tests/e2e/helpers/chat-mock.ts](../../tests/e2e/helpers/chat-mock.ts) の `installStreamingChat` を使う。
ページの `fetch` を包んで、`/api/chat` への要求にだけ、テストが 1 部品ずつ流すストリームを返す。本物のルートもモデルも
呼ばない。このモックは、Stop の信号を見て自分で止まることをしない。Stop のあとも送れる状態で、画面のテキストが増えない
ことを確かめるので、止めたのはモックでなく画面だと言える。`chat.spec.ts` は、同じファイルの `routeChat`（Playwright の
`page.route` で、応答を一度に返す）も使う。

実行は次のとおり。

```bash
mise run test       # 単体テスト
mise run e2e        # @smoke の E2E（段 1 のネットワークガードと、段 3 の合格条件の 2 本）
mise run e2e:all    # @smoke 以外も含む、すべての E2E
mise run verify     # lint、型、モデル ID、秘密値、単体テスト、E2E smoke を順に実行
```

1 つのファイルだけを実行するには、次のようにする。

```bash
pnpm exec vitest run tests/unit/chat-stream.test.ts
pnpm exec playwright test tests/e2e/chat.spec.ts
```

実モデル（既定は Ollama）を使う確認には、自動テストがない。上の「動かす」で自分で確かめる。

## この段で扱わないこと

次の話題は、この段では扱わない。

- 会話の永続化とストリームの再接続（resumable stream）: この段の会話はブラウザのメモリにだけあり、再読み込みで消える。
  切れたストリームの続きを受け取る仕組みもない。卒業先の
  [from-genai-to-agentic-ai](https://github.com/Fukuchan77/from-genai-to-agentic-ai) の該当モジュールを見る。
  インストール済みの AI SDK の同梱の文書（`node_modules/ai/docs/04-ai-sdk-ui/`）にも、この 2 つの解説がある。
- 入力の件数・文字数・バイト数の上限とレート制限: 段 8。段 3 のルートは、要求の大きさの上限を設けていない。
  [README の全 8 段のロードマップ](../../README.md#全-8-段のロードマップ)の表を見る。
- ツールとツール承認、停止条件（ステップ数・トークン・実行時間）: 段 5。同じ表を見る。段 3 の中断は、利用者の Stop だけである。
- 構造化出力（`Output.object`）: 段 4。環境変数によるプロバイダの切り替え（`AI_PROVIDER`、`AI_MODEL`）: 段 6。
  Ollama の接続先は固定のまま（段 3 の 7.3）で、環境変数から読まない。同じ表を見る。

### `ai` を上げるとき

`@ai-sdk/react`（`useChat`）は、`ai` の版に exact に縛られる。`ai` を上げるときは、同じ週次の更新で `@ai-sdk/react`
も一緒に上げる。更新の候補は `mise run outdated` で見る。上げたあとは、`mise run test` の
[tests/unit/chat-roundtrip.test.ts](../../tests/unit/chat-roundtrip.test.ts) が、SDK のクライアントが送る要求の形の変化を知らせる。
