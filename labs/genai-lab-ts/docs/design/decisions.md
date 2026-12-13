# 設計判断

ラボを作るときに選んだことと、選ばなかった案を、段ごとに短くまとめる。番号は開発時の記録と同じで、コードのコメントの
`ADR 6-7` は「段 6 の ADR-7」を指す。元の詳しい記録は [README.md](README.md) の「元の記録」から読める。

## 全体の方針

| ID | 論点 | 決めたこと | 選ばなかった案 |
| --- | --- | --- | --- |
| D1 | ラボの位置づけ | [from-genai-to-agentic-ai](https://github.com/Fukuchan77/from-genai-to-agentic-ai) の前段の入門ラボにする。範囲は LLM の呼び出しから承認つきのツール呼び出しまで | 独立した総合ロードマップにする（卒業先と重複する） |
| D3 | プレリリース版の 24 時間ゲート | ゲートは外さない。公開から 24 時間以上たった版に exact で固定する | `minimumReleaseAgeExclude` で next と typescript を除外する |
| D4 | Git フックの管理 | lefthook（並列と直列の制御が楽） | `.githooks/` に素のシェルスクリプトを置く |
| D5 | pre-push の E2E | smoke の 1〜2 本だけを pre-push で走らせ、残りは CI | すべて CI に移す |
| D6 | 解説の言語 | 散文は日本語。識別子・パス・コードは英語 | すべて英語 |

## 段 1: 開発環境とゲート

- **ADR-1 `verify` はタスクを直列に呼ぶ。** 最初の失敗で止まる。並列だと出力が混ざり、`next typegen` と `next dev` が
  `.next/` を同時に書いて結果が揺れる。ネットワークが要る検査は `security` に分けた。
- **ADR-2 フックは mise のタスクを呼ぶ。** フックと `verify` が同じ検査を使うので、ずれない。staged だけを見る gitleaks と
  Biome の 2 つだけは素のコマンドにした。代わりにフックの実行には mise が要る。
- **ADR-3 `assert_lefthook_installed: true`。** 既定では、lefthook が見つからないとフックが黙って通る。失敗させる。
- **ADR-4 依存は、その段のコードが使うものだけを入れる。** 使わない依存は audit の対象と攻撃面を増やし、使う段の時点では
  版が古くなる。AI SDK や Zod は、最初に import する段で入れた。
- **ADR-5 未モックの通信の遮断は、依存を足さずに書く。** 単体テストは `net.Socket.prototype.connect` と `fetch` を置き換える。
  E2E は fixture がテスト対象以外のオリジンへの要求を止めて記録する。MSW は依存が増え、`net` を直接使う経路を捕まえない。
- **ADR-6 `check:model-ids` は git が扱うファイルだけを走査する。** gitignore 済みの `.env.local` を読まないため。検出は
  「allowlist の全 ID」と「プロバイダの命名形式の正規表現」の 2 通り。
- **ADR-7 CI の必須ジョブは `verify` 1 本にする。** matrix だと必須チェックの名前が不安定になる。当初あった Node 27 alpha の
  情報用ジョブ（`verify-node27`）は 2026-12-11 に next-agentic-stack の beta レーンへ移した。学習用の本リポジトリは stable 固定の
  1 本道に保つため。
- **ADR-8 commit-msg はリポジトリ内のスクリプトで検査する。** commitlint は依存が多い。見るのは 1 行目の形式だけ。
- **ADR-9 元の足場（ZIP）のアプリコードは、使い捨ての環境で検証した。** リポジトリに入れると履歴に残るため。

## 段 2: LLM 呼び出しの基礎

- **ADR-1 Ollama は `@ai-sdk/openai-compatible` で呼ぶ。** `ai` と同じ保守者・同じリリース列で、増える依存が 1 つで済む。
  コミュニティの Ollama 専用プロバイダは、別のリリース列か推移的依存が多い。
- **ADR-2 ラボの設定項目 `system` は、SDK の `instructions` に渡す。** SDK の `system` は非推奨。役割の名前と合わせるため、
  ラボ側の名前は `system` のままにした。
- **ADR-3 呼び出し関数はモデルのオブジェクトだけを受け取る。** 文字列のモデル ID を渡すと、SDK が AI Gateway のモデルを
  作ってしまう。型 `Exclude<LanguageModel, string>` で拒否する。
- **ADR-4 設定値は関数が自分で検証し、`CallConfigError` で拒否する。** SDK は空の prompt や `NaN` の温度を拒否しない。
  Zod は境界（HTTP、環境変数など）で使うもので、関数の引数には使わない。
- **ADR-5 SDK の失敗は `CallFailedError` に包み直す。** SDK は状況によって元の例外か `RetryError` を投げる。理由は
  「使い切った」か「再試行しない例外」の 2 つにそろえ、メッセージに prompt を写さない。
- **ADR-6 再試行のテストは、モックの例外に `retry-after-ms: "0"` を付ける。** 既定では 6 秒待つ。偽のタイマーより読みやすい。
- **ADR-7 手動スクリプトは Node の型の除去で動かす。** `tsx` などの依存を足さない。Node で動かない書き方は
  `tsconfig.json`（`erasableSyntaxOnly` など）で `typecheck` が止める。
- **ADR-8 `server-only` は Vitest では空のモジュールに置き換える。** Node では `--conditions=react-server` で読めることを、
  子プロセスで確かめる。
- **ADR-9 `ai` が同梱する agent skill は承認しない。** 依存の更新のたびに、第三者がエージェントへの指示を変えられてしまう。
  リポジトリの指示は `AGENTS.md` に置く。
- **ADR-10 段 2 の分岐カバレッジは、使い捨ての worktree で測った。** 当時はしきい値がなく、依存を増やさないため。段 7 で
  正式にゲートに入れた（段 7 の ADR-1・ADR-2）。

## 段 3: ストリーミング UI

- **ADR-1 足した依存は `@ai-sdk/react`、`tailwindcss`、`@tailwindcss/turbopack` の 3 つ。** Turbopack 用のローダーは、
  PostCSS 経由より依存が 1 つ少ない。`@ai-sdk/react` は `ai` の版に exact に縛られるので、2 つは同じ更新で上げる。
- **ADR-2 ストリーミングとルートの処理は `chat.ts`、要求の検証は `chat-request.ts`。** ルートファイルに書くと、ユニット
  テストがルートを import した時点でモデルの生成まで動く。ルートは 1 行にした。
- **ADR-3 要求のスキーマは `useChat` が送る形だけを受け付ける。** どの object も strict。ストリームから `start-step` を
  取り除き、次のターンの要求に内容のない部品が入らないようにした。`providerMetadata` はプロバイダへの指定に写るので
  受け付けない。
- **ADR-4 400 の応答は `{ error: <code> }` だけ。** Zod のエラーをそのまま返すと、入力の値が漏れうる。検査は段階ごとに
  行い、最初に失敗した段階のコードを返す。
- **ADR-5 system 文、ログ、エラーの文はストリーミング関数が持つ。** `onError` を渡さないと、SDK がエラーの全体を
  `console.error` に出す。ログはエラーの種類の語だけにした。
- **ADR-6 チャット画面は `chat.tsx` の 1 ファイル。** 画面が小さいので、1 ファイルのほうが `useChat` の流れを追いやすい。
- **ADR-7 E2E のモックは 2 通り。** 一度に返すものは `page.route`、少しずつ流すものはページの `fetch` を包む。
  `page.route` だけでは、完了前の表示と Stop を確かめられない。
- **ADR-8 `@smoke` 以外の E2E は `mise run e2e:all` にし、CI でだけ走らせる。** `verify` と pre-push を小さく保つ。
- **ADR-9 Ollama の接続先とモデルの生成は `ollama.ts` の 1 か所。** 段 6 の `model.ts` はこれを使う。
- **ADR-10 開発サーバーは `mise run dev`。** `verify`・フック・CI からは呼ばない。
- **ADR-11 E2E のガードは、同じオリジンの `/api/chat` もモックなしなら違反にする。** アプリにテスト用の分岐を入れずに、
  本物のモデルを呼ばないことを保証する。
- **ADR-12 本物の `AbstractChat` と `DefaultChatTransport` を、プロセスの中で往復させるユニットテストを置く。** 本物の
  クライアントの形とスキーマがずれたら落ちる。

## 段 4: 構造化出力

- **ADR-1 新しいモジュール `extract-task.ts` を作り、段 2 の部品を再利用する。** `callModel` に `output` を足すと、段 2 の
  契約が壊れる。
- **ADR-2 スキーマは `z.strictObject`、`regex(/\S/)`、`z.enum`、`z.iso.date().nullable()`。** すべて JSON スキーマとして
  モデルに伝わる。`refine` は JSON スキーマに出ず、`.trim()` は値を変えてしまう。
- **ADR-3 失敗の判定は `NoObjectGeneratedError` を先に見る。** 応答の形の失敗は `RetryError` に包まれないので、段 2 の
  規則で先に判定すると「呼び出しの失敗」に分類されてしまう。
- **ADR-4 `ExtractFailedError` は SDK のエラーを `cause` に持たない。** SDK のエラーは生の応答を持つ。「表示しない」という
  呼び出し側の規律に頼らない。
- **ADR-5 設定のエラーは新しい `ExtractConfigError`。** 段 2 の型とテストを変えずに済む。
- **ADR-6 形の違反した応答のあとに、生成要求を足さない。** 呼び出しの失敗がなければ要求はちょうど 1 回、あれば「失敗した
  試行の数 + 1」回。違反を 1 回にするために再試行を止めることはしない。
- **ADR-7 `ollama.ts` に `supportsStructuredOutputs: true` を足す。** これがないと JSON スキーマが Ollama に届かない。小さな
  モデルはコードフェンスを付けて、`unparsable` になりやすい。
- **ADR-8 禁止 API（`generateObject`、`streamObject`）は走査のテストで止める。**
- **ADR-9 手動の抽出スクリプトは `scripts/extract-task.ts` と `mise run extract`。**
- **ADR-10 テストの 1 秒の上限は、Vitest の `timeout` で強制する。**

## 段 5: ツールと承認

- **ADR-1 `agent.ts` と `task-store.ts` の 2 つのモジュール。** ストアだけのテストが AI のモジュールを読まずに済む。ツールと
  承認の規則は同じファイルに置き、1 か所で読めるようにした。
- **ADR-2 エージェントは `start` と `resume` の 2 つのメソッドを持つ。** 承認待ちの ID と決定の照合をエージェント側で行い、
  呼び出し側の組み方に依存させない。
- **ADR-3 停止の分類は「開始前に中断を確かめる → SDK を呼ぶ → 結果か例外を分類する」。** 呼び出し側の `signal.aborted` を
  先に見るので、時間切れと同時でも `aborted` になる。
- **ADR-4 時間切れのあとは、新しい生成要求を送らず、新しいツールを始めない。** 実行中のツールは打ち切らない（このラボの
  ツールはメモリの中ですぐ終わる）。承認待ちの書き込みは、上限に達しても捨てない。
- **ADR-5 停止の結果の `error` は、理由・試行回数・HTTP の状態だけを持つ。** SDK のエラーは送った本文を持つ。
- **ADR-6 履歴は「その実行に渡したメッセージ + SDK の `responseMessages`」。**
- **ADR-7 承認の署名（`experimental_toolApprovalSecret`）は使わない。** 実験的な API で名前が変わりうる。入門段で扱う概念も
  増える。
- **ADR-8 上限は 3 つ（ステップ数、トークン数、時間）。既定値と天井を持ち、無効にはできない。**
- **ADR-9 走査の処理はテストの共有の補助に移した。** 段ごとに同じ関数を写さない。
- **ADR-10 承認の往復は `scripts/agent-session.ts` に分け、偽の端末でテストする。** y/n の解釈を文字列の検査で確かめるのは
  脆い。
- **ADR-11 時間切れのテストは「合図まで返らないモック」と短い上限で書く。**
- **ADR-12 ツールの結果はただのデータで、ストアの ID は `task-1`、`task-2` と順に振る。** 消した ID は使い回さない。

## 段 6: プロバイダ抽象化

- **ADR-1 クラウドは公式のパッケージ 3 つ（`@ai-sdk/openai`、`@ai-sdk/anthropic`、`@ai-sdk/google`）を使い、キーは引数で
  渡す。** 既定のインスタンスを使うと、キーを読む場所がパッケージの中になる。
- **ADR-2 `model.ts` は、値を受け取る `selectModel` と、`process.env` を読む `selectModelFromEnv` の 2 層。** テストが
  プロセスの環境を書き換えずに済む。
- **ADR-3 検証は Zod のスキーマ 1 つと `superRefine`。** エラーには変数の名前と受け付ける値だけを入れ、設定した値は入れない。
- **ADR-4 起動時の検証は `src/instrumentation.ts` の `register` で行い、固定の文を出して終了する。** `next.config.ts` で
  検証すると `next build` まで止まる。`register` で例外を投げると、Next.js がスタックとソースを表示する。
- **ADR-5 チャットのルートは要求ごとにモデルを選ぶ。** 覚えておく実装は、テストにプロセスの環境の書き換えが要る。
- **ADR-6 `createOllamaModel` は allowlist の ID を引数で受け取る。**
- **ADR-7 手動スクリプトは `node --env-file-if-exists=.env.local` で `.env.local` を読む。** シェルで設定した値が優先される。
  スクリプトの中でファイルを読むと、環境を読む場所が増える。
- **ADR-8 E2E のサーバーは、5 つの変数を空の文字列にして起動する。** 学習者の `.env.local` が E2E に届かない。
- **ADR-9 起動時の検証のテストは、終了コードに加えて固定の文と「二重起動でない」ことを確かめる。**

## 段 7: テストと簡易評価

- **ADR-1 カバレッジは `@vitest/coverage-v8`。** Node 自身の計測を使い、コードを書き換えない。3 回測って同じ値だった。
- **ADR-2 カバレッジは `mise run test` の `--coverage` で測り、しきい値は `vitest.config.ts` の 1 か所に置く。** 別の
  タスクにすると、単体テストを 2 回走らせることになる。
- **ADR-3 ゲートの自己検査で入れ子に起こす Vitest には、自分の報告のディレクトリを渡す。** 親と衝突しないため。
- **ADR-4 E2E smoke の時間の上限は、`e2e` タスクの `--global-timeout`（60 秒）。** 実測の約 10 倍にして、遅い日の CI でも
  合否が揺れないようにした。
- **ADR-5 手動スクリプトを子プロセスで起こすテストは、通信を遮断する preload を必ず付ける。** テストのプロセスの遮断は
  子に届かない。
- **ADR-6 評価は 3 つのファイル（評価セット、採点、評価の流れ）に分ける。** 評価セットは TypeScript のデータで持ち、
  実行のたびに検証する。採点は純粋な関数で、評価の流れだけが AI を呼ぶ。
- **ADR-7 採点のルールは `priority-match`、`due-date-match`、`title-words` の 3 つ。** 実際のモデルは言い回しを毎回変える
  ので、タイトルの完全一致は採らない。
- **ADR-8 評価スクリプトは、依存を受け取る `runEvalSession` と、それを呼ぶだけの入口に分ける。**
- **ADR-9 テストで起こしたコマンドは、プロセスグループへのシグナルだけで止める。**
- **ADR-10 評価は呼び出しの失敗で止まり、エラーはケースの ID と失敗の種類だけを持つ。**

## 段 8: 安全性と卒業

- **ADR-1 上限の値は `limits.ts` の 1 か所。** 本文の上限は 64 KiB。日本語の UTF-8（1 文字 3 バイト）で合計 20,000 文字が
  約 60 KiB になるので、`payload-too-large` と `total-text-too-long` を別々に確かめられる値にした。
- **ADR-2 レート制限は、メモリ上の固定ウィンドウ。時計は差し替えられる。** スライディングウィンドウより短く、分岐が少ない。
  サーバーの再起動で消え、複数のインスタンスでは共有されない（本番では共有ストアを使う）。
- **ADR-3 `handleChatRequest` は「レート制限 → 本文の大きさ → スキーマと上限」の順に拒否する。** 連打を本文の読み取りの
  前に止める。バケットは 1 つで、偽装できる `X-Forwarded-For` は使わない。
- **ADR-4 本文は読みながらバイト数を数え、上限を超えたら読むのをやめる。** `request.arrayBuffer()` は全体をメモリに
  載せてしまう。`Content-Length` が上限を超えていれば、読む前に拒否する。
- **ADR-5 件数と文字数の上限は、スキーマの検証の後に別のコードで検査する。** Zod の `.max()` に混ぜると、すべて
  `invalid-shape` になり、何が超えたか分からない。
- **ADR-6 段 5 の上限の値も `limits.ts` に移し、`agent.ts` と `agent-session.ts` から再公開する。** 値を 2 か所に書かない。
- **ADR-7 `/api/chat` は、レート制限より前に別サイトからの要求を断る。** `Sec-Fetch-Site` が `same-origin` か
  `none` でなければ、または `Origin` が要求先のオリジンと違えば `403 cross-origin`、`Content-Type` が
  `application/json` でなければ `415 unsupported-media-type`。別サイトのページは、CORS のプリフライトなしに JSON を
  送れない。この順にすると、別サイトからの要求でレート制限の枠も減らない。CSRF トークンは採らなかった。ログインも
  Cookie もないアプリで、ブラウザが付けるヘッダだけで判断できるからである。curl などブラウザ以外は、この 2 つの
  ヘッダを送らないので `Content-Type` だけで判断する。
- **ADR-8 `mise run dev` は `127.0.0.1` だけで待ち受ける。** `next dev` の既定は `0.0.0.0` で、同じネットワークの
  別の機器からチャットを呼べ、学習者の API キーで課金できてしまう。別の機器から開きたいときは、
  `pnpm exec next dev --hostname 0.0.0.0` を自分で実行する。
- **ADR-9 CI の `verify` ジョブで `next build` を実行する（`mise run build`）。** `next dev` はページを開いたときにしか
  コンパイルしないので、本番ビルドだけで出るエラーをデプロイ前に見つける。`verify` とフックには入れず、手元のゲートは
  小さいままにする。
- **ADR-10 `pnpm start` と `pnpm dev` も `127.0.0.1` だけで待ち受ける。** `next start` の既定も `0.0.0.0` で、認証のない
  `/api/chat` が同じネットワークから呼べてしまう（2026-12-10 のセキュリティレビューの指摘）。`package.json` の `start` と
  `dev` に `--hostname 127.0.0.1` を付け、`tests/unit/chat-ids-and-bind.test.ts` が `mise run dev` と合わせて 3 つの入口を
  確かめる。クラウドのプロバイダを使うときに共有シークレットで守る案（`next-agentic-stack` の `CHAT_API_SECRET`）は、
  学習者 1 人のローカル専用ラボには重いので採らない。他の機器に公開するなら、本番用の `next-agentic-stack` に進む。
  `next start` は `request.url` を待ち受けのホスト名から作るので、`127.0.0.1` で待ち受けると、ブラウザは
  `http://127.0.0.1:3000` で開く必要がある（`http://localhost:3000` は `Origin` が合わず `403 cross-origin`、ADR 8-7）。
- **ADR-11 出力トークンと `id` の長さに上限を置く。** `maxOutputTokens` を渡さないと、プロバイダ SDK はモデルごとの上限
  （Anthropic では最大 128,000）を送るので、許可された 1 回の呼び出しの費用が入力の上限（20,000 文字）から想像できなくなる。
  `CHAT_MAX_OUTPUT_TOKENS`（2,048）を `limits.ts` に置いて `streamChat` から渡す。`id` と `messageId` は `CHAT_MAX_ID_CHARS`
  （128、`useChat` は 16 文字）まで。本文の 64 KiB で既に頭打ちなので強化ではなく契約の整理で、超えると `invalid-shape`。長さは
  ほかの文字数の上限と同じ UTF-16 のコード単位（`.length`）で数える。Zod の `.max()` はコードポイントを数えるので、絵文字
  だけの ID が 2 倍の長さで通ってしまう。そのため `.refine` で `.length` を確かめる。
- **ADR-12 レート制限のバケットは 1 つのまま（ADR 8-3 を維持）。** 1 つのクライアントが 20 回送るだけで、他の呼び出しも 1 分間
  `429` になる（同じレビューの指摘）。ループバックだけで待ち受ける 1 人用のラボでは、呼べるのが本人のブラウザだけなので、
  実害がない。本文を検査した後で枠を使う、拒否専用の安い制限器を別に置く、といった案は、複数人に公開するときに
  認証済み ID をキーにするのと一緒にやる（段 8 の解説「`limits.ts` の単一定義と、インメモリ制限の限界」）。
- **ADR-13 CodeQL を CI に足す（`codeql.yml`、`javascript-typescript` と `actions`）。** 依存の検査（osv-scanner と `pnpm audit`）は
  既知の脆弱性しか見ないので、自分のコードの汚染経路とワークフローの式の注入は別の解析で見る。CodeQL は公開リポジトリで無料で、
  ハブなど他の 5 つのリポジトリでも動いている。semgrep は入れない。ほかのリポジトリの台帳で、本物の検出が 0 件で、誤検知と
  待機期間の方針違いの指摘ばかりだったため（ハブの `docs/dependency-policy.md` 9.3.2）。必須チェックにはしない（protect-main
  が要求するのは `verify` だけ）。結果は GitHub の code scanning で見る。
