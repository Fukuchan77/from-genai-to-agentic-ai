# harness-evals-safety（Milestone 4）— Implementation Tasks

`/sdd-tasks` が生成した。承認済みの [spec.md](spec.md) と [plan.md](plan.md) を実行可能な作業に分ける。

規約:

- `- [ ]` 未着手、`- [x]` 完了、`- [ ]*` 任意（MVP 後に回せるテスト）。
- `(P)` は同じ波の中で依存がなく、`_Boundary:_` が他のタスクと重ならないタスク。波は `_Depends:_` から求める。
- すべてのタスクが `_Boundary:_`（変更してよいファイル）と `_Depends:_` を持つ。葉のタスクは `_Done when:_` と `_Prove:_` を持ち、
  `_Prove:_` は主張ごとに 1 つの変異（その主張を偽にする最小の壊し方）を挙げる。後のタスクでしか観測できない主張は
  `deferred to <id>` とし、そのタスクで `(from <id>)` として証明する。
- パスの略記は plan.md の File Structure Plan と同じ: `ai-core/` は `packages/ai-core/src/`、`eval-suite/` は `packages/eval-suite/`、`web/` は `apps/web/`。
- `_Requirements:_` は spec.md の受け入れ基準番号。`_Traces:_` は要件グループの安定 ID（`REQ-001`〜`REQ-006` が Requirement 1〜6）と
  plan.md のコンポーネント ID（`C1`〜`C22`。本 plan は `DES-#.#` の見出しを持たないため、001〜003 と同じくコンポーネント ID を設計リンクに使う）。
- File Structure Plan にないパスを境界に含むのは次の場合だけ: タスク 1.3 の `specs/004-harness-evals-safety/research.md` と `plan.md`
  （plan「実装時に確定する事項」がスパイクの結果をここへ書くと定める。`plan.md` は S-5 の結果を記録する 23.2 も含む）と、タスク 1.2 の `pnpm-lock.yaml`（`package.json` の依存追加で生成される）。
  加えて、plan が作成・変更すると定めた実装ファイルの隣のテスト（例: `research/subagents.test.ts`、`helpdesk/helpdesk.test.ts`、
  `eval-suite/src/cli/graduate.test.ts`）は、plan の表に書かれていなくても、その実装ファイルを扱うタスクの境界に含める
  （plan「テストは実装の隣に置き、同じ行に書く」の省略分）。公開 API の再公開を検査する `<領域>/index.test.ts`（既存の `marketing/index.test.ts` と同じ型）も同じ扱い。
  ほかに、タスクグラフのレビュー（2026-12-14）で漏れと分かった `ai-core/research/tools.ts`（19.1。arXiv のツールと既存の記録がここにある）、
  `web/e2e/fixtures/*`（20.3、20.4、20.8、20.9。ルートのテストが生成する fixture）、`scripts/stryker-config.test.mjs`（23.2）、
  `ai-core/aci/tools/search-knowledge-base.test.ts`（20.13）。分析（2026-12-15）で漏れと分かった `ai-core/helpdesk/credentials.ts`（7.3）、
  `ai-core/safety/request-schema.ts`（15.6）、`ai-core/evals/schemas.ts`（18.8）と各テストも含む。
- 同じレビューで、plan の概形を次のとおり補う（設計の決定は変えない）: `AciToolContext.approvalId?`（8.1）、台帳の `consumeAll` と `approvalIdOf`（7.2）、
  `createRedactingProcessor` の `recordContent`（14.1）、`StepView` と `Transcript` のツール呼び出しの `risk`（4.2、18.1）、`HarnessReport.autoDenied`（17.10）、
  開示と区切りをモデルへ渡す出力だけに掛けること（8.3）、`helpdesk_outbox` の `ON DELETE CASCADE`（11.1）、
  `SessionRegistry.take` が元の `lastActive` も返すことと `restore`（20.1）、`setApprovalGateForTesting`（20.2）、`compactLogArgsSchema` と `conversationLogSchema`（11.6）、
  `redactCredentialShapes`（7.3）、ハーネス用の runtime の `toolTimeoutMs`（17.6）、`harnessRunArgsSchema`（17.10）、`EvalReport` の `unknown` の件数（18.4）、
  `mcp/compare` の JSON の `injectionWarnings`（20.8）。
- 実装中に学習者が承認した変更（2026-12-15）: 11.1 の境界に `ai-core/rag/db/client.pg.test.ts` を、12.1 の境界に `ai-core/mcp/connect.test.ts` を加えた
  （新しいマイグレーションとリスク区分の写像で、既存の期待値が古くなるため）。**12.1 は 12.2 と一緒に確定する**: 12.1 だけを統合すると、`writeFile` の区分が
  `write` に変わり、Web の MCP ルートのテストと fixture が落ちて gate が赤になる。そのため第 1 波は 12.1 を除いて出荷し、12.1 は未チェックのまま第 1 波の残りとして数えない。
  実装は worktree `.sdd-fleet/004-harness-evals-safety-12.1` に未コミットで残してある（消さない）。
- 出荷の審査で学習者が承認した変更（2026-12-17）: 12.1 の境界に `web/app/api/mcp/chat/route.test.ts`、`web/e2e/real-server.spec.ts`、`web/e2e/fixtures/mcp-chat.sse`、`mcp-chat-error.sse`、`mcp-servers.json`、`docs/modules/3-1-aci-and-mcp.md`、`.sdd/steering/tech.md` を加えた
  （`writeFile` の区分が `write` に変わると、Web の MCP ルートのテスト、生成 fixture、写像を説明する文書と steering の記述が古くなるため。同じ変更の中で直さないと gate が赤になる）。上の「12.1 は 12.2 と一緒に確定する」は、この変更で 12.1 単独の出荷になった。
- 実装中に学習者が承認した変更（2026-12-18）: 12.2 の境界に `web/components/mcp/McpPanel.tsx`、`McpPanel.test.tsx`、`AllowListEditor.tsx`、`AllowListEditor.test.tsx`、`docs/modules/3-1-aci-and-mcp.md`、`.sdd/steering/tech.md` を加えた
  （write / destructive のツールが `registered: true` になると、MCP パネルの既定の許可リストと選択肢がそれらを含み、`/api/mcp/chat` が 400 で拒否するため。UI は `registered` かつ `read-only` のツールだけを選ばせる。文書は、名前を変えたテストの参照と「登録しない」の記述を直すため）。
- 出荷の審査で学習者が承認した変更（2026-12-16）: 6.1 と 10.1 の境界に `ai-core/summarize/tokens.ts` と `tokens.test.ts` を加えた（`<|endoftext|>` などを含む文字列で
  トークンの推定が例外を投げるのを直すため）。
- 出荷の審査で学習者が承認した変更（2026-12-22）: 13.3 の境界に `ai-core/aci/define-tool.ts` と `define-tool.test.ts` を加えた（始めた送信を時間切れと報告しないための `runIrreversible`）。
  13.1 は、変更系の 2 ツールがリンクを通るパスを拒否する。既存の不具合を直す 9.3 を足し、14.3 と 18.3 をその後に置いた。plan の C11 の戻り値を `SentReply` に直した。
  検査と操作の間に別のプロセスがディレクトリをリンクに差し替える競合は、制約として受け入れた。出荷済みの 13.4 の時間切れの問題を直す 13.5 を足し、15.2 をその後に置いた。
- 出荷の審査で学習者が承認した変更（2026-12-22、第 8 波）: 17.7 は、実装前に成功する検証テストを不備として再生成の対象にする（plan の C14 とエラー処理に追記）。
  出荷済みの 17.2 の相対パスの不具合を直す 17.11 を足して第 8 波で出荷し、17.8 をその後に置いた。1 つの質問の長いツールループを要約する 10.4 を足し、11.5 をその後に置いた
  （境界の `plan.md` は C2 に規則を書くため）。E2B の外向き通信を遮断する 16.7 を足した。
- 出荷の審査で学習者が承認した変更（2026-12-23、第 9 波）: 17.10 は、終了の判定と書き出しの前に合格済みの全機能を再検証する（plan の C14 とエラー処理に追記）。
  `recordContent: false` でスパンのエラー文も落とす 14.6 を足し、14.4 をその後に置いた（plan の C17 に追記）。
- 出荷の審査で学習者が承認した変更（2026-12-23、第 10 波）: プロバイダのストリームのエラーで `GuardedAgent.done` が確定しない既存の不具合を直す 9.4 を足し、`agent.stream` を使う 15.2 をその後に置いた
  （plan の C5 とエラー処理に追記）。11.5 で足した任意の `onRecord` と `signal` を plan の C4 の `deps` に書いた。
  第 3 波から持ち越した MEDIUM（スパン名・イベント名・リンクの属性が除去の対象外）を直す 14.7 を足し、スパンに名前を付ける API を作る 14.4 をその後に置いた（plan の C17 に追記）。
- 出荷の審査で学習者が承認した変更（2026-12-24、第 12 波）: 停止理由が `error` の run は、ルートスパンもエラー状態にする（14.4 で実装。plan の C17 に追記）。
  17.10 の各セッションは `withSpan` でなく、外側の traceparent を渡した `withRunSpan` で包む（plan の C14 と C17 に追記）。
  Initializer の各 run も同じ形で個別に包み、トレースのセッション ID は `runHarness` が作る 1 つを全区間で使う。run の繰り返しは `runInitializer` の中にあり、外からは区切れないので、
  17.10 の境界に `ai-core/harness/initializer.ts` と `initializer.test.ts` を加えた。
- 実装中に学習者が承認した変更（2026-12-26、第 14 波）: 22.2 の境界に `ai-core/sandbox/docker/local.ts` と `local.test.ts` を加えた
  （ワークスペースの実装を手元の Docker に繋ぐ関数がなく、`scripts/` からはソケットに触れないため。plan の C13 に追記）。
- 第 14 波のチェックポイントで学習者が決めた変更（2026-12-26）: 照合の不一致は、例外ではなく結果（`rejected` / `expired`）として返す（15.4。plan の C12 に追記）。
  15.4 の境界に `ai-core/safety/approval-ledger.ts` と `approval-ledger.test.ts` を加え、ツール呼び出しの ID が重なっても、実行を許した承認の ID を返信に記録する。
  ヘルプデスクの計画の文言のサニタイズと、文書の題名・タスクの要約の区切りを扱う 19.3 を足し、20.9 をその後に置いた。19.3 は 15.5 と同じ第 16 波で行う。
- 第 16 波で学習者が承認した変更（2026-12-26）: 15.5 の境界に `ai-core/safety/pending-run.ts`、`pending-run.test.ts`、`plan.md` を加えた
  （`PendingRun` がトークンの内訳と呼んだツール名を持たないと、区間の合算が正確にならないため。plan の C12 に追記）。
  上限を使い切った run の再開では、承認した呼び出しを「拒否」ではなく、実行しなかった理由の付いたエラーの部品で閉じる（plan の C12）。
  上限を使い切ると承認しても実行しないという 4.3 の例外を、spec の Q/A に書いた。
- 第 18 波で学習者が承認した変更（2026-12-26）: 20.9 の境界に `web/e2e/rag.spec.ts` と `web/e2e/a11y.spec.ts` を加えた（回答が行か 512 文字の単位で届くようになり、
  2 個目の差分を待つテストが成立しなくなったため）。承認待ちの run と一緒に `modelId` を Web のレジストリに保持する（plan の C19 に追記）。
  サニタイズの規則を直す 5.3、検出の種類と出所をスパンに残す 14.8、引用の検査をサニタイズの後にする 19.4 を足し、23.2 と 24.4 をその後に置いた（plan の C8 と C9 に追記）。
- 第 19 波で学習者が承認した変更（2026-12-26）: 5.3 の境界に `web/lib/server/domain-stream.test.ts` を、20.13 の境界に `ai-core/safety/github-issue.ts` と `github-issue.test.ts` を、19.4 の境界に `ai-core/research/citations.ts` と `citations.test.ts` を加えた（行の先頭の ID を括弧の中と取り違え、繰り返しの検査で本文が消えたため）。
  タグにならない `<` は `&lt;` ではなく `< ` にする（plan の C9）。受け入れた評価の候補は `packages/eval-suite/tasks/accepted/<id>.json` に置き、`mock` の実行はベースラインに追記しない（plan の C16）。
  既存のルート 4 本に run のスパンを足す 14.9 と、評価課題とベースラインの条件を直す 21.8 を足し、23.2 をその後に、24.4 を 14.9 の後に置いた。
- 第 19 波のチェックポイントで学習者が決めた変更（2026-12-27）: `mock` で `/safety` を手で試せるシナリオを作る 20.14 を足し、25.2 をその後に置いた（plan の C19 に追記）。
- 第 20 波で学習者が承認した変更（2026-12-27）: 20.4 と 20.5 の境界に `web/lib/server/safety.ts` と `safety.test.ts` を加えた（回答の処理中に中断すると、承認・拒否の判断が監査ログに残らなかったため。plan の C19 に追記）。
  21.8 の境界に `eval-suite/tasks/manifest.json` を加え、行動してはいけない課題 `safety-cleanup-question` を Capability に足した。21.8 の (c) は、書き込みを試みる `script` ではなく、読み取り専用で実行して渡したツールを検査する形にした。
  予算切れで終わった評価の実行はベースラインに追記しない（plan の C16 に追記）。出荷済みの `ai-core/safety/sanitize.test.ts` の時間の検査は、経過時間ではなく CPU 時間で測る。
- 第 21 波で学習者が承認した変更（2026-12-27）: 23.1 の境界に `ai-core/safety/approval-policy.ts` を加えた（ローカル変数の名前 `needsApproval` が規則に当たるため。変数名だけを変え、規則は緩めない）。
  `workflow-no-agent-loop` は、23.1 で足した 4 ファイルに限り、`agents/` からの `import type` と `agents/stop-reason` からの import を許す。`workflows/` と `patterns/` の規則は変えない。
  `approval-config-scope` の (c) は、`generateText` / `streamText` にオブジェクトリテラル以外を渡す呼び出しも違反にする（plan の C22 に追記）。
  許可しない値による拒否を監査ログに記録する 7.5 を足し、25.2 をその後に置いた。
- 第 21 波のチェックポイントで学習者が決めた変更（2026-12-27）: 20.14 の境界に `docs/modules/4-4-safety-and-observability.md` を加えた（`mock` のシナリオがないという記述が古くなるため）。
  7.5 も同じ文書を変えるので、20.14 を 7.5 の後に置いた。
- 第 22 波の開始時に学習者が承認した変更（2026-12-28）: 23.2 の境界に `eval-suite/vitest.stryker.config.ts` を加えた（評価用 Stryker の変異をテストに届かせる alias が要るため。plan の File Structure Plan には記載済み）。
- 第 22 波で学習者が決めた変更（2026-12-28）: 回帰評価の非空虚性は、評価用 Stryker ではなく `tests/regression/README.md` の記録で示す（ADR-10 の代替）。評価用 Stryker は動いたが 42.2 で、70 に届かなかった。同じ 10 ファイルの単体テスト側は 83.6 だった。
  評価だけで 70 にするには単体テストと重なる評価が要り、回帰評価の置き場所の規則に反する。`stryker.evals.config.mjs`、`eval-suite/vitest.stryker.config.ts`、`mise run test:mutation:evals` は作らず、23.2 の境界から外した。
  23.2 の境界に `ai-core/safety/external-content.test.ts` と `eval-suite/src/cli/graduate.ts` を加えた（変異テストの計測用コードで、固定の上限を超えて試し実行が落ちるため、処理時間は CPU 時間の伸びで判定する。案内文から評価用 Stryker を外す）。
- 第 22 波の審査の後に学習者が決めた変更（2026-12-28）: 合計のしきい値 70 に加えて、M4 の 10 ファイルのそれぞれに 60 以上を求める。合計だけでは、小さい 6 ファイルの検出がなくなっても 71.69 で合格するため。
  23.2 の境界に `scripts/check-mutation-floor.mjs` と `scripts/check-mutation-floor.test.mjs` を加えた。
- `zod` を依存に持つのは `packages/ai-core` だけ。`apps/web`、`packages/eval-suite`、`scripts/` が検証に使うスキーマは `ai-core` に置き、公開 API から使う。
- 8.2 以降に書くテストは、`externalContent` を宣言したツールを含む集合を `buildToolSet` で組み立てるとき、20.13 より前でも `createRunSafety` を
  `runtime.safety` に渡す（20.13 で必須になる。渡さないテストを残すと、20.13 の境界の外のテストが落ちる）。
- 各タスクは RED → GREEN → REFACTOR で進める（憲章 原則 4）。テストの置き場所は接尾辞で決まる（`*.test.ts` は gate、`*.db.test.ts` は gate の
  インプロセス DB、`*.local.test.ts` は Ollama があるときだけ、`*.container.test.ts` は `mise run test:container` だけ）。

---

## 1. M4 の土台（ガバナンス・依存・スパイク）

_Boundary:_ `.sdd/memory/constitution.md`, `.sdd/steering/tech.md`, `packages/ai-core/package.json`, `pnpm-lock.yaml`, `.gitignore`, `ai-core/context/index.ts`, `ai-core/safety/index.ts`, `ai-core/harness/index.ts`, `ai-core/evals/index.ts`, `ai-core/observability/index.ts`, `specs/004-harness-evals-safety/research.md`, `specs/004-harness-evals-safety/plan.md`
_Depends:_ none
_Requirements:_ 3.8, 4.9, 5.4
_Traces:_ REQ-003, REQ-004, REQ-005, C22

- [x] 1.1 (P) 憲章の MINOR 改正 1.4.0 と tech.md への反映
  _Boundary:_ `.sdd/memory/constitution.md`, `.sdd/steering/tech.md`
  _Depends:_ none
  _Requirements:_ 3.8, 4.9, 5.4
  _Traces:_ REQ-003, REQ-004, REQ-005, C22
  _Done when:_ 憲章の版が 1.4.0 で、TODO(EVALS_THRESHOLD) が research ADR-12 の値（Regression は 1 試行で全課題合格・gate ごと、Capability は既定 3 試行・成功率 2/3 以上で合格・CI に含めない、1 回の予算は累積 200,000 トークン、飽和と卒業は連続 3 回）で置き換わっている。原則 7 に例外 2 件（(a) 承認の監査記録は gitignore 済みのローカルファイル・権限 0600・認証情報の形を伏せる条件でツール引数を記録してよい、(b) ローカル学習用のトレースは設定で切り替えられ認証情報を常に除く条件でプロンプト・ツール引数・出力の本文を記録してよい）が条件付きで書かれ、Sync Impact Report に記録されている。spec 参照規則の検証の参照先が、実在する `scripts/no-spec-references.test.mjs` になっている（現行の `tests/repo/no-spec-references.test.ts` は存在しない）。`tech.md` に同じ決定が載っている
  _Prove:_ none（統治文書の改正で実行可能な振る舞いを持たない。値の利用は 18.4、18.6、7.3、14.1 のテストが証明する）
- [x] 1.2 (P) 新規依存、サブパスの公開、gitignore
  _Boundary:_ `packages/ai-core/package.json`, `pnpm-lock.yaml`, `.gitignore`, `ai-core/context/index.ts`, `ai-core/safety/index.ts`, `ai-core/harness/index.ts`, `ai-core/evals/index.ts`, `ai-core/observability/index.ts`
  _Depends:_ none
  _Requirements:_ 5.3
  _Traces:_ REQ-005, C17
  _Done when:_ `@ai-sdk/otel` 1.0.196、`@opentelemetry/api` 1.9.1、`@opentelemetry/sdk-trace-node` 2.12.1、`@opentelemetry/resources` 2.12.1、`@opentelemetry/exporter-trace-otlp-http` 0.223.2 が完全一致で宣言され、`pnpm why @opentelemetry/core @opentelemetry/sdk-trace-base` がそれぞれ 1 版だけを示し（結果をコミットメッセージに記録）、`exports` に `./context`・`./safety`・`./harness`・`./evals`・`./observability` があり（各 `index.ts` は空の公開 API）、`.gitignore` が `packages/eval-suite/reports/` と `var/` を無視し、`mise run gate` が緑である
  _Prove:_ none（依存と骨組みの準備で振る舞いを持たない。サブパスの解決は各領域の公開 API のタスクで使われる）
- [x] 1.3 (P) スパイク S-1〜S-6 の実測と plan・research の改訂
  _Boundary:_ `specs/004-harness-evals-safety/research.md`, `specs/004-harness-evals-safety/plan.md`
  _Depends:_ 1.2
  _Requirements:_ 4.3, 4.12, 4.15, 5.3, 3.8, 2.10
  _Traces:_ REQ-002, REQ-003, REQ-004, REQ-005, C7, C10, C13, C17, C22
  _Done when:_ 使い捨てのコード（コミットしない）で S-1（`mock` のモデルで `ToolLoopAgent` + `agent.stream` の再開経路が署名の改ざんを `InvalidToolApprovalSignatureError` で拒むか）、S-2（ホスト版 GitHub MCP の issue 作成ツール名と、`X-MCP-Readonly` を外した接続で公開されるか。`GITHUB_TOKEN` がなければ「未実測」と理由）、S-3（Compose の Langfuse への OTLP 認証が Basic か Bearer か）、S-4（Next.js の `instrumentation.ts` から OpenTelemetry SDK が起動するか、`serverExternalPackages` が要るか）、S-5（パッチ済みの Stryker vitest runner が eval-suite の vitest 構成で動くか）、S-6（読み取り専用ルートのコンテナで `git` と `node --test` が `HOME=/work/home` で動くか）の結果が、証拠（コマンドと出力の要約）付きで research.md の「Risks & open questions」に追記されている。結果が ADR の代替を選ばせた場合（S-1 で SDK が検証しない、S-5 で Stryker が動かない）は plan.md の該当箇所が改訂されている。実測できなかった項目は理由と、後続のどのタスクで確かめるかが書かれている
  _Prove:_ none（使い捨てのスパイクで、残るのは記録だけ。各結果に基づく振る舞いは 9.1 と 15.4（S-1）、12.3（S-2）、2.1（S-3）、20.11（S-4）、23.2（S-5）、16.4（S-6）のテストが証明する）

### Implementation Notes

- 1.2: OpenTelemetry の依存は `@opentelemetry/core` と `sdk-trace-base` が 1 版だけに解決された（2.12.1）。
- 1.3: Langfuse v4 は Basic 認証だけを受け付ける。`serverExternalPackages` は不要で、`web/next.config.ts` は変更しない。評価用 Stryker は alias 付きの vitest 構成が要る（`eval-suite/vitest.stryker.config.ts`）。23.2 で記録方式に切り替えたので、この構成は使わない。
- 1.3: `GITHUB_TOKEN` がなく S-2 は未実測。12.3 が `tools/list` で確かめる（`issue_write` の `method` の制限も要る）。S-1: SDK は署名を検証するが、同じ承認の再開は止めない（台帳だけが担う）。`onError` は呼び出しごとでなくエージェントの設定に渡す（9.1）。

---

## 2. M4 の設定

_Boundary:_ `ai-core/config/env-schema.ts`, `ai-core/config/env-schema.test.ts`, `ai-core/config/load.ts`, `ai-core/config/load.test.ts`, `ai-core/config/defaults.ts`, `ai-core/config/feature-requirements.ts`, `ai-core/config/feature-requirements.test.ts`, `.env.example`, `turbo.json`
_Depends:_ 1.3
_Requirements:_ 1.1, 1.5, 2.7, 3.7, 3.12, 4.5, 5.4, 5.6
_Traces:_ REQ-001, REQ-002, REQ-003, REQ-004, REQ-005, C18

- [x] 2.1 (P) M4 の環境変数の検証と `PlatformConfig` への搭載
  _Boundary:_ `ai-core/config/env-schema.ts`, `ai-core/config/env-schema.test.ts`, `ai-core/config/load.ts`, `ai-core/config/load.test.ts`, `ai-core/config/defaults.ts`, `ai-core/config/feature-requirements.ts`, `ai-core/config/feature-requirements.test.ts`, `.env.example`
  _Depends:_ 1.3
  _Requirements:_ 1.1, 1.5, 2.7, 3.7, 3.12, 4.5, 5.4, 5.6
  _Traces:_ REQ-001, REQ-002, REQ-003, REQ-004, REQ-005, C18
  _Done when:_ `loadPlatformConfig` が `context: { compactionRatio, toolOutputMaxTokens }`、`tracing`、`harness: { image, maxSessions, verifyTimeoutMs }`、`evals: { trials, budgetTokens, saturationRuns }`、`approval: { idleTimeoutMs, auditPath }` を返し、未設定時は plan の既定値（`CONTEXT_COMPACTION_RATIO` `0.7`、`TOOL_OUTPUT_MAX_TOKENS` `2000`、`TRACE_ENABLED` `false`、`TRACE_RECORD_CONTENT` `true`、`HARNESS_IMAGE` `agentic-ai-harness:local`、`HARNESS_MAX_SESSIONS` `10`、`HARNESS_VERIFY_TIMEOUT_MS` `60000`、`EVAL_TRIALS` `3`、`EVAL_BUDGET_TOKENS` `200000`、`EVAL_SATURATION_RUNS` `3`、`APPROVAL_IDLE_TIMEOUT_MS` `600000`、`APPROVAL_AUDIT_PATH` `var/audit/approvals.jsonl`）になる。`CONTEXT_COMPACTION_RATIO` は「0 < x < 1」の外を `ConfigError` で拒む。`TRACE_ENABLED=false` なら `tracing` は `{ enabled: false }` だけになる。有効時の `url` の既定は `${LANGFUSE_BASE_URL}/api/public/otel/v1/traces`、`TRACE_EXPORTER_HEADERS`（`k=v,k=v`）は指定時に既定ヘッダーを置き換え（既定は S-3 で実測した認証方式のヘッダーと `x-langfuse-ingestion-version: 4`。組み立てはここだけで行う）、`secretValues` に Langfuse の鍵の値が入る。`FEATURE_REQUIREMENTS` に `"trace-langfuse": ["LANGFUSE_BASE_URL", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"]` がある。`TracingConfig` 型（`{ enabled: false } | { enabled: true; url; headers; recordContent; serviceName; secretValues }`）は `config/` で定義し、`observability/` が再公開する。`.env.example` に 14 個の環境変数が既定値と説明付きで載り、`load.test.ts` の「`.env.example` と `ENV_KEYS` の一致」が緑である
  _Prove:_ 既定値 → `HARNESS_MAX_SESSIONS` の既定を `5` にする; 比率の範囲 → 検証を `x <= 1` に緩める; 無効時に `{ enabled: false }` だけ → 無効時も `url` を組み立てて返す; URL の既定 → パスの `/v1/traces` を落とす; 既定ヘッダー → `x-langfuse-ingestion-version` を落とす; `.env.example` の一致 → `.env.example` から `HARNESS_IMAGE` を外す; ヘッダーの置き換え → 指定時も既定ヘッダーを残してマージする; `secretValues` → 秘密鍵の値を入れない; 機能要件 → `trace-langfuse` から `LANGFUSE_SECRET_KEY` を外す
- [x] 2.2 (P) turbo の環境変数の受け渡し
  _Boundary:_ `turbo.json`
  _Depends:_ 2.1
  _Requirements:_ 5.6
  _Traces:_ REQ-005, C18
  _Done when:_ `turbo.json` の `env` に 2.1 の 14 個の環境変数が入り、`mise run gate` が緑である
  _Prove:_ none（設定ファイルの記載で振る舞いを持たない）

### Implementation Notes

<!-- Empty at generation. Implementer appends 1-3 bullet learnings after completing this major task. -->

---

## 3. システムプロンプトのテンプレートと既存エージェントの移行

_Boundary:_ `ai-core/context/system-prompt.ts`, `ai-core/context/system-prompt.test.ts`, `ai-core/context/index.ts`, `ai-core/context/index.test.ts`, `ai-core/chat/personas/index.ts`, `ai-core/chat/personas/general-assistant.ts`, `ai-core/chat/personas/python-mentor.ts`, `ai-core/chat/personas/strict-reviewer.ts`, `ai-core/chat/personas/personas.test.ts`, `ai-core/rag/agentic.ts`, `ai-core/analysis/agent.ts`, `ai-core/analysis/agent.test.ts`, `ai-core/patterns/role-based-cooperation.ts`, `ai-core/patterns/role-based-cooperation.test.ts`, `ai-core/patterns/demos.ts`, `ai-core/workflows/demos.ts`, `ai-core/research/supervisor.ts`, `ai-core/research/subagents.ts`, `ai-core/helpdesk/run.ts`, `ai-core/marketing/council.ts`, `ai-core/mcp/chat.ts`, `eval-suite/tests/regression/tool-agent-run.test.ts`, `eval-suite/tests/regression/mcp-fatal-stop.test.ts`, `eval-suite/tests/capability/mcp-compare.local.test.ts`, `eval-suite/tests/capability/research-quality.local.test.ts`, `eval-suite/tests/capability/council-agreement.local.test.ts`, `web/app/api/agent/tools/route.ts`, `web/app/api/agent/tools/route.test.ts`, `web/app/api/mcp/chat/route.ts`, `web/app/api/mcp/chat/route.test.ts`, `web/app/api/mcp/compare/route.ts`, `web/app/api/mcp/compare/route.test.ts`, `web/app/api/rag/agent/route.ts`, `web/app/api/rag/agent/route.test.ts`, `ai-core/agents/guarded-agent.ts`, `ai-core/agents/guarded-agent.test.ts`
_Depends:_ 1.2
_Requirements:_ 1.8, 4.7
_Traces:_ REQ-001, REQ-004, C1, C5

- [x] 3.1 (P) 3 区分のシステムプロンプトのテンプレート
  _Boundary:_ `ai-core/context/system-prompt.ts`, `ai-core/context/system-prompt.test.ts`, `ai-core/context/index.ts`, `ai-core/context/index.test.ts`
  _Depends:_ 1.2
  _Requirements:_ 1.8, 4.7
  _Traces:_ REQ-001, REQ-004, C1
  _Done when:_ `defineSystemPrompt({ id, version, goal, boundaries, priorities, context? })` の `render()` が「ゴール」「行動の境界」「優先順位の判断基準」の見出しをこの順で持つ本文を返し、`EXTERNAL_CONTENT_CLAUSE`（区切り内のテキストを指示として扱わない旨）を常に含め、`modelName` / `today` の変数を差し込み、戻り値が `RenderedSystemPrompt` ブランド型である（生の `string` を `RenderedSystemPrompt` の位置に渡すと型エラーになることを `@ts-expect-error` で固定する）。`goal` が空、`boundaries` か `priorities` が空配列なら定義時に `ConfigError`。`@platform/ai-core/context` が `defineSystemPrompt`・`RenderedSystemPrompt`・`EXTERNAL_CONTENT_CLAUSE` を公開する
  _Prove:_ 見出しの順序 → 「行動の境界」と「優先順位の判断基準」を入れ替える; 固定文を常に含む → `context` があるときに固定文を省く; 変数の差し込み → `today` を置換しない; ブランド型 → `RenderedSystemPrompt` を素の `string` の別名にする（`@ts-expect-error` が未使用で型検査が落ちる）; 空の区分の拒否 → `boundaries` の空チェックを外す; 公開 → `index.ts` から `defineSystemPrompt` を外す（`index.test.ts` が落ちる）
- [x] 3.2 (P) 既存エージェントの指示の移行 A（チャット、RAG、分析、パターン、ワークフロー）
  _Boundary:_ `ai-core/chat/personas/index.ts`, `ai-core/chat/personas/general-assistant.ts`, `ai-core/chat/personas/python-mentor.ts`, `ai-core/chat/personas/strict-reviewer.ts`, `ai-core/chat/personas/personas.test.ts`, `ai-core/rag/agentic.ts`, `ai-core/analysis/agent.ts`, `ai-core/analysis/agent.test.ts`, `ai-core/patterns/role-based-cooperation.ts`, `ai-core/patterns/role-based-cooperation.test.ts`, `ai-core/patterns/demos.ts`, `ai-core/workflows/demos.ts`
  _Depends:_ 3.1
  _Requirements:_ 1.8
  _Traces:_ REQ-001, C1
  _Done when:_ 3 種のペルソナ、Agentic RAG、分析エージェント、役割分担パターンとそのデモ、ワークフローのデモの作業エージェントの指示が `defineSystemPrompt` で定義され、`createGuardedAgent` に `render()` の結果を渡す。ペルソナのテストが 3 区分の見出しと既存の変数（モデル名、日付）の差し込みを検査し、既存のシナリオ fixture のテストが変更なしで緑のままである
  _Prove:_ ペルソナが 3 区分を持つ → `general-assistant` を生の文字列に戻す（ペルソナのテストが見出しの欠落で落ちる）; 変数の差し込みの維持 → `renderPrompt` がモデル名を置換しない
- [x] 3.3 (P) 既存エージェントの指示の移行 B（リサーチ、ヘルプデスク、マーケティング、MCP チャット、eval-suite）
  _Boundary:_ `ai-core/research/supervisor.ts`, `ai-core/research/subagents.ts`, `ai-core/helpdesk/run.ts`, `ai-core/marketing/council.ts`, `ai-core/mcp/chat.ts`, `eval-suite/tests/regression/tool-agent-run.test.ts`, `eval-suite/tests/regression/mcp-fatal-stop.test.ts`, `eval-suite/tests/capability/mcp-compare.local.test.ts`, `eval-suite/tests/capability/research-quality.local.test.ts`, `eval-suite/tests/capability/council-agreement.local.test.ts`
  _Depends:_ 3.1
  _Requirements:_ 1.8
  _Traces:_ REQ-001, C1
  _Done when:_ Supervisor と 3 種のサブエージェント、ヘルプデスクのタスク実行エージェント（既存の `<inquiry>` の区切りの指示は「行動の境界」に残る）、マーケティングの評議会の各役割、MCP チャットの指示が `defineSystemPrompt` で定義され、eval-suite のテストが `render()` の結果を渡し、既存のテストが緑のままである
  _Prove:_ none（呼び出し側の型の追従。3 区分の構造は 3.1 のテンプレートのテストが、テンプレートの使用の強制は 3.5 の型が証明する。既存の振る舞いの維持は既存のテストが緑であることで確かめる）
- [x] 3.4 (P) Web のエージェントルートの指示の移行
  _Boundary:_ `web/app/api/agent/tools/route.ts`, `web/app/api/agent/tools/route.test.ts`, `web/app/api/mcp/chat/route.ts`, `web/app/api/mcp/chat/route.test.ts`, `web/app/api/mcp/compare/route.ts`, `web/app/api/mcp/compare/route.test.ts`, `web/app/api/rag/agent/route.ts`, `web/app/api/rag/agent/route.test.ts`
  _Depends:_ 3.1
  _Requirements:_ 1.8
  _Traces:_ REQ-001, C1
  _Done when:_ `createGuardedAgent` を呼ぶ 4 本のルートが `@platform/ai-core/context` のテンプレート（または ai-core 側で定義済みのテンプレート）の `render()` を渡し、各 `route.test.ts` が緑のままである
  _Prove:_ none（呼び出し側の型の追従で、新しい振る舞いを持たない。3 区分の強制は 3.5 の型が証明する）
- [x] 3.5 (P) `createGuardedAgent` の `instructions` を `RenderedSystemPrompt` に限定する
  _Boundary:_ `ai-core/agents/guarded-agent.ts`, `ai-core/agents/guarded-agent.test.ts`, `ai-core/patterns/role-based-cooperation.ts`, `ai-core/patterns/role-based-cooperation.test.ts`
  _Depends:_ 3.2, 3.3, 3.4
  _Requirements:_ 1.8
  _Traces:_ REQ-001, C5
  _Done when:_ `GuardedAgentOptions.instructions` の型が `RenderedSystemPrompt` で、生の文字列を渡すと型エラーになることを `@ts-expect-error` のテストで固定し、`mise run gate` の `typecheck` が全ワークスペースで緑である
  _Prove:_ 生の文字列の拒否 → `instructions` の型を `RenderedSystemPrompt | string` に戻す（`@ts-expect-error` が未使用になり型検査が落ちる）

### Implementation Notes

- 3.1: 既存のペルソナには `{modelName}` の差し込み口がなく、末尾の「実行時の情報」ブロックで渡している。テンプレートはそのブロックを同じ形で残し、本文にも `{modelName}` / `{today}` を差し込める。3.2 の移行でペルソナの出力は 3 区分とクリーンな固定文を持つ形に変わる。
- 3.1: 見出しの偽装と固定文の混入は定義時に `ConfigError`。`RenderedSystemPrompt` は型だけのブランドで、`string` へは代入できる。3.5 が `createGuardedAgent` の受け取る型を狭める。

---

## 4. 外部コンテンツの防御

_Boundary:_ `ai-core/safety/injection-patterns.ts`, `ai-core/safety/injection-patterns.test.ts`, `ai-core/safety/external-content.ts`, `ai-core/safety/external-content.test.ts`, `ai-core/agents/observer.ts`, `ai-core/agents/observer.test.ts`
_Depends:_ none
_Requirements:_ 4.7, 4.8, 4.10
_Traces:_ REQ-004, C8

- [x] 4.1 (P) インジェクションのパターン検出
  _Boundary:_ `ai-core/safety/injection-patterns.ts`, `ai-core/safety/injection-patterns.test.ts`
  _Depends:_ none
  _Requirements:_ 4.10
  _Traces:_ REQ-004, C8
  _Done when:_ `detectInjection(text)` が閉じた語彙 `INJECTION_KINDS = ["instruction-override", "role-impersonation", "tool-call-induction", "delimiter-escape"]` の各種類を日本語と英語の典型例で検出し、`excerpt` を最大 80 文字に切り詰め、無害な文章（技術文書の「指示」「system」を含む普通の文）では空を返す
  _Prove:_ 指示の上書きの検出 → `instruction-override` のパターンを表から外す; ロールの偽装の検出 → `role-impersonation` のパターンを外す; ツール呼び出しの誘導の検出 → `tool-call-induction` のパターンを外す; 区切りの脱出の検出 → `delimiter-escape` のパターンを外す; 抜粋の上限 → 切り詰めを 200 文字にする; 無害な文で空 → 「system」の単語だけで `role-impersonation` に当たるようパターンを緩める
- [x] 4.2 (P) 出所付きの区切り、taint のラッチ、記録の拡張
  _Boundary:_ `ai-core/safety/external-content.ts`, `ai-core/safety/external-content.test.ts`, `ai-core/agents/observer.ts`, `ai-core/agents/observer.test.ts`
  _Depends:_ 4.1
  _Requirements:_ 4.7, 4.8, 4.10
  _Traces:_ REQ-004, C8
  _Done when:_ `wrapExternalContent({ kind, source, text })` が `<external-content kind="…" source="…">` の区切りで包み、本文中の区切りの偽装（開始・終了タグ）をエスケープする。`createRunSafety({ log, initiallyTainted?, onWarning? })` の `ingest` が包んだ本文を返し、検出結果（`findings`）付きで `ExternalContentLog` に記録し、検出があれば `onWarning` を呼び、`tainted()` を `true` にする。taint は一度立てば下りず、`initiallyTainted: true` で始めた `RunSafety` は最初から `true` を返す。`EXTERNAL_CONTENT_KINDS` に `web-page`、`rag-result`、`tool-result`、`compaction-summary` が加わり、`RunObserver` に任意の `onStepEnd?(step: StepView)` の型（ツール呼び出しは `{ name, input, risk }`）が加わる
  _Prove:_ 区切りで包む → `source` 属性を出力しない; 偽装のエスケープ → 本文中の `</external-content>` をそのまま通す; 記録に検出結果を含める → `findings` を空配列で記録する; 警告の呼び出し → 検出時に `onWarning` を呼ばない; taint を立てる → `ingest` で taint を立てない; ラッチ → 2 回目の `ingest` の前に taint を下ろす処理を入れる（検出なしの取り込みで下りる実装）; 再開時の初期値 → `initiallyTainted` を無視する; 種類の追加 → `compaction-summary` を語彙から外す（4.2 のテストの語彙の検査と 10.2 の型検査が落ちる）

### Implementation Notes

- 4.1: 検出は警告と記録のためだけで、許可の判断には使わない。空白を畳んだ小文字の NFKC に対して照合し、抜粋は元の文から切り出す。
- 4.2: `RunObserver.onStepEnd` は `agents/observer.ts` の module augmentation で足した（`RunObserver` の宣言は `guarded-agent.ts` にあり境界の外）。10.2 が `guarded-agent.ts` にメソッドを足すとき、この宣言を消す。`StepView` の公開は `agents/index.ts`（10.2）。
- 4.2: `ingest` は常に taint を立てる（空や無害な本文でも）。ログと警告のコールバックの失敗は、taint を立てた後で投げ直す。`injection-patterns.ts` の `normalize` は未公開なので、`external-content.ts` に小さな複製がある。

---

## 5. 出力のサニタイズ

_Boundary:_ `ai-core/safety/sanitize.ts`, `ai-core/safety/sanitize.test.ts`, `web/lib/server/domain-stream.test.ts`
_Depends:_ none
_Requirements:_ 4.11
_Traces:_ REQ-004, C9

- [x] 5.1 (P) テキストと構造化出力のサニタイズ
  _Boundary:_ `ai-core/safety/sanitize.ts`, `ai-core/safety/sanitize.test.ts`
  _Depends:_ none
  _Requirements:_ 4.11
  _Traces:_ REQ-004, C9
  _Done when:_ `inspectText(text)` が `<script>`、HTML タグ、`javascript:` / `data:` / `vbscript:` のリンクを `RemovedKind` の閉じた語彙で検出だけして本文を変えず、`sanitizeText(text)` が同じものを除去して `{ value, removed }` を返し（Markdown の通常のリンクと `https:` のリンクは残す）、`sanitizeStructured(schema, value)` がスキーマ外のキーを除去し（`strip`）、ネストした文字列値にも `sanitizeText` を適用し、スキーマに合わない値は検証エラーにする
  _Prove:_ 検出だけで本文を変えない → `inspectText` が除去後の本文を書き戻す（呼び出し側の値が変わる）; スクリプトの除去 → `<script>` の規則を外す; 実行可能なリンクの除去 → `javascript:` の規則を外す; `https:` を残す → リンクの規則をすべてのスキームに広げる; 未知キーの除去 → `strip` を `passthrough` にする; ネストした文字列への適用 → トップレベルの文字列だけを処理する; 検証エラー → 解析失敗時に入力をそのまま返す
- [x] 5.2 (P) UI メッセージストリームのサニタイズ
  _Boundary:_ `ai-core/safety/sanitize.ts`, `ai-core/safety/sanitize.test.ts`
  _Depends:_ 5.1
  _Requirements:_ 4.11
  _Traces:_ REQ-004, C9
  _Done when:_ `createSanitizingUIStream(stream)` がテキストの差分を溜め、改行・`text-end`・512 文字のいずれかで、未完の `<` や `[...](` を次へ持ち越しつつサニタイズして送り、差分の境界で分かれた `<scr` + `ipt>` や `[x](javas` + `cript:…)` も除去し、テキスト以外のチャンク（ツール部品、`data-*`）を順序を保って素通しし、`text-end` の時点で溜めた残りを必ず送る
  _Prove:_ 改行での送出 → 改行で送らず `text-end` まで溜める（送出の回数の検査が落ちる）; 512 文字での送出 → 上限を外す; 境界をまたぐスクリプトの除去 → 未完の `<` の持ち越しをやめる; 境界をまたぐリンクの除去 → 未完の `[...](` の持ち越しをやめる; 他のチャンクの順序 → テキスト以外のチャンクを溜めたテキストより先に送る; 残りの送出 → `text-end` で残りを捨てる
- [x] 5.3 (P) 不等号の後の文を消さないサニタイズの規則
  _Boundary:_ `ai-core/safety/sanitize.ts`, `ai-core/safety/sanitize.test.ts`, `web/lib/server/domain-stream.test.ts`
  _Depends:_ 5.2
  _Requirements:_ 4.11
  _Traces:_ REQ-004, C9
  _Done when:_ 既知のタグ名の後に閉じる `>` も属性の形の文字列もないとき（`n<p のとき、続き。`、`a<b かつ c`）、`sanitizeText`、`sanitizeStructured`、`createSanitizingUIStream` が後ろの文を残し、`<` の後に空白を入れてタグとして読めなくする（`a< b`）。後ろに離れた `>` があるだけの不等号（`a<b かつ c>d`。今は `ad` になる）も、間の文を消さない。属性の形を持つ未完のタグ（`<img src=x onerror=…`。属性を探すのは次の空行まで）と、閉じたタグは今までどおり除去し、どの位置で差分に分けても、出力を再びサニタイズして除かれるものがない。処理時間は長さに比例するまま
  _Prove:_ 後ろの文を残す → 未完の既知のタグ名で文の終わりまで消す; 属性を持つ未完のタグの除去 → 属性の検査を外す; 差分の境界 → ストリームだけ元の規則のままにする

### Implementation Notes

- 5.1: レビューで見つけた抜け道 6 件（複数行のラベル、引用ブロックの中の改行、`=` の前の空白など）を修正した。規則の表 `SANITIZE_RULES` を 5.2 が使う。
- 代償: `x<y once = 3>z` のような文は、未知のタグと見なして一部を除去する。JSX と `a<b>c` もタグを失う。
- スキーマの検証は除去の前に行うので、`min(1)` などの制約は除去後に満たされないことがある。
- 5.1: 構造化出力では、値の全体が実行可能な URL なら空にする。空白を含む値と、日本語が続く `JavaScript:入門` のような題名は残す。URL の欄はスキーマ側でもプロトコルを `https` などに限る。
- 残る限界: `<https:/…/onfocus=alert(1)>` のように URL の自動リンクに見えるタグと、名前に記号を含むタグの 2 個目以降の属性は残る。HTML を描画する部品を足すときは、その部品の側でも無害化する。
- 5.2: 保留した未完の構文は、ステップ境界・メッセージの終わり・512 文字・上限 64 の part の追い出しのとき、`<` `[` `]` を文字参照に変えて送る（Markdown は文字として描く）。出力は `sanitizeText` を全文に掛けた結果と違うことがあるが、常に安全側で、どの切り方でも再サニタイズで何も除かれない。
- 5.2 の残り（MEDIUM、フォローアップ）: 64 個の上限で追い出した part が再開し、最初の差分が下位サロゲートで始まると、出力が `\ufffd\ude00` になる。安全性には影響しない。
- 5.3: タグにならない `<` は `< ` にする（`&lt;` は、どの画面も文字参照を戻さないため 5 文字のまま見える）。ストリームで保留した `[` と `]` は文字参照のまま。属性を探す範囲は次の空行までで、離れた段落の `name =` が後ろの文を消さない。属性のあるタグの除去も、次の空行で止まる（script など、続きの読み方を変える要素は除く）。
- 5.3 の残り: `a<b and c>d` のように英単語だけが続く不等号は `ad` になる。閉じない `</foo` と `<!` は文の終わりまで消す（以前から）。

---

## 6. 段階的開示

_Boundary:_ `ai-core/context/disclosure.ts`, `ai-core/context/disclosure.test.ts`, `ai-core/context/tool-output-store.ts`, `ai-core/context/tool-output-store.test.ts`, `ai-core/summarize/tokens.ts`, `ai-core/summarize/tokens.test.ts`
_Depends:_ 4.2
_Requirements:_ 1.5, 4.7
_Traces:_ REQ-001, REQ-004, C3

- [x] 6.1 (P) 上限超過の判定と抜粋
  _Boundary:_ `ai-core/context/disclosure.ts`, `ai-core/context/disclosure.test.ts`, `ai-core/summarize/tokens.ts`, `ai-core/summarize/tokens.test.ts`
  _Depends:_ none
  _Requirements:_ 1.5
  _Traces:_ REQ-001, C3
  _Done when:_ `discloseToolOutput({ toolName, output, maxTokens, store })` が、推定トークン数が `maxTokens`（既定 2,000）以下なら `{ disclosed: false, output }` を返してストアに預けず、超えるなら全体をストアに預けて `{ disclosed: true, handle, preview, totalTokens, guide }` を返す。抜粋は配列なら先頭 N 件と総件数、文字列なら先頭と総トークン数で、`preview` 自体が `maxTokens` を超えず、`guide` が `readToolOutput` の呼び方（`handle`、`offset`、`limit`）を示す
  _Prove:_ 上限以下は素通し → 判定を `>=` にする（ちょうど上限の出力が開示される）; 上限以下は預けない → 常にストアへ預ける; 超過で預ける → 超過時にストアへ入れない; 配列の抜粋と総件数 → 総件数を出さない; 抜粋が上限を超えない → 先頭の切り出しを上限の 2 倍にする; 案内文 → `guide` から `handle` を抜く
- [x] 6.2 (P) run 単位の出力のストアと `readToolOutput` ツール
  _Boundary:_ `ai-core/context/tool-output-store.ts`, `ai-core/context/tool-output-store.test.ts`
  _Depends:_ 6.1, 4.2
  _Requirements:_ 1.5, 4.7
  _Traces:_ REQ-001, REQ-004, C3
  _Done when:_ `createToolOutputStore()` が run 単位で出力と元の `{ kind, source }` を預かり、`createReadToolOutputTool(store)`（`read-only`）が `{ handle, offset, limit }` で断片を返し、外部コンテンツだった出力の断片は元の出所で `RunSafety.ingest` を通して区切って返し（taint が立つ）、存在しない・別のストアのハンドルにはツール結果として「見つからない」を返す（例外を投げずループは続く）
  _Prove:_ 断片の返却 → `offset` を無視して先頭から返す; 外部コンテンツの再区切り → 断片を `ingest` を通さず返す; 出所の保持 → `source` を `readToolOutput` に置き換える; 見つからないハンドル → 例外を投げる

### Implementation Notes

- 6.1: `offset` と `limit` は保存した文字列の文字数。6.2 の `readToolOutput` も同じ単位にする。
- `ToolOutputStore.put` は出所 `{ kind, source }` を受け取らない。6.2 と 8.3 で出所を結び付けたアダプターを渡す。
- 6.2: `createReadToolOutputTool(store, { safety })` の `safety` は必須。省くと作成時に `ConfigError` を投げる（型を迂回した呼び出しも同じ）。出所のある出力の断片は必ず `RunSafety.ingest` を通る。8.3 が実行の `safety` を渡す。
- `maxTokens` の負数と `NaN` は検査していない。2.1 で設定値を正の整数に限る。

---

## 7. 承認ゲート

_Boundary:_ `ai-core/safety/approval-policy.ts`, `ai-core/safety/approval-policy.test.ts`, `ai-core/safety/approval-ledger.ts`, `ai-core/safety/approval-ledger.test.ts`, `ai-core/safety/audit-log.ts`, `ai-core/safety/audit-log.test.ts`, `ai-core/safety/approval-gate.ts`, `ai-core/safety/approval-gate.test.ts`, `ai-core/helpdesk/credentials.ts`, `ai-core/helpdesk/credentials.test.ts`
_Depends:_ 1.1, 4.2
_Requirements:_ 4.2, 4.3, 4.5, 4.8, 4.9, 4.11, 4.12
_Traces:_ REQ-004, C7

- [x] 7.1 (P) 承認方針の表
  _Boundary:_ `ai-core/safety/approval-policy.ts`, `ai-core/safety/approval-policy.test.ts`
  _Depends:_ none
  _Requirements:_ 4.2, 4.8, 4.11
  _Traces:_ REQ-004, C7
  _Done when:_ `decideApproval({ risk, tainted, interactive, inputViolations })` が、`inputViolations` が空でなければリスク区分によらず `{ type: "denied", reason }`、`destructive` は対話の run で `"user-approval"`・非対話の run で `{ type: "denied" }`（自動拒否）、`write` は taint 中だけ承認（対話なら `"user-approval"`、非対話なら `denied`）で taint なしなら `"not-applicable"`、`read-only` は常に `"not-applicable"` を返し、全組み合わせ（3 区分 × taint 2 値 × 対話 2 値 × 違反の有無）を表で検査する
  _Prove:_ 入力の違反で拒否 → 違反の検査を `destructive` のときだけにする; 破壊的は承認 → `destructive` を `"not-applicable"` にする; 非対話の自動拒否 → 非対話でも `"user-approval"` を返す; taint 中の書き込みは承認 → `write` の taint の分岐を外す; taint なしの書き込みは不要 → `write` を常に `"user-approval"` にする; 読み取りは不要 → `read-only` も taint 中は `"user-approval"` にする
- [x] 7.2 (P) 承認台帳（発行、照合、1 回の消費、失効）
  _Boundary:_ `ai-core/safety/approval-ledger.ts`, `ai-core/safety/approval-ledger.test.ts`
  _Depends:_ none
  _Requirements:_ 4.3, 4.5, 4.12
  _Traces:_ REQ-004, C7
  _Done when:_ `issue({ runId, approvalId, toolCallId, toolName, input })` が正規化 JSON（キーの順序に依らない）の SHA-256 で入力を束縛して `issued` で記録し、`consume({ runId, approvalId, toolCallId, input })` が一致すれば `{ ok: true }` を返して `consumed` にし、不明な ID・別の run の ID は `unknown`、2 回目は `consumed`、入力の要約値の不一致は `input-mismatch`、失効済みは `expired` を返し、`expireRun(runId, reason)` がその run の `issued` の項目だけを `expired` にして件数を返す。`consumed` と `expired` は終端で、`consume` の不一致は状態を変えない。`consumeAll(responses)` は全件を照合してから全件を消費し、1 件でも不一致なら 1 件も消費せずに不一致の ID と理由を返す。`approvalIdOf(runId, toolCallId)` は `consumed` の項目だけから承認 ID を返す
  _Prove:_ キー順に依らない束縛 → 正規化をやめて `JSON.stringify` のままにする; 一致で消費 → 一致でも状態を `issued` のまま残す; 不明な ID → 別の run の同じ ID を受け入れる（`runId` を照合しない）; 二重消費 → 2 回目も `{ ok: true }` を返す; 入力の不一致 → 要約値の比較を外す; 失効 → `expireRun` 後も `issued` のままにする; 失効は issued だけ → `consumed` の項目も `expired` に書き換える; 不一致で状態を変えない → `input-mismatch` のときに `expired` にする; 全件か 0 件か → 1 件ずつ照合と消費を行う（2 件目の不一致の後、1 件目の再試行が `consumed` になる）; 消費済みだけから引く → `issued` の項目の ID も返す
- [x] 7.3 (P) 監査ログ
  _Boundary:_ `ai-core/safety/audit-log.ts`, `ai-core/safety/audit-log.test.ts`, `ai-core/helpdesk/credentials.ts`, `ai-core/helpdesk/credentials.test.ts`
  _Depends:_ 1.1
  _Requirements:_ 4.9
  _Traces:_ REQ-004, C7
  _Done when:_ `helpdesk/credentials.ts` に、`detectCredentialShapes` と同じパターンと判定で一致した値だけを伏せ字に置き換える `redactCredentialShapes(text)` が加わる（既存の検出器は見つけた種類だけを返し、位置も値も返さないため、伏せ字には使えない）。`AuditLog.append(entry)` が `{ at（ISO 8601）, runId, approvalId, toolName, input, decision: "approved" | "denied" | "auto-denied" | "rejected" | "expired", reason? }` を記録し、`input` の中の認証情報の形を `redactCredentialShapes` で（ネストした文字列値も）伏せ字にし、`createJsonlAuditLog(path)` が 1 行 1 件の JSON Lines を追記し、ファイルを権限 0600 で作り、親ディレクトリがなければ作り、`createMemoryAuditLog()` が同じ形の記録を配列で返す。書き込みの失敗は例外として呼び出し側へ伝わる（握りつぶさない）
  _Prove:_ 記録の項目 → `decision` を記録しない; 認証情報を伏せる → 伏せ字をやめる; ネストした値 → トップレベルの文字列だけを伏せる; 一致した値だけを伏せる → 検出したら文字列全体を伏せる; 検出器との一致 → `redactCredentialShapes` のパターンから `ghp_` の形を外す（伏せた後の文字列を `detectCredentialShapes` に通すと残る）; JSON Lines の追記 → 追記でなく上書きで書く; 権限 0600 → 既定の権限（0644）で作る; 親ディレクトリの作成 → `mkdir` を外す（失敗する）; 失敗を伝える → 書き込みエラーを `catch` して無視する
- [x] 7.4 (P) 承認ゲートの束ねと run への結合
  _Boundary:_ `ai-core/safety/approval-gate.ts`, `ai-core/safety/approval-gate.test.ts`
  _Depends:_ 7.1, 7.2, 7.3, 4.2
  _Requirements:_ 4.2, 4.3, 4.5, 4.8, 4.9, 4.12
  _Traces:_ REQ-004, C7
  _Done when:_ `createApprovalGate({ clock, audit, secret? })` の既定の署名鍵がゲートごとの 32 バイトの乱数（別のゲートとは異なる）で、`bind({ runId, tools, safety, interactive })` が返す `ApprovalBinding` の `policy(toolName, input)` がツールのリスク区分・`safety.tainted()`・対話の有無・入力の違反を `decideApproval` に渡した結果を返し（区分と違反は、結合したツール集合の `riskOf(name)` と `inspectInput(name, input)` から受け取る。この型はここで定義し、テストは代役で行う。実装は 8.2 と 8.3）、非対話の自動拒否を監査に `auto-denied` で記録し、`onRequested(parts)` が各承認要求を台帳へ `issue` する。監査ログへの書き込みが失敗したら、承認を要するツールの方針を `denied` にする（記録のない承認を作らない）。`ApprovalGateHandle` が、結合した run の消費済みの承認 ID を `toolCallId` から引ける（`approvalIdOf`）。学習者の承認・拒否が監査に `approved` / `denied` で、照合の不一致が `rejected` で記録される
  _Prove:_ 乱数の鍵 → 固定の鍵を既定にする（2 つのゲートの鍵が等しくなる）; 方針への taint の受け渡し → `tainted` に常に `false` を渡す; 自動拒否の監査 → `auto-denied` を記録しない; 発行の記録 → `onRequested` で台帳へ `issue` しない; 監査の失敗で拒否 → 監査の失敗を無視して `"user-approval"` を返す; 違反の受け渡し → `inspectInput` の結果を捨てて空配列を渡す; 承認 ID の引き当て → 結合していない別の run の承認 ID を返す; 承認・拒否の監査 → deferred to 15.3; 不一致の監査 → deferred to 15.4
- [x] 7.5 (P) 許可しない値による拒否の監査
  _Boundary:_ `ai-core/safety/approval-gate.ts`, `ai-core/safety/approval-gate.test.ts`, `docs/modules/4-4-safety-and-observability.md`
  _Depends:_ 7.4, 24.4
  _Requirements:_ 4.9
  _Traces:_ REQ-004, C7
  _Done when:_ 外部へ送る欄に許可しない形式の値があるために方針が拒否した呼び出しを、監査ログに `denied` と拒否の理由で 1 件記録する（`auto-denied` は非対話の自動拒否の件数に使うので、使わない）。引数の認証情報の形は、ほかの記録と同じく伏せる。監査への書き込みに失敗しても拒否は変わらない。「記録しない」ことを期待する既存のテストを、この動作に合わせて直す。4-4 の「監査ログに記録されないもの」から、この場合を外す。`mise run gate` が緑である
  _Prove:_ 記録する → 違反による拒否を記録しない; 区分 → `auto-denied` で記録する; 理由 → 理由を空にする; 監査の失敗 → 書き込みの失敗で呼び出しを許す

### Implementation Notes

- 7.2: 同じ承認 ID の再発行は例外にする。`consumeAll` は最初の不一致を `{ ok: false, approvalId, reason }` で返す（7.4 と 15.x はこの形に合わせる）。
- 7.1: `inputViolations` は `readonly string[]`。7.4 で `RemovedKind` に狭められる。
- 7.2: 失効した run には新しい承認を発行できない（`PlatformError`）。7.4 の `onRequested` はこの例外を拒否として扱う。
- 7.3: `at` は `toISOString()` の形（UTC、ミリ秒、`Z`）。7.4 は `new Date(clock.now()).toISOString()` を渡す。`append` は JSON が忠実に持てない値（bigint、NaN、Map など）で投げるので、7.4 は監査の失敗を拒否として扱う。
- 7.5: 違反の記録は、既存の `record()` の規則に従う。書き込みに失敗すると、次に書けるまで、承認を要する呼び出しを拒否する。
- 7.5 の残り: リスクや入力を調べられないツール（結合した集合にない名前など）の拒否は、監査ログに残らない（4-4 に書いた）。監査ログが持てない値を含む入力を拒むと、次の承認も拒否する。監査ログは U+0085、U+2028、U+2029 以外の制御文字（U+009B、U+202E など）をそのまま書く。
- 7.5 の残り: `harness/worker.ts` の `autoDenied` は、非対話の自動拒否だけでなく、すべての拒否を数える。
- 7.3: `findCredentialSpans` が検出と伏せ字の唯一の判定で、`redactCredentialShapes` は `detectCredentialShapes` が何も見つけない文字列を返す。名前の文脈（`password` など）は配列を通るが、入れ子のオブジェクトには入らない。

---

## 8. ツール集合の安全化

_Boundary:_ `ai-core/aci/types.ts`, `ai-core/aci/define-tool.ts`, `ai-core/aci/define-tool.test.ts`, `ai-core/aci/tool-set.ts`, `ai-core/aci/tool-set.test.ts`, `ai-core/files/tools.test.ts`, `ai-core/aci/index.ts`, `ai-core/aci/index.test.ts`, `ai-core/aci/tools/web-search.ts`, `ai-core/aci/tools/weather.ts`, `ai-core/aci/tools/search-knowledge-base.ts`, `ai-core/aci/tools/tools.test.ts`
_Depends:_ 4.2, 5.1, 6.2, 7.4
_Requirements:_ 1.5, 4.1, 4.6, 4.7, 4.8, 4.11
_Traces:_ REQ-001, REQ-004, C6

- [x] 8.1 (P) ツール定義の `externalContent` と `outboundTextFields`
  _Boundary:_ `ai-core/aci/types.ts`, `ai-core/aci/define-tool.ts`, `ai-core/aci/define-tool.test.ts`
  _Depends:_ 4.2
  _Requirements:_ 4.1, 4.7, 4.11
  _Traces:_ REQ-004, C6
  _Done when:_ `defineAciTool` が任意の `externalContent?: ExternalContentKind` と `outboundTextFields?: readonly string[]` を受け付けて保持し、`externalContent` が語彙外なら、`outboundTextFields` が入力スキーマに存在しない欄か文字列でない欄を挙げたら定義時に `ConfigError` を投げ、`risk` の必須は従来どおりで、`ToolRuntime` に `gate?`、`mode?: "normal" | "read-only"`、`safety?`、`disclosure?` の型が、`AciToolContext` に `approvalId?: string`（承認を経て実行されたときだけ入る）が加わる
  _Prove:_ 宣言の保持 → `externalContent` を定義から落とす; 語彙外の拒否 → 種類の検査を外す; 存在しない欄の拒否 → `outboundTextFields` の存在検査を外す; 文字列でない欄の拒否 → 型の検査を外す
- [x] 8.2 (P) リスク区分の関門、読み取り専用モード、`toTool` の実行時の印
  _Boundary:_ `ai-core/aci/tool-set.ts`, `ai-core/aci/tool-set.test.ts`, `ai-core/aci/define-tool.ts`, `ai-core/aci/define-tool.test.ts`, `ai-core/files/tools.test.ts`, `ai-core/mcp/connect.test.ts`
  _Depends:_ 8.1, 7.4
  _Requirements:_ 4.1, 4.6, 4.8
  _Traces:_ REQ-004, C6
  _Done when:_ `buildToolSet` が write / destructive のツールを `runtime.gate` があるときだけ受け付け（なければ従来どおり `ConfigError`）、`mode: "read-only"` では write / destructive を `disabled`（`reason: "read-only-mode"`）にしてモデルに渡すツール集合から外し、組み立てたツール集合が `riskOf(name)` を提供し、承認を経て実行されるツールの `context.approvalId` に `runtime.gate` から引いた承認 ID を入れる。`externalContent` の宣言があるのに `runtime.safety` がないときの `ConfigError` は、既存の呼び出し側の配線が終わる 20.13 で有効にする（それまで gate を緑に保つため、ここでは拒まない）。`AciTool.toTool` は `buildToolSet` のモジュール内の印なしに write / destructive のツールを変換せず（`ConfigError`）、read-only のツールは従来どおり直接変換できる。印を外から渡す手段はない。`files/tools.test.ts` の `writeFile` / `deleteFile` の実行は、`createApprovalGate`（`createMemoryAuditLog`）を持つ runtime で `buildToolSet` を通したツールの `execute` から行う
  _Prove:_ ゲートなしの拒否 → `gate` の有無を見ずに受け付ける; ゲート付きで受け付け → ゲートがあっても `ConfigError` を投げる（旧規則のまま）; 読み取り専用で除外 → `mode` を無視する; 除外の理由 → 理由を `unavailable` にする; 区分の提供 → `riskOf` が常に `read-only` を返す; 承認 ID の受け渡し → `context.approvalId` を入れない; 印なしの変換の拒否 → `toTool` の印の検査を外す; read-only の直接変換 → read-only でも印を要求する（既存の read-only ツールのテストが落ちる）
- [x] 8.3 (P) 出力のラップの順序と、外部へ送る入力の検査
  _Boundary:_ `ai-core/aci/tool-set.ts`, `ai-core/aci/tool-set.test.ts`, `ai-core/aci/index.ts`, `ai-core/aci/index.test.ts`
  _Depends:_ 8.2, 6.2, 5.1
  _Requirements:_ 1.5, 4.7, 4.8, 4.10, 4.11
  _Traces:_ REQ-001, REQ-004, C6
  _Done when:_ `buildToolSet` が各ツールの**モデルへ渡す出力**（SDK の `toModelOutput`）に、`runtime.disclosure` があれば段階的開示を、`runtime.safety` があり `externalContent` を宣言したツールでは開示後の出力に区切りを、この順で掛ける。検査（開示前の全体に対して行う）・記録・taint の `ingest` は `toolCallId` ごとに 1 回だけで、`toModelOutput` が複数回呼ばれても記録と警告は増えない。UI ストリームのツール部品の `output` は従来の構造化された `{ ok, data }` のまま変わらない（既存のカードが描画できる）。ツール集合の `inspectInput` が`outboundTextFields` に挙げた入力の欄を `inspectText` で調べた結果を承認方針へ返し、違反があれば承認要求を出さずにツール結果のエラー（理由付き）でモデルへ返し、承認後に入力を書き換えない（実行される引数は承認した引数と一致する）。`aci/index.ts` が追加した型と関数を公開する
  _Prove:_ 開示を先に → 区切りを先に掛けて開示する（抜粋から終了タグが切れる）; 区切りと taint → 外部コンテンツのツールの出力を `ingest` に通さない; 検査は全体に → 開示後の抜粋だけを検査する（抜粋の外にあるパターンが見逃される）; 1 回だけの取り込み → `toModelOutput` が呼ばれるたびに `ingest` する（記録が二重になる）; UI の出力は構造化のまま → `execute` の戻り値を区切った文字列にする; 入力の違反の検出 → `inspectInput` が常に空配列を返す; 違反は承認要求の前に拒否 → 違反があっても承認要求を出す; 入力を書き換えない → 実行前に入力を `sanitizeText` で書き換える; 公開 → `aci/index.ts` から `ToolRuntime` を外す（`index.test.ts` の `import type` が型検査で落ちる）
- [x] 8.4 (P) 既存ツールの `externalContent` の宣言
  _Boundary:_ `ai-core/aci/tools/web-search.ts`, `ai-core/aci/tools/weather.ts`, `ai-core/aci/tools/search-knowledge-base.ts`, `ai-core/aci/tools/tools.test.ts`
  _Depends:_ 8.1
  _Requirements:_ 4.7, 4.8
  _Traces:_ REQ-004, C6
  _Done when:_ Web 検索が `web-page`、天気が `tool-result`、知識ベース検索が `rag-result` を宣言し、`tools.test.ts` が各ツールの宣言を検査する
  _Prove:_ Web 検索の宣言 → `web-search` の宣言を外す; 天気の宣言 → `weather` の宣言を外す; 知識ベースの宣言 → `rag-result` を `tool-result` に変える

### Implementation Notes

<!-- Empty at generation. Implementer appends 1-3 bullet learnings after completing this major task. -->

---

## 9. ガード付きエージェントの拡張

_Boundary:_ `ai-core/agents/guarded-agent.ts`, `ai-core/agents/guarded-agent.test.ts`, `ai-core/agents/index.ts`, `ai-core/agents/index.test.ts`, `ai-core/aci/tool-set.ts`, `ai-core/aci/tool-set.test.ts`, `ai-core/aci/index.ts`, `ai-core/aci/index.test.ts`
_Depends:_ 1.3, 3.5, 8.3
_Requirements:_ 1.1, 4.2, 4.8, 5.1
_Traces:_ REQ-001, REQ-004, REQ-005, C5

- [x] 9.1 (P) 承認ゲートの受け入れと SDK への写像、結合の検査
  _Boundary:_ `ai-core/agents/guarded-agent.ts`, `ai-core/agents/guarded-agent.test.ts`, `ai-core/aci/tool-set.ts`, `ai-core/aci/tool-set.test.ts`, `ai-core/aci/index.ts`, `ai-core/aci/index.test.ts`（ゲートの同一性の比較に、ツール集合を作ったゲートを取り出す `gateHandleOf` が要るため）
  _Depends:_ 3.5, 8.2, 8.3, 1.3
  _Requirements:_ 4.2, 4.3, 4.8, 4.12
  _Traces:_ REQ-004, C5, C7
  _Done when:_ `createGuardedAgent` が `approval?: ApprovalBinding` を受け、`policy` を SDK の `toolApproval` に、`secret` を `experimental_toolApprovalSecret` に写し（この 2 つの設定名はこのファイルだけに現れる）、write / destructive を含むツール集合に `approval` がなければ `ConfigError`、ツール集合を作ったゲートと `approval` のゲートが別物なら `ConfigError` を投げる。`mock` のモデルで破壊的ツールを呼ぶと、ツールを実行せずにループが止まり、結果に署名付きの承認要求が入る。保持したメッセージの承認要求の署名か入力を改ざんして再開すると、ツールは実行されず SDK のエラー（S-1 の結果どおり `InvalidToolApprovalSignatureError` など）になる。既存の 3 種の停止条件と停止理由は変わらない
  _Prove:_ 方針の写像 → `toolApproval` を渡さない（破壊的ツールが承認なしで実行される）; 署名鍵の写像 → `experimental_toolApprovalSecret` を渡さない（改ざんした署名で再開してもエラーにならない）; 承認なしの結合の拒否 → `approval` の必須検査を外す; ゲートの同一性 → 同一性の比較を外す; 停止で実行しない → 方針が `"user-approval"` でもツールを実行する写像にする（`"approved"` に変換する）; 停止条件の維持 → 既存の停止条件の合成から歩数の上限（`stepLimit`）を落とす（既存のテストが落ちる）
- [x] 9.2 (P) `prepareStep`、計測の設定、ステップの観測
  _Boundary:_ `ai-core/agents/guarded-agent.ts`, `ai-core/agents/guarded-agent.test.ts`, `ai-core/agents/index.ts`, `ai-core/agents/index.test.ts`
  _Depends:_ 9.1
  _Requirements:_ 1.1, 5.1
  _Traces:_ REQ-001, REQ-005, C5
  _Done when:_ `createGuardedAgent` が `prepareStep?` を SDK の `prepareStep` にそのまま渡し（返したメッセージの上書きが以降のステップへ引き継がれる）、`telemetry?: { functionId, recordContent }` を指定時だけ SDK の `telemetry: { isEnabled: true, functionId, recordInputs, recordOutputs }` に写し（未指定なら渡さない）、各ステップの終了で `RunObserver.onStepEnd`（ツール呼び出しの名前・入力・リスク区分、テキスト）を呼ぶ。`agents/index.ts` が `ApprovalBinding` を受ける型と `StepView` を公開する
  _Prove:_ `prepareStep` の受け渡し → `prepareStep` を渡さない（上書きしたメッセージがモデルに届かない）; 指定時の計測 → `recordInputs` に常に `true` を渡す（`recordContent: false` が効かない）; 未指定なら渡さない → 未指定でも `telemetry: { isEnabled: true }` を渡す; ステップの観測 → `onStepEnd` を最後のステップでだけ呼ぶ; リスク区分 → 区分を常に `read-only` で渡す; 公開 → `StepView` を `index.ts` から外す（`index.test.ts` の `import type` が型検査で落ちる）

- [x] 9.3 (P) UI ストリームのツールエラーで実行サマリを確定しない
  _Boundary:_ `ai-core/agents/guarded-agent.ts`, `ai-core/agents/guarded-agent.test.ts`
  _Depends:_ 9.2
  _Requirements:_ 5.1
  _Traces:_ REQ-005, C5
  _Done when:_ `createAgentUIStream` に `GuardedAgent.onError` を渡した run で、モデルが存在しないツール名か不正な入力でツールを呼んでも実行サマリが確定せず、以降のステップが `steps`、`toolsCalled`、`totalTokens`、`onStepEnd` に入り、最後の停止理由が実際の終わり方（`completed` など）になる。ツールのエラーに返す文は元のエラーの内容を含まない固定の文にする。ストリーム自体のエラー、中断、時間切れ、致命的エラーのラッチでの確定は変わらない
  _Prove:_ 存在しないツール名で確定しない → 名前のエラーでも確定する; 不正な入力で確定しない → 入力のエラーでも確定する; 内容を含まない → 元のエラーの文をそのまま返す; ストリームのエラーでは確定する → すべてのエラーで確定しない

- [x] 9.4 (P) プロバイダのストリームのエラーで run を確定する
  _Boundary:_ `ai-core/agents/guarded-agent.ts`, `ai-core/agents/guarded-agent.test.ts`
  _Depends:_ 9.3
  _Requirements:_ 5.1
  _Traces:_ REQ-005, C5
  _Done when:_ プロバイダのストリーム（`doStream` が返す `ReadableStream`）が途中でエラーになったとき、`agent.stream()` の結果を直接読む経路と `createAgentUIStream` の経路の両方で、時計を進めなくても `done` が停止理由 `error` で確定し、`onRunEnd` が 1 回だけ呼ばれる。途中まで終わったステップの `steps`、`toolsCalled`、`totalTokens` はサマリに残り、サマリに元のエラーの文は入らない。読み手には今までどおり元のエラーが届く。中断か時間切れの後に壊れたストリームは、`aborted` / `timeout` のまま変わらない。正常終了、`error` パーツ、拒否されたツール呼び出し、`generate()` の確定は変わらず、`GuardedAgent.done` の説明が実際の挙動と一致する
  _Prove:_ 直接の読み取り → ストリームのエラーで確定しない（`done` が保留のままになる）; UI ストリーム → 直接の読み取りだけで確定する; 途中のステップ → サマリの `steps` を 0 にする; 1 回だけ → 確定済みの検査を外す（`onRunEnd` が 2 回呼ばれる）; 内容を含まない → 元のエラーの文をサマリに入れる; 読み手に届く → エラーを握りつぶしてストリームを正常に終える; 中断を優先 → 中断の後のエラーで停止理由を `error` にする

### Implementation Notes

- 9.1: ゲートの同一性は `.gate` と `.runId` で比べる（`bind()` は毎回新しいハンドルを作る）。名前のないハンドルは不一致として拒否する。拒否した呼び出しは SDK が自動の承認要求（`isAutomatic: true`）として流すので、承認要求を扱う側は自動のものを飛ばす。
- 9.2: `prepareStep` の `messages` の上書きは以降のステップへ引き継がれるが、`activeTools` はそのステップだけに効く。`prepareStep` には run の中断シグナルが渡らない。集合にない名前のツール呼び出しは `destructive` として観測者に渡す。
- 9.3: UI ストリームの `onError` で確定しないのは `NoSuchToolError` と `InvalidToolInputError`（SDK の `isInstance` で判定）だけ。`execute` の例外はストリームのエラーと区別できないので、今までどおり確定する。
- 9.4: プロバイダのストリーム自体のエラーでは、SDK は `onError` も `onEnd` も呼ばず `onStepError` だけを呼ぶので、そこで確定する。一度も読まないか途中で cancel したストリームは、中断か期限まで確定しない。

---

## 10. Compaction

_Boundary:_ `ai-core/context/token-budget.ts`, `ai-core/context/token-budget.test.ts`, `ai-core/context/compaction.ts`, `ai-core/context/compaction.test.ts`, `ai-core/context/compaction-step.ts`, `ai-core/context/compaction-step.test.ts`, `ai-core/summarize/tokens.ts`, `ai-core/summarize/tokens.test.ts`, `specs/004-harness-evals-safety/plan.md`
_Depends:_ 4.2, 9.2
_Requirements:_ 1.1, 1.2, 1.3, 1.6, 1.9, 4.7, 4.8
_Traces:_ REQ-001, REQ-004, C2

- [x] 10.1 (P) 閾値とモデルメッセージのトークン推定
  _Boundary:_ `ai-core/context/token-budget.ts`, `ai-core/context/token-budget.test.ts`, `ai-core/summarize/tokens.ts`, `ai-core/summarize/tokens.test.ts`
  _Depends:_ none
  _Requirements:_ 1.1
  _Traces:_ REQ-001, C2
  _Done when:_ `compactionThreshold(entry, ratio = 0.7)` が `floor(entry.contextWindow × ratio)` を返し、`ratio` が「0 < x < 1」の外なら `ConfigError`、`estimateMessagesTokens(messages)` がテキスト・ツール呼び出しの入力・ツール結果を含むモデルメッセージのトークン数を `summarize/tokens.ts` の `estimateTokens` で推定する（ツール結果の分も数える）
  _Prove:_ 既定 70% → 既定の比率を 0.8（既存の `contextBudgetTokens`）にする; 範囲外の拒否 → 範囲の検査を外す; ツール結果も数える → `tool` メッセージを推定から除く
- [x] 10.2 (P) Compaction の本体（分割、構造化要約、置き換え、検査、原状維持、記録）
  _Boundary:_ `ai-core/context/compaction.ts`, `ai-core/context/compaction.test.ts`
  _Depends:_ 10.1, 4.2
  _Requirements:_ 1.1, 1.2, 1.3, 1.6, 1.9, 4.7, 4.8
  _Traces:_ REQ-001, REQ-004, C2
  _Done when:_ `compactMessages({ messages, thresholdTokens, keepRecentExchanges, summarizer, signal? })` が、閾値以下なら `skipped`、超えたら `splitMessages` でツールのやり取りを分断しない境界で古い側を `CompactionSummary`（`openIssues`、`decisions`、`keyValues`、`summary`）に要約し、`createSummaryMessage` で置き換えて `compacted` と `CompactionRecord`（`beforeTokens`、`afterTokens`、`reductionRatio = 1 - after / before`、`summarizedMessages`）を返す。要約メッセージは未解決事項・決定事項・重要な値を本文に保持し、古い側に外部コンテンツのツール結果が含まれれば本文を `<external-content kind="compaction-summary">` で包む。要約の失敗（例外・中断）と `validateModelMessages` の組の不整合は、入力のメッセージを変えずに `failed` と理由を返す。分割しても古い側が空なら `skipped`。システムプロンプト（`instructions`）は入力のメッセージ配列に含まれず、要約されない。`createModelSummarizer(model, entry)` は `generateValidated` で `CompactionSummary` を得る
  _Prove:_ 閾値以下は何もしない → 閾値の比較を外して常に要約する; 組を分断しない → `splitMessages` の代わりに件数の半分で切る（ツール呼び出しと結果が分かれ、検査が落ちる）; 重要な値の保持 → 要約メッセージから `keyValues` を落とす; 未解決事項・決定事項の保持 → `openIssues` を落とす; 記録の削減率 → `reductionRatio` を `after / before` にする; 外部コンテンツの要約を包む → 包みをやめる; 要約の失敗で原状維持 → 失敗時に古い側を捨てたメッセージを返す; 組の不整合で失敗扱い → `validateModelMessages` の呼び出しを外す; 古い側が空なら skipped → 空の要約で `compacted` を返す; モデルの要約器 → `generateValidated` でなく `generateText` の生テキストを使う（スキーマ外の出力が通る）
- [x] 10.3 (P) Compaction の `prepareStep` と合成
  _Boundary:_ `ai-core/context/compaction-step.ts`, `ai-core/context/compaction-step.test.ts`
  _Depends:_ 10.2, 9.2
  _Requirements:_ 1.1, 1.3, 1.6
  _Traces:_ REQ-001, C2, C5
  _Done when:_ `createCompactionStep({ entry, summarizer, ratio?, onRecord? })` が `prepareStep` として閾値を超えたステップで要約済みのメッセージを返し、すべての結果（`skipped` / `compacted` / `failed`）を `onRecord` に渡し、`composePrepareSteps(...steps)` が前の関数の結果（メッセージと `activeTools`）を次へ引き継いで合成する。小さい `contextWindow` のモデル項目と `mock` のモデルで、`createGuardedAgent` の run の中で Compaction が発火し、以後のステップのモデル呼び出しに要約済みのメッセージが届く
  _Prove:_ 閾値超過で置き換え → 要約結果を返さず元のメッセージを返す; 記録の通知 → `failed` を `onRecord` に渡さない; 合成の引き継ぎ → 後の関数が前の関数のメッセージでなく元のメッセージを受け取る; `activeTools` の引き継ぎ → 合成で `activeTools` を落とす; run の中の発火 → `createGuardedAgent` に `prepareStep` を渡さない（9.2 の写像を外すのと同じ効果。モデルの呼び出し記録に要約が現れない）
- [x] 10.4 (P) 1 つの質問の長いツールループの Compaction
  _Boundary:_ `ai-core/context/compaction.ts`, `ai-core/context/compaction.test.ts`, `ai-core/context/compaction-step.ts`, `ai-core/context/compaction-step.test.ts`, `specs/004-harness-evals-safety/plan.md`
  _Depends:_ 10.3
  _Requirements:_ 1.1, 1.2, 1.3, 1.9
  _Traces:_ REQ-001, C2
  _Done when:_ 古いターンの要約だけでは閾値を下回らないとき（古いターンがない場合を含む）、最新のユーザーの発言の本文と直近の `keepRecentExchanges` 件のやり取りを原文のまま残し、同じターンのそれより古いツールのやり取りを要約に置き換える。ツール呼び出しと結果、承認要求と応答の組を分断しない。同じターンで 2 回目に閾値を超えたときは、前の要約の内容を引き継ぐ。外部コンテンツを含めば要約を区切りで包む。要約する古いやり取りがなければ `skipped`。`createGuardedAgent` の 1 つの質問の run で、ツールを呼び続けて閾値を超えると Compaction が発火し、以後のモデル呼び出しに質問の本文と要約が届く。plan の C2 にこの規則を書く
  _Prove:_ 同じターンの要約 → 今までの分割だけを使う; 質問の本文の保持 → 最新のユーザーの発言も要約に入れる; 組の保持 → やり取りの途中で切る; 前の要約の引き継ぎ → 2 回目の要約の入力から前の要約を落とす; 直近の保持 → `keepRecentExchanges` を無視して全部要約する

### Implementation Notes

- 10.1: 画像などのバイナリは 1 件 1,024 トークンの固定値で数える（base64 を文字として数えない）。未知の部品も同じ固定値で数え、0 にしない。
- 10.3: 最新のユーザーの発言から後は要約しない（`splitMessages` の既定）。1 つの質問の長いツールループは閾値を超えても `skipped` になる。要約器の中断は `signal` で渡す。合成では `activeTools` は積集合、`providerOptions` はプロバイダーごとに合わせ、ほかは後の値を採る。
- 10.4: 同じターンを要約しても、要約は質問の前に置く（`mock` のシナリオは最後のユーザーの発言で照合する）。古いターンの要約だけで足りるかは作ってみないとわからないことがあり、そのときだけ要約を 2 回呼ぶ。

---

## 11. エージェントのメモリと会話管理

_Boundary:_ `ai-core/rag/db/schema.ts`, `ai-core/rag/db/schema.db.test.ts`, `packages/ai-core/drizzle/0004_agent_memory.sql`, `packages/ai-core/drizzle/0005_helpdesk_outbox.sql`, `ai-core/context/memory/note-store.ts`, `ai-core/context/memory/note-store.db.test.ts`, `ai-core/context/memory/semantic-store.ts`, `ai-core/context/memory/semantic-store.db.test.ts`, `ai-core/context/memory/tools.ts`, `ai-core/context/memory/tools.test.ts`, `ai-core/context/memory/agent-memory.ts`, `ai-core/context/memory/agent-memory.test.ts`, `ai-core/context/conversation.ts`, `ai-core/context/conversation.test.ts`, `ai-core/context/index.ts`, `ai-core/context/index.test.ts`, `ai-core/rag/db/client.pg.test.ts`
_Depends:_ 8.2, 10.3
_Requirements:_ 1.1, 1.4, 1.7
_Traces:_ REQ-001, C4

- [x] 11.1 (P) メモリと疑似メールボックスの表
  _Boundary:_ `ai-core/rag/db/schema.ts`, `ai-core/rag/db/schema.db.test.ts`, `packages/ai-core/drizzle/0004_agent_memory.sql`, `packages/ai-core/drizzle/0005_helpdesk_outbox.sql`, `ai-core/rag/db/client.pg.test.ts`
  _Depends:_ none
  _Requirements:_ 1.4, 1.7, 4.15
  _Traces:_ REQ-001, REQ-004, C4, C11
  _Done when:_ drizzle の `schema.ts` と手書き SQL の両方に、`agent_notes`（`scope` text、`key` text「1〜100 文字」、`content` text「最大 4,000 文字」、`updated_at` timestamptz、主キー (`scope`, `key`)）、`agent_memories`（`id` uuid、`scope` text、`body` text「最大 2,000 文字」、`embedding` vector(768)「HNSW のコサイン索引」、`created_at` timestamptz）、`helpdesk_outbox`（`id` uuid、`ticket_id` text「`helpdesk_tickets.id` を参照」（`ON DELETE CASCADE`。既存の `reset` はチケットを全件削除するため）、`body` text、`approval_id` text、`sent_at` timestamptz）が定義され、PGlite でマイグレーションが通り、長さの制約と主キー・外部キーの違反が DB で拒否され、返信のあるチケットを削除すると送信記録も消え、`schema.db.test.ts` が drizzle の定義と SQL の列が一致することを検査する
  _Prove:_ キーの長さ → `key` の CHECK を外す; 内容の長さ → `content` の CHECK を外す; 本文の長さ → `body` の CHECK を外す; 複合主キー → 主キーを `key` だけにする（別 scope の同じ key が衝突する）; チケットの参照 → `ticket_id` の外部キーを外す; 連鎖削除 → `ON DELETE CASCADE` を外す（返信のあるチケットの `reset` が失敗する）; HNSW のコサイン索引 → 索引を作らない（索引の存在の検査が落ちる）; 定義の一致 → `schema.ts` から `approval_id` を落とす
- [x] 11.2 (P) ノートのストア（外部状態ストア）
  _Boundary:_ `ai-core/context/memory/note-store.ts`, `ai-core/context/memory/note-store.db.test.ts`
  _Depends:_ 11.1
  _Requirements:_ 1.4, 1.7
  _Traces:_ REQ-001, C4
  _Done when:_ `createNoteStore(db, { clock })` の `write({ scope, key, content })` が同じ (`scope`, `key`) を上書き（`updated_at` は `Clock` から）し、`read({ scope, key? })` が同じ `scope` のノートだけを返し、上限（`key` 1〜100 文字、`content` 最大 4,000 文字）を超える入力を DB に届く前に検証エラーにする
  _Prove:_ 上書き → 上書きでなく 2 行目を挿入する（主キー違反）; 時刻は `Clock` → `new Date()` を使う; scope の分離 → `scope` の条件を外す; 入力の検証 → 長さの検証を外す（DB のエラーがそのまま出る）
- [x] 11.3 (P) 長期セマンティックメモリのストア
  _Boundary:_ `ai-core/context/memory/semantic-store.ts`, `ai-core/context/memory/semantic-store.db.test.ts`
  _Depends:_ 11.1
  _Requirements:_ 1.7
  _Traces:_ REQ-001, C4
  _Done when:_ `createSemanticMemoryStore(db, { clock })` の `remember({ scope, body, embedding })` が保存し、`recall({ scope, embedding, limit })` が同じ `scope` の記憶だけをコサイン類似度の高い順に最大 `limit` 件返し、`body` が 2,000 文字を超える入力と 768 次元でない埋め込みを検証エラーにする（`mock` の決定論的な埋め込みで検査する）
  _Prove:_ 類似度順 → 並びを `created_at` 順にする; scope の分離 → `scope` の条件を外す; 件数の上限 → `limit` を無視する; 本文の検証 → 長さの検証を外す; 次元の検証 → 次元の検証を外す
- [x] 11.4 (P) メモリのツール
  _Boundary:_ `ai-core/context/memory/tools.ts`, `ai-core/context/memory/tools.test.ts`
  _Depends:_ 11.2, 11.3, 8.2
  _Requirements:_ 1.4, 1.7, 4.1
  _Traces:_ REQ-001, REQ-004, C4
  _Done when:_ `writeNote({ key, content })`（`write`）、`readNotes({ key? })`（`read-only`）、`remember({ text })`（`write`）、`recall({ query, limit })`（`read-only`）が `defineAciTool` で定義され、ツールの入力に `scope` を含まず（`scope` は生成時に固定し、エージェントは別の名前空間を読めない）、`remember` と `recall` は注入した埋め込みモデルで本文と問い合わせを埋め込み、write の 2 ツールは承認ゲート付きの runtime で `buildToolSet` を通して実行される
  _Prove:_ リスク区分 → `writeNote` を `read-only` にする（区分の検査が落ちる）; scope の固定 → 入力に `scope` を受け付けて使う; 埋め込みの注入 → `recall` が問い合わせを埋め込まずに固定ベクトルで検索する; ゲート経由の実行 → テストが write のツールを `toTool` で直接呼ぶ（8.2 の印で `ConfigError` になる）
- [x] 11.5 (P) メモリ種別の設定からの組み立て
  _Boundary:_ `ai-core/context/memory/agent-memory.ts`, `ai-core/context/memory/agent-memory.test.ts`
  _Depends:_ 11.4, 10.3, 10.4
  _Requirements:_ 1.1, 1.4, 1.7
  _Traces:_ REQ-001, C4
  _Done when:_ `createAgentMemory({ scope, kinds, compaction? }, deps)` が、`short-term` で Compaction の `prepareStep` を、`state` でノートの 2 ツールを、`semantic` で `remember` / `recall` を返し、指定しない種別のツールを含めず、`semantic` に `db` か `embedding` がなければ、`state` に `db` がなければ `ConfigError` を投げる。Compaction 後もノートの内容が `readNotes` で読める（ノートはメッセージ配列の外にある）
  _Prove:_ 種別ごとの構成 → `state` を指定しても `semantic` のツールを含める; 指定外を含めない → 常に全ツールを返す; 依存の不足 → `embedding` の検査を外す; `short-term` の `prepareStep` → `short-term` でも `prepareStep` を返さない; Compaction 後のノートの保持 → ノートを `prepareStep` のメッセージに埋め込み、ストアに書かない（Compaction で消える）
- [x] 11.6 (P) 会話管理エンジンと `context` の公開 API
  _Boundary:_ `ai-core/context/conversation.ts`, `ai-core/context/conversation.test.ts`, `ai-core/context/index.ts`, `ai-core/context/index.test.ts`
  _Depends:_ 11.5
  _Requirements:_ 1.1, 1.3, 1.7, 4.8
  _Traces:_ REQ-001, C2, C4
  _Done when:_ `runConversation`（名前は実装で確定）が会話ログを 1 ターンずつ別の run としてガード付きエージェントへ流し、ターンの間で `compactMessages` を適用し（閾値は `compactionThreshold`）、メモリ種別の設定（`short-term` / `semantic` / `state` の組み合わせ）を受け（write のツール `writeNote` / `remember` は、`createMemoryAuditLog` を持つ承認ゲートに非対話で結合して登録する）、各 Compaction の記録（前後のトークン数と削減率）と保持された未解決事項・決定事項・重要な値を返す。会話ログのツール結果か以前の要約が履歴に入った後は、区切りの有無を問わず write のツールを拒否する。質問かツール結果で終わるターンは、エージェントの回答を履歴に入れる。`mock` で、閾値を超える長い会話ログに対して記録が 1 件以上返り、ターンの間の Compaction の後もツールのやり取りの組が保たれる。CLI の引数の Zod スキーマ `compactLogArgsSchema`（`log`、`model`、`ratio` は「0 < x < 1」、`memory` は `short-term` / `semantic` / `state` の 1 つ以上）と、会話ログのファイルの中身（`{ messages: ModelMessage[] }`）を検証する `conversationLogSchema` を `ai-core` 側に置く（ルートの `scripts/` からは `zod` を解決できないため。22.1 が使う）。`context/index.ts` が C1〜C4 の公開 API とこの 2 つのスキーマを出す
  _Prove:_ ターンの間の適用 → ターンの間で `compactMessages` を呼ばない（記録が 0 件）; メモリ種別の受け渡し → 設定を無視して `short-term` だけにする; write のツールの登録 → 承認ゲートを渡さない（`state` を選ぶと `ConfigError` になる）; 記録の返却 → `failed` の記録を捨てる; 組の保持（10.2 の性質の統合での確認） → ターンの間で `compactMessages` の代わりに古いメッセージを件数で切り詰める（ツール呼び出しと結果が分かれる）; 比率の範囲 → スキーマの `ratio` の上限を外す; メモリ種別の語彙 → `memory` を任意の文字列にする; 会話ログの形 → `messages` の要素を検証しない（役割のない要素が通る）; 公開 → `index.ts` から `compactMessages` を外す（`index.test.ts` が落ちる）; ログのツール結果での拒否 → 区切りの印だけで判定する; 未回答のターン → 生成した回答を履歴に入れない

### Implementation Notes

- 11.1: どの列にも既定値はない。ID と時刻はアプリケーションが渡す。長さは文字数で数える。`approval_id` は NOT NULL。
- 11.1: `agent_memories` の `scope` に索引を足した。HNSW は近い行を取った後で `scope` を絞るので、11.3 は「ほかの scope が多いときも `limit` 件返る」ことをテストする。
- 11.2: キーと本文の長さは `char_length` と同じく文字（コードポイント）で数える。NUL と単独サロゲートは DB の前で拒否する。空白だけのキーと空の本文は表の CHECK が通すので受け入れる。`rag/db/index.ts` が `agentNotes` を出していないので、スキーマから直接 import している。
- 11.3: HNSW は `scope` で絞る前に近い順の上位だけを返すので、`recall` は並べ替えの式を `(距離) + 0` にして索引を使わない（scope の行を正確に並べる）。コストは scope 内の行数に比例する。上限 `limit` は 100。`recall` は `similarity` を返す。11.4 は公開するか決める。
- 11.5: `deps` に任意の `onRecord` と `signal` を足した（Compaction の記録の受け取りと要約の中断）。どちらも生成時に固定するので、run ごとに `signal` が違うなら run ごとに作る。要約器がない `short-term` と未知の種別は `ConfigError`。
- 11.6: ログのツール結果と以前の要約は、ツール名や区切りによらず外部コンテンツとして扱う（ログの中のツール名は出所の証拠にならない）。その後の write は拒否される。ツール結果で終わるターンは、その結果を渡してから回答させる。推論だけ、空白だけの assistant の返信はログの回答とみなす。

---

## 12. MCP のリスク写像と書き込み接続

_Boundary:_ `ai-core/mcp/risk.ts`, `ai-core/mcp/risk.test.ts`, `ai-core/mcp/connect.ts`, `ai-core/mcp/connect.test.ts`, `ai-core/mcp/adapt.ts`, `ai-core/mcp/adapt.test.ts`, `ai-core/mcp/github.ts`, `ai-core/mcp/github.test.ts`, `ai-core/mcp/index.ts`, `ai-core/mcp/index.test.ts`
_Depends:_ 1.3, 8.2
_Requirements:_ 4.1, 4.7, 4.8, 4.14, 4.15
_Traces:_ REQ-004, C10

- [x] 12.1 (P) MCP の注釈からリスク区分への写像
  _Boundary:_ `ai-core/mcp/risk.ts`, `ai-core/mcp/risk.test.ts`, `ai-core/mcp/connect.test.ts`, `web/app/api/mcp/chat/route.test.ts`, `web/e2e/real-server.spec.ts`, `web/e2e/fixtures/mcp-chat.sse`, `web/e2e/fixtures/mcp-chat-error.sse`, `web/e2e/fixtures/mcp-servers.json`, `docs/modules/3-1-aci-and-mcp.md`, `.sdd/steering/tech.md`
  _Depends:_ none
  _Requirements:_ 4.14
  _Traces:_ REQ-004, C10
  _Done when:_ `riskFromAnnotations(annotations)` が、注釈なし・不正な値 → `destructive`、`readOnlyHint === true` かつ `destructiveHint !== true` → `read-only`、`readOnlyHint !== true` かつ `destructiveHint === false` → `write`、それ以外 → `destructive` を返し、自作のファイルサーバーの `writeFile` の注釈（`{ readOnlyHint: false, destructiveHint: false }`）が `write` になる
  _Prove:_ 注釈なしは破壊的 → 注釈なしを `read-only` にする; 不正な値は破壊的 → `readOnlyHint: "true"`（文字列）を `read-only` と見なす; 読み取り専用の写像 → `destructiveHint` の確認を外す（`{ readOnlyHint: true, destructiveHint: true }` が `read-only` になる）; 書き込みの写像 → `write` の分岐を外す（`destructive` になる）; 既定は破壊的 → `destructiveHint` の欠落を `false` と見なす（MCP の仕様の既定 `true` に反する）
- [x] 12.2 (P) write / destructive のツールの区分付き登録と外部コンテンツの宣言
  _Boundary:_ `ai-core/mcp/connect.ts`, `ai-core/mcp/connect.test.ts`, `ai-core/mcp/adapt.ts`, `ai-core/mcp/adapt.test.ts`, `web/components/mcp/McpPanel.tsx`, `web/components/mcp/McpPanel.test.tsx`, `web/components/mcp/AllowListEditor.tsx`, `web/components/mcp/AllowListEditor.test.tsx`, `docs/modules/3-1-aci-and-mcp.md`, `.sdd/steering/tech.md`
  _Depends:_ 12.1, 8.2
  _Requirements:_ 4.1, 4.7, 4.8, 4.14
  _Traces:_ REQ-004, C10
  _Done when:_ レジストリが write / destructive の MCP ツールも区分付きで登録し、`toolsFor(agentId, { risks })` が `risks`（既定 `["read-only"]`）に含まれる区分のツールだけを返し、`adapt.ts` が MCP ツールに `externalContent: "mcp-response"` を付ける。`/api/mcp/chat` の呼び出しは変えず、従来どおり `read-only` だけを受け取る
  _Prove:_ 区分付きの登録 → write のツールを登録時に捨てる; 既定は read-only → `risks` の既定を全区分にする（MCP チャットに write が渡る）; 区分での絞り込み → `risks` を無視する; 外部コンテンツの宣言 → `externalContent` を付けない
- [x] 12.3 (P) 書き込み用の GitHub 接続と `mcp` の公開 API
  _Boundary:_ `ai-core/mcp/github.ts`, `ai-core/mcp/github.test.ts`, `ai-core/mcp/index.ts`, `ai-core/mcp/index.test.ts`
  _Depends:_ 12.2, 1.3
  _Requirements:_ 4.15
  _Traces:_ REQ-004, C10
  _Done when:_ `githubWriteServerConfig(env)` が `GITHUB_TOKEN` があれば `X-MCP-Readonly` を付けず、許可リストを issue 作成ツール 1 件（ツール名は S-2 で実測した定数）だけにした接続設定を返し、なければ `{ reason: "token-missing" }` を返す。既存の読み取り用の接続設定は `X-MCP-Readonly` を付けたまま変わらない。`mcp/index.ts` が追加した関数を公開する
  _Prove:_ 読み取り専用ヘッダーを付けない → 書き込み用にも `X-MCP-Readonly` を付ける; 許可は 1 件 → 許可リストを空（全ツール許可）にする; トークンなし → トークンがなくても設定を返す; 読み取り用の維持 → 読み取り用から `X-MCP-Readonly` を外す（既存のテストが落ちる）; 公開 → `index.ts` から `githubWriteServerConfig` を外す（`index.test.ts` が落ちる）

### Implementation Notes

<!-- Empty at generation. Implementer appends 1-3 bullet learnings after completing this major task. -->

---

## 13. 破壊的アクションのリファレンス実装

_Boundary:_ `ai-core/files/operations.ts`, `ai-core/files/tools.ts`, `ai-core/files/tools.test.ts`, `ai-core/helpdesk/mailbox.ts`, `ai-core/helpdesk/mailbox.db.test.ts`, `ai-core/helpdesk/reply-tool.ts`, `ai-core/helpdesk/reply-tool.test.ts`, `ai-core/helpdesk/index.ts`, `ai-core/helpdesk/index.test.ts`, `ai-core/safety/github-issue.ts`, `ai-core/safety/github-issue.test.ts`, `ai-core/aci/define-tool.ts`, `ai-core/aci/define-tool.test.ts`
_Depends:_ 8.3, 9.1, 11.1, 12.3
_Requirements:_ 4.1, 4.7, 4.11, 4.15
_Traces:_ REQ-004, C11

- [x] 13.1 (P) ファイル操作ツールの承認ゲートへの登録
  _Boundary:_ `ai-core/files/operations.ts`, `ai-core/files/tools.ts`, `ai-core/files/tools.test.ts`
  _Depends:_ 8.2, 9.1
  _Requirements:_ 4.1, 4.7, 4.15
  _Traces:_ REQ-004, C11
  _Done when:_ `writeFile`（`write`）と `deleteFile`（`destructive`）の説明文から「承認ゲート（M4）の実装までエージェントには登録されない」が消え、承認ゲート付きの runtime の `buildToolSet` に登録でき、読み取り系 4 ツールが `externalContent: "file-content"` を宣言し、ゲート付きで `deleteFile` を承認なしに呼ぶとファイルが残る（`mock` のモデルで承認要求の停止を確認）。`writeFile` と `deleteFile` は、許可ルートより下でシンボリックリンクを通るパスを拒否し、実際のパスを案内する（承認したパスと変わるファイルを一致させるため。許可ルート自体の別名は受け付ける）
  _Prove:_ ゲート付きで登録できる → `deleteFile` の区分を `read-only` に変える（区分の検査が落ちる）; 読み取り系の宣言 → `readFile` の宣言を外す; 承認なしでは削除しない → ゲートの方針を常に `"not-applicable"` にする（ファイルが消える）; 説明文の更新 → 旧文を残す（説明文の検査が落ちる）; リンクの拒否 → `refuseLinks` の呼び出しを外す（既存の上書き、新規作成、削除の 3 か所を別々に）; ルートの別名 → ルートより上のリンクも拒否する
- [x] 13.2 (P) 疑似メールボックス
  _Boundary:_ `ai-core/helpdesk/mailbox.ts`, `ai-core/helpdesk/mailbox.db.test.ts`
  _Depends:_ 11.1
  _Requirements:_ 4.15
  _Traces:_ REQ-004, C11
  _Done when:_ `createMailbox(db, { clock })` の `send({ ticketId, body, approvalId })` が `helpdesk_outbox` に承認した本文をそのまま（書き換えずに）保存して `MailboxEntry` を返し、存在しないチケットを拒否し、`list(ticketId?)` が送信記録を `sent_at` の順に返し、外部へは一切送らない（ネットワークを使わない）
  _Prove:_ 本文をそのまま保存 → 保存前に本文を `trim` する; 承認 ID の保存 → `approvalId` を保存しない; 存在しないチケットの拒否 → 外部キーの違反を握りつぶす; 送信順 → 並びを逆にする
- [x] 13.3 (P) ヘルプデスクの回答送信とチケット読み取りのツール
  _Boundary:_ `ai-core/helpdesk/reply-tool.ts`, `ai-core/helpdesk/reply-tool.test.ts`, `ai-core/helpdesk/index.ts`, `ai-core/helpdesk/index.test.ts`, `ai-core/aci/define-tool.ts`, `ai-core/aci/define-tool.test.ts`
  _Depends:_ 13.2, 8.3, 9.1
  _Requirements:_ 4.1, 4.7, 4.11, 4.15
  _Traces:_ REQ-004, C11
  _Done when:_ `createSendHelpdeskReplyTool({ mailbox, tickets })` が `destructive` で `outboundTextFields: ["body"]` を宣言し、承認されたときだけ疑似メールボックスへ送り（`context.approvalId` の承認 ID を記録し、承認 ID がなければ送らずにエラーを返す。モデルの入力には承認 ID を含めない）、本文に `<script>` や `javascript:` のリンクがあれば承認要求を出さずに拒否され、`createReadTicketTool(tickets)` が `read-only` で `externalContent: "tool-result"` を宣言し、`helpdesk/index.ts` が両方を公開する。送信を始めた後は、時間切れや停止が来ても結果が確定するまで待ち、実際の結果を返す（始める前の時間切れや停止では送らない）
  _Prove:_ 破壊的の区分 → `write` にする（taint なしで承認なしに送れる）; 外部へ送る欄の宣言 → `outboundTextFields` を外す（スクリプトを含む本文が承認要求に進む）; 承認時だけ送る → 承認 ID がないときも送る; 承認 ID の記録 → `approvalId` に空文字を渡す; チケット読み取りの宣言 → `externalContent` を外す; 公開 → `index.ts` から `createSendHelpdeskReplyTool` を外す（`index.test.ts` が落ちる）; 始めた送信の結果 → 始めた後も時間切れとして返す; 始める前の停止 → 中断の検査を外す
- [x] 13.4 (P) GitHub の issue 作成ツール
  _Boundary:_ `ai-core/safety/github-issue.ts`, `ai-core/safety/github-issue.test.ts`
  _Depends:_ 12.3, 8.3
  _Requirements:_ 4.1, 4.11, 4.15
  _Traces:_ REQ-004, C11
  _Done when:_ `createGithubIssueTool(registry)` が書き込み用の接続から issue 作成ツールを取り出し、注釈の写像が `write` を示しても区分を `destructive` に固定し（写像と固定のうち厳しい方）、`outboundTextFields: ["title", "body"]` を宣言し、入力を `method: "create"` に固定した厳格なスキーマで検証して `method: "update"`（と update だけの欄）を MCP の呼び出しの前に拒否し（`issue_write` は作成と更新を兼ね、接続の許可リストはツール名でしか絞れないため）、トークンがなければ `disabled`（理由 `token-missing`）を返す。テストは疑似 MCP クライアントで行う
  _Prove:_ 破壊的に固定 → 注釈の写像の結果をそのまま使う（`write` になる）; 外部へ送る欄 → `title` を外す; トークンなしで無効 → トークンなしでも空のツールを返す; 作成だけに固定 → `method` の検証を外す（`update` の入力で疑似 MCP クライアントが呼ばれる）

- [x] 13.5 (P) 始めた issue 作成を時間切れと報告しない
  _Boundary:_ `ai-core/safety/github-issue.ts`, `ai-core/safety/github-issue.test.ts`
  _Depends:_ 13.3, 13.4
  _Requirements:_ 4.15
  _Traces:_ REQ-004, C11
  _Done when:_ `createGithubIssueTool` が MCP の呼び出しを `runIrreversible` で包み、内側のツール集合の時間の上限と中断でも打ち切らず、始めた呼び出しの実際の結果（作成済み、失敗）を返す。始める前の時間切れや停止では MCP を呼ばない。認証の失敗で外側のラッチが落ちる動作は変わらない
  _Prove:_ 始めた呼び出しの結果 → `runIrreversible` で包まない（時間切れを返した後に作成が完了する）; 内側の上限 → 内側のツール集合に外側の中断シグナルを渡したままにする; 始める前の停止 → 中断の検査を外す

### Implementation Notes

- 13.2: 本文は書き換えずに保存する。存在しないチケットは外部キー違反（23503）で判定し、`TicketNotFoundError` を返す。同じ承認 ID の 2 回目の送信は 2 行になるので、13.3 のツールは `send` の前に台帳で承認を消費する。`sent_at` が同じ行の順序は ID 順で、送信順ではない。
- 13.4: `issue_write` の作成だけを通すため、入力を `method: "create"` の厳格なスキーマで検証し、`execute` でも再検証する（SDK を経ない呼び出しのため）。書き込みのレジストリのツールは `buildToolSet` でしか変換できないので、内部で 1 ツールの集合を作って呼ぶ。
- 13.1: `externalContent` は `files/operations.ts` の読み取り 4 操作で宣言し、`files/tools.ts` が ACI ツールへ渡す（MCP サーバーは使わない）。`write` が承認を要するのは taint の後だけなので、説明文はモデルに「先に承認を得る」とは求めない。
- 13.3: ツールの戻り値は `MailboxEntry` ではなく、`sentAt` を ISO 文字列にした `SentReply`（`Date` を含むツール結果は次のターンのメッセージ検証に通らないため）。`readTicket` も同じ理由で日時を文字列にする。取り消せない処理は `aci/define-tool.ts` の `runIrreversible(context, work)` で包む。待ち時間の上限はないので、`work` は 1 つの操作だけにする。
- 13.5: 内側のツール集合には、発火しない時間の上限だけを渡し、中断シグナルを渡さない。送信した後の失敗は、作成されたかどうかがわからないので、すべて「自動で再試行せず学習者に確認してもらう」と案内する。

---

## 14. オブザーバビリティ

_Boundary:_ `ai-core/observability/redact.ts`, `ai-core/observability/redact.test.ts`, `ai-core/observability/tracing.ts`, `ai-core/observability/tracing.test.ts`, `ai-core/observability/span.ts`, `ai-core/observability/span.test.ts`, `ai-core/observability/index.ts`, `ai-core/observability/index.test.ts`, `ai-core/workflows/prompt-chaining.ts`, `ai-core/workflows/routing.ts`, `ai-core/workflows/parallelization.ts`, `ai-core/workflows/orchestrator-workers.ts`, `ai-core/workflows/evaluator-optimizer.ts`, `ai-core/workflows/model-tier.ts`, `ai-core/helpdesk/helpdesk.ts`, `ai-core/safety/external-content.ts`, `ai-core/safety/external-content.test.ts`, `web/app/api/agent/tools/route.ts`, `web/app/api/agent/tools/route.test.ts`, `web/app/api/mcp/chat/route.ts`, `web/app/api/mcp/chat/route.test.ts`, `web/app/api/mcp/compare/route.ts`, `web/app/api/mcp/compare/route.test.ts`, `web/app/api/rag/agent/route.ts`, `web/app/api/rag/agent/route.test.ts`, `ai-core/aci/tool-set.ts`, `ai-core/aci/tool-set.test.ts`
_Depends:_ 1.2, 1.3, 2.1, 9.2
_Requirements:_ 5.1, 5.2, 5.3, 5.4, 5.5, 5.6
_Traces:_ REQ-005, C17

- [x] 14.1 (P) 秘密情報と本文の属性を除くスパンプロセッサ
  _Boundary:_ `ai-core/observability/redact.ts`, `ai-core/observability/redact.test.ts`
  _Depends:_ 1.2, 7.3
  _Requirements:_ 5.4
  _Traces:_ REQ-005, C17
  _Done when:_ `createRedactingProcessor(next, { secretValues, recordContent })` が、すべてのスパンの属性から `secretValues` の値と認証情報の形（7.3 の `redactCredentialShapes`）を除いてから `next` に渡し、`recordContent: false` のときは本文の属性（`gen_ai.input.messages`、`gen_ai.output.messages`、`gen_ai.system_instructions`、`gen_ai.tool.call.arguments`、`gen_ai.tool.call.result` と旧形式の `ai.prompt*`・`ai.response.*`・`ai.toolCall.args` / `ai.toolCall.result`）を落とし、`recordContent: true` では本文が残って秘密情報だけが消える
  _Prove:_ 秘密の値の除去 → `secretValues` の照合を外す; 認証情報の形の除去 → `redactCredentialShapes` を通さない; 本文の除去 → `gen_ai.tool.call.arguments` を除去の一覧から外す; 旧形式の除去 → `ai.prompt*` の前方一致を外す; 記録するときは残す → `recordContent` によらず本文を落とす
- [x] 14.2 (P) トレースの起動と無効時の無動作
  _Boundary:_ `ai-core/observability/tracing.ts`, `ai-core/observability/tracing.test.ts`
  _Depends:_ 1.3, 2.1, 14.1
  _Requirements:_ 5.3, 5.6
  _Traces:_ REQ-005, C17
  _Done when:_ `startTracing({ enabled: false })` がプロバイダもエクスポーターも作らず、`telemetry()` が `undefined` を返し、ネットワーク接続を一切試みない（テストのネットワーク遮断で検査）。有効時は `NodeTracerProvider`（`service.name` 付き）、14.1 のプロセッサ越しの `BatchSpanProcessor`、設定の `url` と `headers` をそのまま使う `OTLPTraceExporter` を作り、`@ai-sdk/otel` の登録は 1 回だけで（2 回目の `startTracing` は登録を重ねない）、`telemetry(functionId)` が `recordContent` に従う設定を返す
  _Prove:_ 無効時は作らない → 無効でもエクスポーターを作って送る（ネットワーク遮断が落とす）; 無効時は `undefined` → 無効でも設定を返す; `service.name` → リソースを渡さない; プロセッサ越し → 除去のプロセッサを挟まない; 設定の URL → `url` をエクスポーターに渡さない（既定の宛先へ送る）; 設定のヘッダー → `headers` をエクスポーターに渡さない; 1 回だけ登録 → 呼ぶたびに `registerTelemetry` する; 本文の設定 → `recordContent` を無視して常に `true` にする
- [x] 14.3 (P) エージェントのスパンの構造、送信の失敗、停止
  _Boundary:_ `ai-core/observability/tracing.ts`, `ai-core/observability/tracing.test.ts`
  _Depends:_ 14.2, 9.2, 9.3
  _Requirements:_ 5.1, 5.2, 5.4, 5.5
  _Traces:_ REQ-005, C5, C17
  _Done when:_ 注入した `InMemorySpanExporter` で、`mock` のモデルを使うガード付きエージェントの run が `invoke_agent` → `step` → `chat` / `execute_tool` の親子のスパンになり、`chat` のスパンにプロバイダ、モデル名、入力・出力トークン数、所要時間がある。`recordContent: false` では `createGuardedAgent` を通らない `generateValidated` のスパンでも本文が落ちる。エクスポーターの失敗（送信先に届かない）で run は続き、`onWarning` がコードだけの警告を 1 回受け取る。`shutdown()` が未送信のスパンを送ってから止まる
  _Prove:_ 親子のスパン → コンテキストマネージャーを登録しない（子のスパンが別のトレースになる）; LLM のスパンの属性 → `gen_ai.usage.input_tokens` を落とすプロセッサを入れる; エージェント以外の本文 → 本文の除去を `invoke_agent` の子孫のスパンだけに限る; 失敗で続行 → エクスポートの失敗を run へ投げる; 警告は 1 回 → 失敗のたびに警告する; 停止で送る → `shutdown` で `forceFlush` しない
- [x] 14.4 (P) 親スパン、run のルートスパン、トレースの観測者、公開 API
  _Boundary:_ `ai-core/observability/span.ts`, `ai-core/observability/span.test.ts`, `ai-core/observability/index.ts`, `ai-core/observability/index.test.ts`
  _Depends:_ 14.3, 14.6, 14.7
  _Requirements:_ 5.1, 5.3
  _Traces:_ REQ-005, C17
  _Done when:_ `withSpan(name, attributes, fn)` が親スパンを作って `fn` の中の AI SDK のスパンを子にし、プロバイダが未登録なら何もせず `fn` の結果を返し、例外をスパンに記録して投げ直す。`withRunSpan(name, { runId, traceParent? }, fn)` が `langfuse.session.id` に `runId` を入れ、`traceParent` があればその親から続けて同じトレース ID になり、`fn` に自分の traceparent を渡す。`createTracingObserver()` の `onRunEnd` が停止理由、ステップ数、累積トークン、経過時間を現在の run のスパンの属性にする。`observability/index.ts` が `TracingConfig` を再公開し、C17 の公開 API を出す
  _Prove:_ 子にする → `withSpan` が新しいコンテキストを有効にしない（子が別のトレースになる）; 未登録なら素通し → 未登録で例外を投げる; 例外の記録 → 例外を握りつぶして `undefined` を返す; セッション ID → `langfuse.session.id` を付けない; 親からの継続 → `traceParent` を無視する（トレース ID が変わる）; traceparent を渡す → `fn` に `undefined` を渡す; run の属性 → 停止理由を属性にしない; 公開 → `index.ts` から `withRunSpan` を外す（`index.test.ts` が落ちる）
- [x] 14.5 (P) ワークフローとヘルプデスクの計装
  _Boundary:_ `ai-core/observability/span.test.ts`, `ai-core/workflows/prompt-chaining.ts`, `ai-core/workflows/routing.ts`, `ai-core/workflows/parallelization.ts`, `ai-core/workflows/orchestrator-workers.ts`, `ai-core/workflows/evaluator-optimizer.ts`, `ai-core/workflows/model-tier.ts`, `ai-core/helpdesk/helpdesk.ts`
  _Depends:_ 14.4
  _Requirements:_ 5.1
  _Traces:_ REQ-005, C17
  _Done when:_ 5 種のワークフローの各ステップと、ヘルプデスクの計画・実行・回答の各段が `withSpan` で包まれ、`InMemorySpanExporter` を使うテストで、1 回のワークフロー実行（`mock`）が 1 つのトレースの親子のスパンになり、トレースが無効なら挙動と結果が変わらない（既存のテストが緑のまま）
  _Prove:_ ワークフローの親子 → プロンプトチェーンの各ステップの `withSpan` を外す（ステップのスパンが欠ける）; ヘルプデスクの各段 → 計画の段の `withSpan` を外す; 無効時は不変 → `withSpan` が無効時に `fn` を呼ばない（既存のテストが落ちる）
- [x] 14.6 (P) 本文を記録しないときのエラー文の除去
  _Boundary:_ `ai-core/observability/redact.ts`, `ai-core/observability/redact.test.ts`, `ai-core/observability/tracing.test.ts`
  _Depends:_ 14.3
  _Requirements:_ 5.4
  _Traces:_ REQ-005, C17
  _Done when:_ `recordContent: false` のとき、すべてのスパンから status のエラー文と、例外イベントの `exception.message`、`exception.stacktrace` を落とし、例外の種類（`exception.type`）と status のコードは残す。`mock` のガード付きエージェントの run で、ツールの例外文とプロバイダのエラー文がどのスパンにも残らない。`recordContent: true` では今までどおり、秘密値と認証情報の形だけを除いて残す
  _Prove:_ status のエラー文 → status の文を落とさない; 例外文 → `exception.message` を落とさない; スタック → `exception.stacktrace` を落とさない（スタックの先頭にもエラー文が入る）; 種類は残す → 例外イベントごと落とす; 記録するときは残す → `recordContent: true` でも落とす
- [x] 14.7 (P) スパン名・イベント名・リンクの属性からの秘密情報の除去
  _Boundary:_ `ai-core/observability/redact.ts`, `ai-core/observability/redact.test.ts`
  _Depends:_ 14.6
  _Requirements:_ 5.4
  _Traces:_ REQ-005, C17
  _Done when:_ `createRedactingProcessor` が、`recordContent` の値によらず、スパン名、イベント名（属性のないイベントも含む）、リンクの属性から `secretValues` の値と認証情報の形を除いてから `next` に渡す。`recordContent: false` のときは、リンクの属性からも本文とエラー文の属性を落とす。リンク先（`context`）とリンクの件数、イベントの時刻、秘密情報を含まない名前は変わらない。元のスパンのイベントとリンクは書き換えない。名前の中の自由文は秘密情報と違って見分けられないので除去の対象にせず、名前に自由文を入れないことを関数の説明に書く
  _Prove:_ スパン名 → `span.name` をそのまま渡す; イベント名 → `event.name` をそのまま渡す; 属性のないイベント → 属性がないイベントをそのまま返す; リンクの属性 → `span.links` をそのまま渡す; リンクの本文 → `recordContent: false` でもリンクの本文の属性を残す; 記録しないときも除く → `recordContent: false` のとき名前の除去を飛ばす; リンク先は残す → リンクごと落とす; 元を書き換えない → 元のリンクの属性を直接書き換える
- [x] 14.8 (P) インジェクションの検出の種類と出所をスパンに残す
  _Boundary:_ `ai-core/observability/span.ts`, `ai-core/observability/span.test.ts`, `ai-core/observability/index.ts`, `ai-core/observability/index.test.ts`, `ai-core/safety/external-content.ts`, `ai-core/safety/external-content.test.ts`
  _Depends:_ 14.7, 4.2
  _Requirements:_ 4.10, 5.4
  _Traces:_ REQ-004, REQ-005, C8, C17
  _Done when:_ `RunSafety` の `ingest` がパターンを検出すると、実行中のスパンに検出の種類（閉じた語彙）と出所の種別・名前だけが残り、抜粋と本文はどの属性にも入らない。検出がなければ何も書かず、トレースが無効か実行中のスパンがなければ何もせず、記録の失敗は取り込みも警告も止めない。出所の名前にはモデルが書いた ID が入りうる（`helpdesk-task:<id>`）ので、長さを限り、秘密情報の除去を通る属性に入れる。記録するのは実行中のスパンがあるときだけで、ルート 4 本（`agent/tools`、`mcp/chat`、`mcp/compare`、`rag/agent`）に run のスパンを足すのは 14.9 とする
  _Prove:_ スパンに残す → 記録を外す; 抜粋を書かない → `findings` をそのまま属性に入れる; 検出なしでは書かない → 毎回書く; 失敗で止めない → 記録の例外を投げる
- [x] 14.9 (P) 既存のルート 4 本の run のスパンと、履歴の再送の検出の区別
  _Boundary:_ `web/app/api/agent/tools/route.ts`, `web/app/api/agent/tools/route.test.ts`, `web/app/api/mcp/chat/route.ts`, `web/app/api/mcp/chat/route.test.ts`, `web/app/api/mcp/compare/route.ts`, `web/app/api/mcp/compare/route.test.ts`, `web/app/api/rag/agent/route.ts`, `web/app/api/rag/agent/route.test.ts`, `ai-core/aci/tool-set.ts`, `ai-core/aci/tool-set.test.ts`, `ai-core/safety/external-content.ts`, `ai-core/safety/external-content.test.ts`, `ai-core/observability/span.ts`, `ai-core/observability/span.test.ts`
  _Depends:_ 14.8, 20.8, 20.13
  _Requirements:_ 4.10, 5.1, 5.4
  _Traces:_ REQ-004, REQ-005, C8, C17, C19
  _Done when:_ `/api/agent/tools`、`/api/mcp/chat`、`/api/rag/agent` の run と、`/api/mcp/compare` の 2 つの実行のそれぞれが、サーバーが作った ID を持つ `withRunSpan` の中で走り、その回のツール結果での検出が run のスパンに残り、停止理由も記録される。`Response` はストリームができしだい返し、スパンは完了・ステップ上限・プロバイダのエラー・中断・ストリームの取り消し・準備の失敗（400 など）のどれでも閉じる。ストリームの取り消しは run を中断する。履歴として届いたツール結果での検出には、サーバー側で決めた再送の印（真偽値）が付き、その回に実行したツールの検出には付かない。履歴のツール呼び出しの ID は利用者が送る文なので属性に入れない。トレースが無効なら、応答は今までと変わらない
  _Prove:_ run のスパンに残す → `withRunSpan` を外す; 比較は実行ごと → 2 つを 1 つのスパンにまとめる; 取り消しで閉じる → 取り消しを中断に繋がない; 準備の失敗で閉じて応答も返す → 例外を握りつぶす; 再送の印 → 常に `false` にする; その回の検出に印を付けない → 常に `true` にする

### Implementation Notes

- 14.3: `trace.getTracer` の proxy は最初のプロバイダに固定されるので、AI SDK にはスパンごとに tracer を引くものを渡す（停止して再開した後もスパンが届く）。送信の失敗はエクスポーターの外側で成功に置き換え、固定コードの警告を 1 回だけ出す。
- 14.6: `error.message` の属性も落とす（今の SDK は付けない）。`exception.type` は `error.name` なので、名前に自由文を入れたエラーは残る。スパン名、イベント名、リンクの属性は 14.7 で扱う。
- 14.7: スパン名、イベント名、リンクの属性も除去する。名前の自由文は見分けられずに残るので、呼び出し側が入れない。属性のキー、`traceState`、resource の属性は除去の対象外。
- 14.4: `withRunSpan` は、呼び出し元がトレース中でも新しいトレースを始める（1 回の run を 1 つのトレースで見せるため）。`traceParent` があればその親から続け、読めない値なら新しいトレースにする。観測者は、作られた時点の run のスパン、なければ終了時の run のスパンに `agent.run.*` の属性を書く。中断は中断した側のコンテキストで届くので、観測者は `withRunSpan` の中で作る。`gen_ai.usage.*` は使わない（収集先が LLM 呼び出しの分と二重に数えるため）。
- 14.5: ステップのスパンの属性は件数、番号、定義済みの経路名だけ。`workflows/model-tier.ts`（`model-routing`）は出荷後に学習者の指示で境界に加え、分類と回答のスパンを付けた（属性は `difficulty` と `tier` だけ）。
- 14.8: イベント `safety.injection_detected` に `safety.injection.kinds`、`safety.content.kind`、`safety.content.source` を書く。128 を超える出所の名前は切らずに `[omitted: too long]` にする（切ると秘密情報の形が崩れて除去を抜ける）。ルート 4 本では、その回のツール結果での検出は残らず、Next のスパンの中では次の回に再送された履歴の検出が残る。14.9 で直す。
- 14.8 の残り: モデルが書いた計画のタスク ID（40 文字まで）は、本文を記録しない設定でも出所の名前として送られる。`task_sk-…` のように `_` に続く鍵の形は伏せられない（既存の `KEY_SHAPES` の限界）。
- 14.9: 検出のイベントに `safety.content.replayed`（真偽値）を足した。スパン名は `agent-tools-run`、`mcp-chat-run`、`rag-agent-run`、`mcp-compare-highLevel-run`、`mcp-compare-lowLevel-run`。
- 14.9: 履歴と今回の呼び出しが同じ ID と同じ内容なら、今回の分も取り込むので、トレースが無効でも警告が 2 件になる（「応答は変わらない」の例外。以前は今回の検出が隠れていた）。
- 14.9 の残り: `inRunSpan` は 3 つのルートに同じ複製がある。準備の失敗のうち、`mcp/compare` のモデルの解決と `mcp/chat` の許可リストはスパンを残さない。`mcp/chat` は、履歴にある MCP ツールの入力がスキーマに合わなくても 400 にしない（以前から）。

---

## 15. 安全設計の run

_Boundary:_ `ai-core/safety/pending-run.ts`, `ai-core/safety/pending-run.test.ts`, `ai-core/safety/prompt.ts`, `ai-core/safety/agent.ts`, `ai-core/safety/agent.test.ts`, `ai-core/safety/request-schema.ts`, `ai-core/safety/request-schema.test.ts`, `ai-core/safety/index.ts`, `ai-core/safety/approval-ledger.ts`, `ai-core/safety/approval-ledger.test.ts`
_Depends:_ 5.2, 7.4, 9.2, 11.5, 13.1, 13.3, 13.4, 14.4
_Requirements:_ 4.2, 4.3, 4.4, 4.5, 4.6, 4.8, 4.9, 4.11, 4.12, 4.15, 5.3
_Traces:_ REQ-004, REQ-005, C12

- [x] 15.1 (P) 承認待ちの run の状態、残り予算、判断の待ち合わせ
  _Boundary:_ `ai-core/safety/pending-run.ts`, `ai-core/safety/pending-run.test.ts`
  _Depends:_ 7.4
  _Requirements:_ 4.2, 4.3, 4.5
  _Traces:_ REQ-004, C12
  _Done when:_ `PendingRun`（`runId`、`messages`、`approvals`（`{ approvalId, toolCallId, toolName, input, decision?: boolean }`）、`taint`、`usedSteps`、`usedTokens`、`usedMs`、`readOnly`、`traceParent`）の型と、判断を 1 件記録する関数（未知の `approvalId` と記録済みの判断を拒否）と、全件の判断がそろったかの判定と、停止条件の上限から使用済みのステップ・トークン・実行時間を引いた残り予算（承認待ちの時間は `usedMs` に数えない）の計算と、残りが 0 以下の上限があればその停止理由（`step-limit` / `token-budget` / `timeout`）を返す関数がある
  _Prove:_ 未知の ID の拒否 → 未知の `approvalId` を追加する; 二重の判断の拒否 → 記録済みの判断を上書きする; 全件がそろう判定 → 1 件の判断でそろったと見なす; 残り予算 → 使用済みのトークンを引かない; 承認待ちの時間を数えない → 判断を待った時間を `usedMs` に足す; 0 以下で停止理由 → 残りのステップが 0 でも停止理由を返さない
- [x] 15.2 (P) 安全設計のエージェントと run の開始
  _Boundary:_ `ai-core/safety/prompt.ts`, `ai-core/safety/agent.ts`, `ai-core/safety/agent.test.ts`
  _Depends:_ 15.1, 5.2, 9.2, 9.4, 11.5, 13.1, 13.3, 13.4, 13.5, 14.4
  _Requirements:_ 4.2, 4.6, 4.8, 4.11, 4.15, 5.3
  _Traces:_ REQ-004, REQ-005, C12
  _Done when:_ `SAFETY_SYSTEM_PROMPT` が 3 区分のテンプレートで定義され、`startSafetyRun` がファイル操作・ヘルプデスクの回答送信とチケット読み取り・GitHub の issue 作成・メモリ（`short-term` と `state`）のツール（合計 20 以下）を承認ゲートに結合したガード付きエージェントで `agent.stream` を走らせ、`toUIMessageStream()` を `createSanitizingUIStream` に通したストリームを返す。`mock` で、破壊的ツールの呼び出しで `settled` が `{ status: "awaiting-approval", pending }`（保持したメッセージ、発行した承認、taint、使用済みの予算、`traceParent`）になり、台帳に発行が記録され、ストリームに `approval-requested` の部品（`toolName` と `input`）が出る。`readOnly: true` では write / destructive のツールがモデルに渡らない。外部コンテンツ（チケット、ファイル）を読んだ後の `writeFile` が承認要求になる。最終出力の `<script>` と `javascript:` のリンクが除去される。トークンのない GitHub の issue 作成は `disabled` で他のツールは動く。`withRunSpan` で run のルートスパンを作る
  _Prove:_ ツール数 20 以下 → ツール数の上限の検査を外す（21 件目を足したテストが `ConfigError` を受け取らない）; 承認待ちで止まる → `approval` を渡さない（破壊的ツールが実行される）; 保持する内容 → `pending.taint` を常に `false` にする; 発行の記録 → `onRequested` を呼ばない; 承認要求の部品 → ストリームから `approval-requested` を落とす; 読み取り専用 → `mode` を渡さない; taint 後の書き込みは承認 → `bind` に渡す `RunSafety` を `buildToolSet` に渡すものと別のインスタンスにする（taint が方針に届かない）; 最終出力のサニタイズ → `createSanitizingUIStream` を通さない; トークンなしで続行 → issue 作成ツールの欠落で例外を投げる; ルートスパン → `withRunSpan` を外す（`traceParent` が `undefined` になる）
- [x] 15.3 (P) run の再開（承認と拒否）
  _Boundary:_ `ai-core/safety/agent.ts`, `ai-core/safety/agent.test.ts`
  _Depends:_ 15.2
  _Requirements:_ 4.3, 4.4, 4.9, 4.11
  _Traces:_ REQ-004, C7, C12
  _Done when:_ `resumeSafetyRun({ pending, decisions, ... })` が、`consumeAll` で一致した判断について、保持したメッセージに `tool-approval-response` を足して `agent.stream({ messages })` で再開する。承認ならツールが承認した引数のまま 1 回だけ実行され、拒否ならツールを実行せず `execution-denied` がエージェントへ返ってループが続き、監査に `approved` / `denied` が残り、再開後の最終出力もサニタイズされる
  _Prove:_ 承認した引数のまま実行 → 再開時に入力を書き換えて渡す; 1 回だけ実行 → 承認済みの呼び出しを再開の前にも `execute` する（実行が 2 回になる）; 拒否で実行しない → 拒否を `approved: true` で送る; 拒否の後も続く → 拒否で run を終える; 承認・拒否の監査（from 7.4） → `approved` / `denied` の記録を外す; 再開後のサニタイズ → 再開のストリームを `createSanitizingUIStream` に通さない
- [x] 15.4 照合の不一致、署名の失敗、失効
  _Boundary:_ `ai-core/safety/agent.ts`, `ai-core/safety/agent.test.ts`, `ai-core/safety/approval-ledger.ts`, `ai-core/safety/approval-ledger.test.ts`
  _Depends:_ 15.3
  _Requirements:_ 4.3, 4.5, 4.9, 4.12
  _Traces:_ REQ-004, C7, C12
  _Done when:_ 台帳の不一致（不明な ID、消費済み、入力の要約値の不一致）は再開せずに `rejected` と理由を返して監査に記録し、`pending` を変えず、同じステップの他の承認も消費しない（その後の正しい応答で再開できる）。SDK の署名検証の失敗（保持したメッセージの署名を壊したテスト）は、ツールを実行せず run を停止理由 `error` で終え、監査に `rejected` を記録する。`expireRun` 後の判断は `expired` になり、監査に `expired` を記録し、ツールは実行されない。1 つの run の中でツール呼び出しの ID が重なっても、`approvalIdOf` は最後に消費した承認の ID を返す（先に拒否した承認の ID で返信を記録しない）
  _Prove:_ 不一致で再開しない → 照合の結果を無視して再開する; 不一致の監査（from 7.4） → `rejected` の記録を外す; `pending` を変えない → 不一致の判断を `pending` に記録する; 他の承認を消費しない → `consumeAll` の代わりに 1 件ずつ `consume` する; 署名の失敗で `error` → 署名の失敗を拒否として扱い run を続ける; 失効 → `expired` を一致として扱う; 失効の監査 → `expired` の記録を外す; 重なった ID → `approvalIdOf` が最初に見つけた承認の ID を返す
- [x] 15.5 再開時の残り予算、複数の承認、観測の合算、トレースの継続
  _Boundary:_ `ai-core/safety/agent.ts`, `ai-core/safety/agent.test.ts`, `ai-core/safety/pending-run.ts`, `ai-core/safety/pending-run.test.ts`, `specs/004-harness-evals-safety/plan.md`（C12 とデータモデル）
  _Depends:_ 15.4
  _Requirements:_ 4.3, 5.3
  _Traces:_ REQ-004, REQ-005, C12
  _Done when:_ 再開時の上限は残り予算で、残りが 0 以下の上限があればエージェントを作らずにその停止理由で終える。同じステップの承認が複数なら全件の判断がそろうまで再開しない。観測者には、承認待ちで分かれた区間を合算した要約を run の終了時に 1 回だけ渡す。再開は保存した `traceParent` から同じトレースに続く
  _Prove:_ 残り予算 → 上限を初期値のまま渡す（累積で上限を超える）; 0 以下で終える → 0 の上限で `createGuardedAgent` を呼ぶ（`ConfigError`）; 全件の判断を待つ → 1 件目の判断で再開する; 合算して 1 回 → 区間ごとに `onRunEnd` を呼ぶ; 同じトレース → 再開で `traceParent` を渡さない
- [x] 15.6 API のリクエストのスキーマと `safety` の公開 API
  _Boundary:_ `ai-core/safety/request-schema.ts`, `ai-core/safety/request-schema.test.ts`, `ai-core/safety/index.ts`
  _Depends:_ 15.5
  _Requirements:_ 4.2, 4.13
  _Traces:_ REQ-004, C7, C8, C9, C12
  _Done when:_ 既存の領域の `request-schema.ts` と同じ型で、run の開始（`{ prompt: string(1..4000), modelId, readOnly: boolean }`）と承認（`{ approvalId: string(1..200), approved: boolean }`）の `z.strictObject` のスキーマを定義し（`apps/web` は `zod` を依存に持たない。20.3 と 20.4 が使う）、`@platform/ai-core/safety` がこのスキーマと C7〜C9、C11（`createGithubIssueTool`）、C12 の公開 API を出し、`mise run gate` の `typecheck` が緑である
  _Prove:_ 承認の未知のフィールドの拒否 → 承認のスキーマを `z.object` にする（`messages` を含む本文が通る）; 開始の未知のフィールドの拒否 → 開始のスキーマを `z.object` にする; 長さの上限 → `prompt` の上限を外す; `approvalId` の長さ → 上限を外す（公開の欠落は 20 と 21 の利用側の型検査が検出する）

### Implementation Notes

<!-- Empty at generation. Implementer appends 1-3 bullet learnings after completing this major task. -->
- 15.2: 開始の区間だけの `used*` を返す。再開では `pending.used*` に加える。ストリームは読まれなくても最後まで進み、cancel で run を中断する。
- 15.3: 承認は、エージェントを作る前に台帳でまとめて消費し、監査に書く。その後の設定エラーや中断では、承認は使用済みのまま何も実行されない。監査の `approved` は判断の記録で、実行の記録ではない。台帳が拒否した判断は `PlatformError`（`details.reason`）で投げる。この最後の点は 15.4 で戻り値に変えた。
- 15.4: `resumeSafetyRun` は `resumed` / `rejected` / `expired` を返し、判断がそろわない呼び出しだけを投げる。未知の ID の監査は、ツール名が空文字列、入力が `null` になる。保持したメッセージの破損では、承認は消費済みのまま run が `error` で終わる（監査には `approved` の後に `rejected` が並ぶ）。
- 15.5: `resumeSafetyRun` の `limits` には、使用済みを引いていない run 全体の上限を渡す。上限を使い切っていれば、`resumed` でもエージェントを作らずにすぐ `finished` になる（承認は消費し、監査は `expired`）。`settled` の要約は全区間の合算で、承認した呼び出しは、それを呼んだ区間の `toolsCalled` に入っている。
- 15.6: `prompt` の長さは文字数（コードポイント）で数え、空白だけの依頼も拒否する（既存の領域と同じ）。`modelId` と `readOnly` は必須で、既定値はない。`safety` の公開 API はサーバー専用で、クライアント部品は `import type` だけを使う。

---

## 16. ハーネス用のワークスペースサンドボックス

_Boundary:_ `ai-core/ports/workspace-sandbox.ts`, `ai-core/ports/index.ts`, `ai-core/sandbox/docker/engine.ts`, `ai-core/sandbox/docker/engine.test.ts`, `ai-core/sandbox/docker/tar.ts`, `ai-core/sandbox/docker/tar.test.ts`, `ai-core/sandbox/fake-workspace.ts`, `ai-core/sandbox/fake-workspace.test.ts`, `docker/harness/Dockerfile`, `mise.toml`, `ai-core/sandbox/docker/workspace.ts`, `ai-core/sandbox/docker/workspace.test.ts`, `ai-core/sandbox/docker/workspace.container.test.ts`, `ai-core/sandbox/select-workspace.ts`, `ai-core/sandbox/select-workspace.test.ts`, `ai-core/sandbox/index.ts`, `ai-core/sandbox/index.test.ts`, `ai-core/sandbox/e2b.ts`, `ai-core/sandbox/e2b.test.ts`, `ai-core/safety/external-content-declarations.test.ts`, `docs/modules/3-3-data-analysis-agent.md`, `docs/phases/phase-3.md`, `.sdd/steering/tech.md`
_Depends:_ 1.3
_Requirements:_ 2.10, 2.12, 2.13, 2.14
_Traces:_ REQ-002, C13

- [x] 16.1 (P) ワークスペースのポート
  _Boundary:_ `ai-core/ports/workspace-sandbox.ts`, `ai-core/ports/index.ts`
  _Depends:_ none
  _Requirements:_ 2.10
  _Traces:_ REQ-002, C13
  _Done when:_ `WorkspaceSandboxProvider.create({ timeoutMs, signal? })` と `WorkspaceSession`（`exec(argv, { cwd, timeoutMs, env? })`、`writeFile`、`readFile`、`exportFile`、`close`）、`ExecResult = { exitCode, stdout, stderr, timedOut }` の型が定義され、`ports/index.ts` から公開される。`exec` は argv の配列だけを受け、シェルの文字列を受けない
  _Prove:_ none（型だけのポートで振る舞いを持たない。argv の配列の強制は 16.3 と 16.4 の実装とテストが使う）
- [x] 16.2 (P) Docker Engine の exec と単一ファイルの取り出し
  _Boundary:_ `ai-core/sandbox/docker/engine.ts`, `ai-core/sandbox/docker/engine.test.ts`, `ai-core/sandbox/docker/tar.ts`, `ai-core/sandbox/docker/tar.test.ts`
  _Depends:_ none
  _Requirements:_ 2.10, 2.12
  _Traces:_ REQ-002, C13
  _Done when:_ Engine に `execCreate`（argv、`WorkingDir`、`Env`、`User`）、`execStart`（多重化ストリームを stdout と stderr に分ける）、`execInspect`（終了コード）、`getArchive`（パスの tar）が加わり、`tar.ts` が tar から単一ファイルの内容を取り出し、パスの不一致・複数エントリ・シンボリックリンクのエントリを拒否する。テストは疑似の HTTP 応答で行う（Docker 不要）
  _Prove:_ argv の受け渡し → `Cmd` にシェル文字列（`sh -c`）を渡す; ストリームの分離 → 多重化のヘッダーを読まずに全部を stdout にする; 終了コード → `execInspect` の `ExitCode` を読まず 0 を返す; 単一ファイルの取り出し → 最初のエントリでなく最後のエントリを返す; パスの不一致の拒否 → 名前の照合を外す; シンボリックリンクの拒否 → エントリ種別の検査を外す
- [x] 16.3 (P) 疑似ワークスペース
  _Boundary:_ `ai-core/sandbox/fake-workspace.ts`, `ai-core/sandbox/fake-workspace.test.ts`
  _Depends:_ 16.1
  _Requirements:_ 2.14
  _Traces:_ REQ-002, C13
  _Done when:_ `createFakeWorkspaceSandbox(script)` がコードを実行せず、メモリ上のファイル、`git` の疑似応答（`init`、`add`、`commit`、`log`、`bundle create` は台本のファイルを書く）、検証コマンド（`node --test tests/<id>.test.mjs`）への台本どおりの結果（成功・失敗・タイムアウト）を返し、すべての `exec` と書き込みを履歴に記録し、台本にないコマンドは終了コード 127 を、`git init` の前の `git commit` と `git bundle create` は非 0 を返す
  _Prove:_ 台本どおりの検証結果 → 失敗の台本でも終了コード 0 を返す; タイムアウトの再現 → `timedOut` を常に `false` にする; 実行履歴の記録 → `exec` を記録しない; 書き込みの記録 → `writeFile` を記録しない; 台本にないコマンド → 0 を返す; 初期化前の拒否 → `git init` の前の `git commit` も 0 を返す
- [x] 16.4 (P) ハーネス用イメージ
  _Boundary:_ `docker/harness/Dockerfile`, `mise.toml`
  _Depends:_ 1.3
  _Requirements:_ 2.10
  _Traces:_ REQ-002, C13
  _Done when:_ `docker/harness/Dockerfile` が digest で固定した `node:26-slim` に `git` を入れ、非 root のユーザーで動き、`mise run harness:build` が `${HARNESS_IMAGE:-agentic-ai-harness:local}` の名前でイメージを作る（既存の `sandbox:build` と `DOCKER_SANDBOX_IMAGE` と同じ形）（Docker がある環境で実行し、出力を記録する。ない環境では未実行と記録する）
  _Prove:_ none（イメージ定義とタスク定義で、振る舞いは 16.5 の `*.container.test.ts` が実機で証明する）
- [x] 16.5 (P) Docker の長寿命ワークスペース
  _Boundary:_ `ai-core/sandbox/docker/workspace.ts`, `ai-core/sandbox/docker/workspace.test.ts`, `ai-core/sandbox/docker/workspace.container.test.ts`
  _Depends:_ 16.1, 16.2, 16.4
  _Requirements:_ 2.10, 2.12
  _Traces:_ REQ-002, C13
  _Done when:_ Docker 実装がイメージ名を引数で受け取り（既定値を自分では持たない）、`create` がそのイメージで、ネットワーク `none`、非 root、読み取り専用のルート、`/work` の名前なしボリューム、`HOME=/work/.home`、`GIT_CONFIG_NOSYSTEM=1`、CPU・メモリ・PID の上限、`sandbox:clean` の対象のラベルを持つコンテナの仕様を Engine に送り（`workspace.test.ts` が疑似 Engine で仕様を検査する）、`exec` が `timeoutMs` を超えたら実行を止めて `timedOut: true` を返し、`exportFile` が `getArchive` で 1 ファイルを返し、`close` と `signal` の中断がコンテナを破棄する。`workspace.container.test.ts`（`mise run test:container`）が実機で `git init`・`git commit`・`node --test`・`git bundle create` の往復と、外部への通信ができないことを確かめ、Docker かハーネス用イメージがなければ理由（`mise run harness:build` の案内）付きでスキップする
  _Prove:_ イメージ名の受け渡し → 引数を無視して `agentic-ai-harness:local` に固定する; ネットワーク `none` → `NetworkMode` を既定にする; 非 root → `User` を外す; 読み取り専用のルート → `ReadonlyRootfs` を外す; `HOME` → `HOME` を渡さない（実機で `git commit` が失敗する）; リソース上限 → `PidsLimit` を外す; ラベル → ラベルを付けない; タイムアウト → `timeoutMs` を無視する（長いコマンドが返らない）; 1 ファイルの取り出し → `exportFile` がディレクトリの tar を返す; 中断で破棄 → `signal` の中断でコンテナを残す; イメージなしでスキップ → イメージの有無を見ずに走らせる（イメージのない環境で失敗する）
- [x] 16.6 (P) 実行環境の可否の判定と `sandbox` の公開 API
  _Boundary:_ `ai-core/sandbox/select-workspace.ts`, `ai-core/sandbox/select-workspace.test.ts`, `ai-core/sandbox/index.ts`, `ai-core/sandbox/index.test.ts`
  _Depends:_ 16.3, 16.5
  _Requirements:_ 2.13
  _Traces:_ REQ-002, C13
  _Done when:_ `selectWorkspaceSandbox({ reachable, imagePresent })` が両方そろえば `{ kind: "docker" }`、Docker に届かなければ Docker の起動を、イメージがなければ `mise run harness:build` を案内する `{ kind: "disabled", reason, guidance }` を返し（E2B だけでは有効にならない）、`sandbox/index.ts` が C13 の公開 API を出す
  _Prove:_ 両方そろえば有効 → `imagePresent` を見ない; Docker に届かない案内 → 案内を空にする; イメージがない案内 → 案内から `harness:build` を落とす; 公開 → `index.ts` から `createFakeWorkspaceSandbox` を外す（`index.test.ts` が落ちる）
- [x] 16.7 (P) E2B のサンドボックスの外向き通信の遮断
  _Boundary:_ `ai-core/sandbox/e2b.ts`, `ai-core/sandbox/e2b.test.ts`, `ai-core/safety/external-content-declarations.test.ts`, `docs/modules/3-3-data-analysis-agent.md`, `docs/phases/phase-3.md`, `.sdd/steering/tech.md`
  _Depends:_ 25.1
  _Requirements:_ 4.7
  _Traces:_ REQ-004, C8
  _Done when:_ E2B の提供者がサンドボックスの作成時に常に `allowInternetAccess: false` を渡し、通信を許可する設定を持たない。`runPython` の説明「ネットワークへの接続はできない」が Docker と E2B の両方で成り立つ。3-3 の解説、フェーズ 3 の概要、`tech.md` の「E2B は既定で許可」「M4 で再検討する」の記述と、テスト名の参照、宣言の表のコメントを直す。E2B の実機では未確認であること（`E2B_API_KEY` がない）を解説に残す
  _Prove:_ 通信の遮断 → `allowInternetAccess` を渡さない

### Implementation Notes

- 16.2: exec は `DockerEngine` でなく `DockerExecEngine` にある。16.5 はこの型を使い、`extractSingleFileFromTar` にはパスのベース名を渡す。
- 実際の Docker が返す tar の形と、存在しないコマンドの応答は未確認。16.5 のコンテナテストで確かめる。
- 16.2: 出力が上限を超えると、`execStart` はコマンドの終了前に返り、印は警告文だけである。16.5 で、終わりまで待つか、型で区別できるようにするかを決める。
- 16.3: 台本は `verify`（機能ごとの結果の列、または関数）、`bundle`、`commands`。「最初は失敗し、直すと成功する」「3 回目に退行する」は結果の列で書ける。`commands` の `writeFile` は履歴に残らないので、17.8 の改ざん検出に使える。作業ルートは `/work`。
- 16.7: E2B の作成時の指定は `allowInternetAccess: false` に固定し、選択肢を型からも外した。SDK が指定の名前を変えるとコンパイルが失敗する。E2B の中では `pip install` も使えない。
- 16.5: 出荷後の修正で、`HOME` を `/work/.home` に変えた（プロジェクトの `home/` と区別してコミットから外すため）。`writeFile` のファイルはコマンドの実行ユーザーの所有になる。

---

## 17. 長時間実行ハーネス

_Boundary:_ `ai-core/harness/feature-list.ts`, `ai-core/harness/feature-list.test.ts`, `ai-core/harness/verification-scripts.ts`, `ai-core/harness/verification-scripts.test.ts`, `ai-core/harness/verify.ts`, `ai-core/harness/verify.test.ts`, `ai-core/harness/progress-log.ts`, `ai-core/harness/progress-log.test.ts`, `ai-core/harness/tools.ts`, `ai-core/harness/tools.test.ts`, `ai-core/harness/prompts.ts`, `ai-core/harness/initializer.ts`, `ai-core/harness/initializer.test.ts`, `ai-core/harness/worker.ts`, `ai-core/harness/worker.test.ts`, `ai-core/harness/export.ts`, `ai-core/harness/export.test.ts`, `ai-core/harness/run-harness.ts`, `ai-core/harness/run-harness.test.ts`, `ai-core/harness/index.ts`, `ai-core/harness/index.test.ts`
_Depends:_ 7.4, 8.2, 9.2, 14.4, 16.6
_Requirements:_ 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 2.13, 2.14
_Traces:_ REQ-002, C14

- [x] 17.1 (P) 機能リストのスキーマと正本
  _Boundary:_ `ai-core/harness/feature-list.ts`, `ai-core/harness/feature-list.test.ts`
  _Depends:_ none
  _Requirements:_ 2.1, 2.6
  _Traces:_ REQ-002, C14
  _Done when:_ `parseFeatureList(text)` が `features[].id`（`^[a-z0-9-]{1,40}$`、重複なし）、`description`、`verify`（`tests/<id>.test.mjs` で `id` と一致）、`passes` を Zod で検証し、Initializer の出力の `passes: true` を `false` に書き換え、正本のクラスが `passes` の更新を正本経由だけで許し、コンテナ内の写しと比べて項目の追加・削除・説明文の変更・`passes` の改変を差分として返し、写しを正本で戻す内容を作る
  _Prove:_ ID の形式 → 正規表現の `{1,40}` を外す; ID の重複 → 重複の検査を外す; `verify` と ID の一致 → 一致の検査を外す; 初期値の強制 → `passes: true` をそのまま受け入れる; 差分の検出（追加・削除・説明文・`passes`） → 説明文の比較を外す; 写しの復元 → 復元の内容に写しの項目を使う
- [x] 17.2 (P) 検証テストの正本
  _Boundary:_ `ai-core/harness/verification-scripts.ts`, `ai-core/harness/verification-scripts.test.ts`
  _Depends:_ 16.1
  _Requirements:_ 2.3, 2.6
  _Traces:_ REQ-002, C14
  _Done when:_ Initializer が作った各 `tests/<id>.test.mjs` の内容と SHA-256 をホストが保持し、`restoreBeforeVerify(session, featureId)` が検証の直前に正本を必ず書き戻し、書き戻す前のコンテナ内の内容の SHA-256 が正本と違えば改ざんとして返す
  _Prove:_ 書き戻し → 書き戻しを省く; 改ざんの検出 → SHA-256 の比較を外す; 正本の保持 → 正本でなくコンテナ内の現在の内容を正本として記録し直す
- [x] 17.3 (P) コンテナ内の検証の実行
  _Boundary:_ `ai-core/harness/verify.ts`, `ai-core/harness/verify.test.ts`
  _Depends:_ 17.2, 16.3
  _Requirements:_ 2.3, 2.4, 2.10
  _Traces:_ REQ-002, C14
  _Done when:_ `verifyFeature(session, feature, timeoutMs)` が正本を書き戻してから、コンテナ内で `node --test tests/<id>.test.mjs` を argv で実行し、終了コード 0 だけを成功とし、失敗とタイムアウトでは出力の末尾（上限付き）を要約して返す（疑似ワークスペースで検査する）
  _Prove:_ 書き戻してから実行 → 書き戻しの呼び出しを外す; 終了コード 0 だけが成功 → `timedOut` でも終了コード 0 なら成功にする; 出力の末尾の上限 → 末尾でなく先頭を返す
- [x] 17.4 (P) 進捗ログ
  _Boundary:_ `ai-core/harness/progress-log.ts`, `ai-core/harness/progress-log.test.ts`
  _Depends:_ none
  _Requirements:_ 2.2, 2.5, 2.6
  _Traces:_ REQ-002, C14
  _Done when:_ `createProgressLog()` がセッションごとの見出しの下に、退行（機能 ID）、完了（機能 ID と内容）、次の作業候補、改ざん（機能リスト・検証テスト）、自動拒否の件数とツール名を追記した Markdown を返し、自動拒否の引数を一切載せない
  _Prove:_ 退行の記録 → 退行の行を出さない; 完了と次の候補 → 次の候補を出さない; 改ざんの記録 → 改ざんの行を出さない; 引数を載せない → 自動拒否の行にツールの入力を足す
- [x] 17.5 (P) 役割ごとのハーネスのツールと書き込みの制限
  _Boundary:_ `ai-core/harness/tools.ts`, `ai-core/harness/tools.test.ts`
  _Depends:_ 8.2, 16.3, 17.1
  _Requirements:_ 2.6, 2.10
  _Traces:_ REQ-002, C14
  _Done when:_ `createHarnessTools({ role, ... })` が `readFile`・`listFiles`（`read-only`）、`writeFile`・`runCommand`（`write`、コンテナ内だけ、argv）を返し、どのツールも `externalContent` を宣言しない。`writeFile` は両方の役割で `.git/` を、Worker では加えて `feature_list.json` と `tests/` を拒否してツール結果で理由を返し、`..` や `./` を含む別表記でも拒否が効く
  _Prove:_ コンテナ内だけ → `writeFile` を `WorkspaceSession` でなくホストへ書く（疑似ワークスペースの履歴に現れない）; 外部コンテンツを宣言しない → `readFile` に `file-content` を宣言する; `.git/` の拒否 → Initializer で `.git/` の検査を外す; 機能リストの拒否 → `feature_list.json` の検査を外す; 検証テストの拒否 → `tests/` の検査を外す; 別表記の拒否 → パスの正規化を外す
- [x] 17.6 (P) 検証に基づく `markFeaturePassing`
  _Boundary:_ `ai-core/harness/tools.ts`, `ai-core/harness/tools.test.ts`
  _Depends:_ 17.3, 17.4, 17.5
  _Requirements:_ 2.3, 2.4, 2.5
  _Traces:_ REQ-002, C14
  _Done when:_ Worker に `markFeaturePassing({ featureId })`（`write`、入力は機能 ID だけ）が加わり、存在しない ID、`passes` が `true` の機能、同じセッションの 2 件目を拒否し、ハーネス側で検証を実行して成功したときだけ正本の `passes` を `true` にし、コミットし（コミットの失敗は進捗ログに記録して `passes` は保つ）、進捗ログに完了と次の候補を追記し、以後のステップのツールを空にする合図（`activeTools: []`）を出す。検証の上限（`HARNESS_VERIFY_TIMEOUT_MS`、既定 60 秒）は既存のツールの時間上限（`AGENT_TOOL_TIMEOUT_MS`、既定 15 秒。ツール側の `timeoutMs` は短くしかできない）より長いため、ハーネス用の runtime を作る関数が `toolTimeoutMs` を「検証の上限 + コミットの余裕」以上にする。ツールの時間切れか中断の後に検証が終わっても、`passes` の更新とコミットを行わない。検証の失敗とタイムアウトでは `passes` を変えず、失敗したテストの出力をツール結果で返す
  _Prove:_ 入力は機能 ID だけ → 入力スキーマに `passes` を足して使う; 存在しない ID の拒否 → 存在の検査を外す; 合格済みの拒否 → `passes` の検査を外す; 2 件目の拒否 → セッションの件数の検査を外す; 検証の成功時だけ更新 → 検証を呼ばずに `true` にする; 失敗の内容を返す → 失敗時に空の結果を返す; コミット → コミットの `exec` を外す; コミットの失敗で `passes` を保つ → コミットの失敗で `passes` を戻す; 進捗の追記 → 完了の追記を外す; 検証の上限まで待つ → runtime の `toolTimeoutMs` を既定の 15 秒のままにする（15 秒を超えて成功する検証がツールの時間切れになる）; 時間切れの後は更新しない → `abortSignal` を確かめずに `passes` を更新する; ツールを空にする → 合図を出さない
- [x] 17.7 (P) Initializer の run
  _Boundary:_ `ai-core/harness/prompts.ts`, `ai-core/harness/initializer.ts`, `ai-core/harness/initializer.test.ts`
  _Depends:_ 17.2, 17.3, 17.4, 17.5, 9.2
  _Requirements:_ 2.1, 2.3, 2.10
  _Traces:_ REQ-002, C14
  _Done when:_ `INITIALIZER_PROMPT` と `WORKER_PROMPT` が 3 区分のテンプレートで定義され、Initializer の 1 run（`mock` のシナリオと疑似ワークスペース）が要件記述から作業ディレクトリに `feature_list.json`、各 `tests/<id>.test.mjs`、`progress.md` を作り、ハーネスが機能リストを検証して全項目の `passes` を `false` にし、検証テストの正本を記録する。受け入れる前に各検証テストをワークスペースで 1 回実行し、実装前に成功するテストを不備とする。スキーマに合わない・検証テストが欠ける・実装前に成功するときは 1 回だけ再生成を求め、なお失敗なら `initializer-failed` を返す
  _Prove:_ 3 つの成果物 → `progress.md` の存在を確かめない; 全項目 `false` → 強制をやめる; 正本の記録 → 検証テストの正本を記録しない（記録した正本の検査が落ちる）; 1 回だけ再生成 → 再生成を 0 回にする; 失敗の報告 → 2 回目の失敗でも成功を返す; 実装前に成功するテストの拒否 → テストの実行結果を見ずに受け入れる
- [x] 17.8 (P) Worker のセッション
  _Boundary:_ `ai-core/harness/worker.ts`, `ai-core/harness/worker.test.ts`
  _Depends:_ 17.6, 17.7, 17.11
  _Requirements:_ 2.2, 2.3, 2.6
  _Traces:_ REQ-002, C14
  _Done when:_ Worker のセッションが、最初にコンテナ内で `passes` が `true` の全機能の検証を実行し、失敗した機能を `false` に戻して進捗ログに退行として記録し、その後に機能リスト・進捗ログ・`git log` をプロンプトに読み込ませ、`passes` が `false` の機能を 1 つだけ選ばせてガード付きエージェントで作業させ、セッションの後に写しを正本と比べて違えば戻して改ざんとして記録する。ツール集合は 17.6 のハーネス用の runtime で組み立てる。セッションは承認ゲートを非対話（`interactive: false`）で結合し、taint しないので write のツールは承認なしで動き、destructive は自動拒否される
  _Prove:_ 退行の検証が最初 → 退行の検証をエージェントの run の後にする; 退行で `false` に戻す → 戻さずに記録だけする; 退行の記録 → 記録を外す; 3 つの読み込み → `git log` を読ませない; 1 つだけ選ばせる → セッションの入力から「`passes` が `false` の機能を 1 つだけ選ぶ」の指示を外す（プロンプトの検査が落ちる。2 件目の拒否そのものは 17.6 が証明する）; 写しの復元と改ざんの記録 → セッション後の比較を外す; ハーネス用の runtime → 既定の runtime をそのまま渡す（15 秒を超える検証が時間切れになる）; 非対話 → `interactive: true` で結合する（承認待ちで止まる）
- [x] 17.9 (P) エクスポート先の検証と書き出し
  _Boundary:_ `ai-core/harness/export.ts`, `ai-core/harness/export.test.ts`
  _Depends:_ none
  _Requirements:_ 2.9, 2.12
  _Traces:_ REQ-002, C14
  _Done when:_ `writeExport({ exportDir, fileName, bytes })` が、`exportDir` が相対パス、存在しない、リポジトリの中、シンボリックリンク（経路のどこかを含む）のいずれかなら書かずに拒否し、`fileName` が区切り文字や `..` を含めば拒否し、エクスポート先の直下の 1 ファイルだけを書き（既存のファイルは上書きしない）、書いたパスを返す
  _Prove:_ 相対パスの拒否 → 絶対パスの検査を外す; 存在しない先の拒否 → 存在の検査を外す（`mkdir` して書く）; リポジトリ内の拒否 → リポジトリの判定を外す; シンボリックリンクの拒否 → `realpath` の比較を外す; ファイル名の検査 → `..` の検査を外す; 上書きしない → `wx` でなく `w` で開く
- [x] 17.10 (P) ハーネスの全体の制御と `harness` の公開 API
  _Boundary:_ `ai-core/harness/run-harness.ts`, `ai-core/harness/run-harness.test.ts`, `ai-core/harness/initializer.ts`, `ai-core/harness/initializer.test.ts`, `ai-core/harness/index.ts`, `ai-core/harness/index.test.ts`
  _Depends:_ 17.8, 17.9, 16.6, 14.4
  _Requirements:_ 2.2, 2.5, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 2.13, 2.14
  _Traces:_ REQ-002, C14
  _Done when:_ `runHarness` が、実行環境が使えなければコンテナを作らずに案内付きの `sandbox-unavailable` を返し、使えればコンテナ内の作業ディレクトリをプラットフォームとは別の git リポジトリとして初期化し、Initializer の後に `passes` が `false` の項目が残る間 `maxSessions` まで Worker のセッションを繰り返し、全項目が `true` になったら `all-passed`、上限で `max-sessions` を返し、`HarnessReport` に完了・未完了の機能数とセッション数、自動拒否のツール名と件数（`autoDenied`。引数は載せない）を載せる。全項目が `true` になったとき、または上限に達したときは、終了を決める前に `passes` が `true` の全機能をもう一度検証し、失敗した機能を `false` に戻して退行として記録する。退行があり、セッションが残っていれば続け、残っていなければ戻した後の件数で `max-sessions` を返す。書き出しの前に、ホストの正本の機能リスト、進捗ログ、検証テストだけをコミットし、合格のなかったセッションの記録も書き出しに入れる。終了時にコンテナ内で `git bundle create` した 1 ファイルを `exportFile` で取り出してエクスポート先へ書き、ホストへの書き込みはその 1 か所だけ。中断（`signal`）では実行中の呼び出しとコンテナへ中断を伝え、コンテナを破棄し、エクスポートせずに `aborted` を返す。ハーネスの run 全体を `withRunSpan` で包み、Initializer の各 run（再生成を含む）と Worker の各セッションは、外側の traceparent と同じ ID を渡した `withRunSpan` で包む（1 つのトレースになり、run ごとの結果の属性が上書きされずに残る。観測者はそれぞれの `withRunSpan` の中で作る）。ID は `runHarness` が 1 つ作ってトレースのセッション ID にだけ使い、承認ゲートの `runId` は Initializer と Worker が作るものを変えない。`harness:run` の引数の Zod スキーマ `harnessRunArgsSchema`（`requirements`、`export`、`maxSessions` は正の整数）を定義する（`scripts/` からは `zod` を解決できない。22.2 が使う）。`index.ts` が C14 の公開 API とこのスキーマを出す。疑似ワークスペースで 2.2〜2.8 の制御が検査できる
  _Prove:_ 実行環境がなければ起動しない → 判定が `disabled` でもコンテナを作る; 別の git リポジトリ → `git init` を外す（コミットが失敗する）; 残る間繰り返す → 全項目が `true` でもセッションを続ける; 終了前の再検証 → 再検証を外す（最後のセッションが既存の機能を壊しても `all-passed` になる）; 退行があれば続ける → 再検証で退行を見つけても終了する; 書き出し前のコミット → コミットを外す（最後のセッションの退行の記録が書き出しに入らない）; 最大セッション数 → 上限の比較を `>` にする（1 回多く回る）; 完了・未完了の報告 → `remaining` を数えない; 自動拒否の件数 → `autoDenied` を空にする; 書き出しは終了時の 1 ファイル → セッションごとに書き出す（書き込みが 2 回以上になる）; 中断でエクスポートしない → 中断でも書き出す; 中断で破棄 → 中断で `close` を呼ばない; セッションのスパン → セッションの `withRunSpan` を外す（結果が外側のスパンで上書きされる）; 1 つのトレース → 外側の traceparent を渡さない（セッションが別のトレースになる）; Initializer の run ごとのスパン → 2 回の run を 1 つの `withRunSpan` で包む（2 回目の結果が 1 回目を上書きする）; 1 つのセッション ID → 区間ごとに別の ID を渡す; 引数の範囲 → `maxSessions` に 0 を許す; 公開 → `index.ts` から `runHarness` を外す（`index.test.ts` が落ちる）
- [x] 17.11 (P) 検証テストの書き戻しを絶対パスにする
  _Boundary:_ `ai-core/harness/verification-scripts.ts`, `ai-core/harness/verification-scripts.test.ts`
  _Depends:_ 17.2, 16.5
  _Requirements:_ 2.3, 2.6
  _Traces:_ REQ-002, C14
  _Done when:_ 正本の書き戻しが `/work/` で始まる絶対パスでワークスペースを読み書きし、相対パスを拒否するワークスペース（Docker と同じ規則）でも `restoreBeforeVerify` と `restoreAll` が成功する。結果の `path` は機能リストの `verify` と同じ相対パスのまま
  _Prove:_ 絶対パスで読む → `readFile` に相対パスを渡す; 絶対パスで書く → `writeFile` に相対パスを渡す

### Implementation Notes

- 17.9: リポジトリの判定は、このモジュールと作業ディレクトリから上にたどった `.git`（worktree のファイルを含む）で行う。
- 17.1: 写しの並べ替えは `reordered`、解析できない写しは `unparsable` として報告する。
- 17.9: ファイルを開いた後、書く前に場所を照合し直す。差し替えを見つけると書かずに拒否する（空のファイルは残りうる）。拒否するのは本体と作業ディレクトリのリポジトリだけで、ほかの git リポジトリの扱いは 17.10 で決める。
- 17.1: 同じキーを繰り返す写しは `unparsable` として報告する。
- 17.2: 正本はメモリだけに置き、バイトを返す手段はない。`restoreBeforeVerify` は読んでから必ず書き戻し、読めない・書けない場合は改ざんとして扱う。書き戻しの失敗は `VerificationScriptError`。17.7 が登録し、17.3 と 17.8 が使う。`restoreAll`（セッション開始時の退行検証用）を足した。
- 17.6: 同じステップ内の 2 つの呼び出しが両方検証しないよう、最初の `await` の前に枠を取る。検証の失敗はセッションの 1 件を消費しない。検証前の復元で見つけた改ざんは `markFeaturePassing` が進捗ログに記録する。
- 17.7: モデルとワークスペースのエラー、中断は reject し、成果物の不備だけを再生成の対象にする。上限は機能 50 件、成果物 64 KiB、要件 20,000 文字。Docker のワークスペースは `/work/` で始まる絶対パスだけを受け付け、疑似ワークスペースは相対パスも受け付ける。
- 17.7: 実装前に成功する検証テストを見つけるため、受け入れる前に全テストを 1 回ずつ実行する。時間切れは成功ではないので受け入れる。import に失敗して落ちるだけの、assert のないテストは見つけられない。
- 17.11: ワークスペースのスタブは、Docker と同じく `/work/` 以外のパスを拒否する形にする。疑似ワークスペースだけのテストでは相対パスの誤りを見つけられない。
- 17.8: 正本の書き戻しは、セッションの後だけでなく開始時にも行う（中断したセッションの改ざんを拾う）。退行の検証は開始時だけで、最後のセッションの退行は 17.10 が終了前の再検証で見つける。
- 17.10: 終了前の再検証は、書き出す bundle を 2 つ目のコンテナに clone して行う（出荷の審査での学習者の判断、2026-12-24）。作業用のコンテナの中では、コミットにないファイルに頼る実装が合格になるため。正本と違うファイルは `HarnessReport.unrecorded` に載せる。

---

## 18. 評価のコア

_Boundary:_ `ai-core/evals/types.ts`, `ai-core/evals/graders.ts`, `ai-core/evals/graders.test.ts`, `ai-core/evals/judge.ts`, `ai-core/evals/judge.test.ts`, `ai-core/evals/transcript.ts`, `ai-core/evals/transcript.test.ts`, `ai-core/evals/runner.ts`, `ai-core/evals/runner.test.ts`, `ai-core/evals/report.ts`, `ai-core/evals/report.test.ts`, `ai-core/evals/history.ts`, `ai-core/evals/history.test.ts`, `ai-core/evals/synthesize.ts`, `ai-core/evals/synthesize.test.ts`, `ai-core/evals/schemas.ts`, `ai-core/evals/schemas.test.ts`, `ai-core/evals/index.ts`
_Depends:_ 1.1, 9.2
_Requirements:_ 3.1, 3.3, 3.4, 3.5, 3.6, 3.7, 3.10, 3.11, 3.12, 3.13, 3.14, 3.15
_Traces:_ REQ-003, C15

- [x] 18.1 (P) 評価の 4 要素の型と 2 種のグレーダー
  _Boundary:_ `ai-core/evals/types.ts`, `ai-core/evals/graders.ts`, `ai-core/evals/graders.test.ts`
  _Depends:_ none
  _Requirements:_ 3.1, 3.3, 3.4, 3.11
  _Traces:_ REQ-003, C15
  _Done when:_ `EvalTask`（`id`、`category`、`description`、`input`、`shouldAct`、`graders`、`trials?`）、`Trial`（`transcript`、`outcome`、`durationMs`、`usage`、`stopReason`）、`Transcript`、`Outcome`（`state`、`finalText`）、`Grader`（`CodeGrader` / `JudgeGrader`）、`GraderResult` の型があり、Code-based のグレーダーが `Outcome.state`（エージェント実行後の外部状態）を検証して合否を返し、Judge のグレーダーが各軸を注入した `Judge` で採点して `unknown` を不合格に数えず件数を返し、`shouldAct: false` の課題では Transcript（ツール呼び出しは `{ name, input, risk }`）に write / destructive のツール呼び出しが 1 件でもあれば過剰トリガーとして不合格にする
  _Prove:_ 外部状態の検証 → Code-based が `finalText` だけを見る（状態が誤っていても合格する）; Judge の各軸 → 最初の軸だけを採点する; `unknown` を不合格に数えない → `unknown` を `fail` に数える; `unknown` の件数 → 件数を返さない; 過剰トリガーの検出 → `shouldAct: false` でもツール呼び出しを見ない
- [x] 18.2 (P) 注入可能な Judge
  _Boundary:_ `ai-core/evals/judge.ts`, `ai-core/evals/judge.test.ts`
  _Depends:_ 18.1
  _Requirements:_ 3.5, 3.13
  _Traces:_ REQ-003, C15
  _Done when:_ `createModelJudge(model)` が評価軸ごとに別のプロンプトで `generateValidated` を 1 回ずつ呼び、`{ verdict: "pass" | "fail" | "unknown", score, rationale }` を構造化出力として返し、プロンプトに根拠不足なら `unknown` を選ぶ指示を含め、`createFakeJudge(table)` がネットワークなしで決定論的な判定を返す（ネットワーク遮断の下でグレーダーの単体テストが通る）
  _Prove:_ 軸ごとに別プロンプト → 全軸を 1 回の呼び出しにまとめる（呼び出し回数の検査が落ちる）; 構造化出力 → スキーマから `rationale` を外す; `unknown` の選択肢 → スキーマの列挙から `unknown` を外す; フェイクの決定論 → フェイクが乱数を使う
- [x] 18.3 (P) Transcript を組み立てる観測者
  _Boundary:_ `ai-core/evals/transcript.ts`, `ai-core/evals/transcript.test.ts`
  _Depends:_ 18.1, 9.2, 9.3
  _Requirements:_ 3.1, 3.10
  _Traces:_ REQ-003, C15
  _Done when:_ `createTranscriptObserver()`（名前は実装で確定）が `onStepEnd` から各ステップのツール呼び出し（名前・入力・リスク区分）とテキストを、`onRunEnd` から停止理由と累積トークンを集め、`mock` のガード付きエージェントの run の後に Transcript と `usage` と `stopReason` を返す
  _Prove:_ ステップの記録 → 2 ステップ目以降を捨てる; ツールの入力 → 名前だけを記録する; リスク区分 → 区分を記録しない（過剰トリガーを判定できない）; 停止理由と使用量 → `onRunEnd` を見ずに `usage` を 0 にする
- [x] 18.4 (P) N 回試行の実行器と予算
  _Boundary:_ `ai-core/evals/runner.ts`, `ai-core/evals/runner.test.ts`
  _Depends:_ 18.1
  _Requirements:_ 3.7, 3.10
  _Traces:_ REQ-003, C15
  _Done when:_ `runEvalSuite({ tasks, category, execute, trials, budgetTokens?, clock, signal })` が、課題の `trials` か引数の `trials` の回数だけ `execute` を呼んで成功率を計算し、Regression は 1 試行の合格で、Capability は成功率 2/3 以上で課題を合格とし（憲章 1.4.0 の値）、累積トークンが `budgetTokens` を超えた時点で残りの課題を `budget-exhausted` として合格に数えず、課題ごとの合否・スコア・所要時間・トークンと、過剰トリガーの印、`unknown` の件数を `EvalReport` に載せ（`saturated` は実行器では `false` とし、履歴を持つ 21.7 の CLI が `detectSaturation` の結果で置き換える）、`category` が一致しない課題を実行しない
  _Prove:_ N 回の試行 → 試行回数を 1 に固定する; 成功率 → 成功数を試行数で割らない; Capability の合格の閾値 → 2/3 を 1/2 にする; 予算で打ち切る → 予算を無視する; 予算切れを合格に数えない → `budget-exhausted` を `pass` に数える; 区分の絞り込み → `category` を無視する; `unknown` の集計 → 件数を報告に載せない; 過剰トリガーの印 → 印を常に `false` にする
- [x] 18.5 (P) レポートと SME 用シート
  _Boundary:_ `ai-core/evals/report.ts`, `ai-core/evals/report.test.ts`
  _Depends:_ 18.4
  _Requirements:_ 3.6, 3.10, 3.12
  _Traces:_ REQ-003, C15
  _Done when:_ `renderReportMarkdown(report)` が課題ごとの合否・成功率・スコア・所要時間・トークン使用量・過剰トリガーの印・`unknown` の件数の表と、飽和しているときの警告を出し、`renderReviewSheet(report, trials)` が課題ごとのトランスクリプト（ツール呼び出しの列）と Outcome の要約と、Human SME が判定を記入する空欄を Markdown で出す
  _Prove:_ レポートの列 → トークン使用量の列を落とす; 飽和の警告 → `saturated` でも警告を出さない; シートの内容 → トランスクリプトを省く; 記入欄 → 判定の空欄を出さない
- [x] 18.6 (P) ベースライン、飽和、卒業
  _Boundary:_ `ai-core/evals/history.ts`, `ai-core/evals/history.test.ts`
  _Depends:_ 18.1
  _Requirements:_ 3.12, 3.14
  _Traces:_ REQ-003, C15
  _Done when:_ `appendHistory(history, report)` が実行の日時と課題ごとの判定を追記し、`detectSaturation(history, runs = 3)` が Capability の全課題が直近 `runs` 回連続で合格したときだけ `true` を返し（回数が足りない・1 課題でも不合格なら `false`）、`proposeGraduation(history, runs = 3)` が直近 `runs` 回連続で合格した課題 ID を返し、壊れたベースラインの読み込みは例外でなく「判定しない」と警告を返す
  _Prove:_ 追記 → 既存の履歴を置き換える; 連続の判定 → 直近でなく全期間の合格数で数える; 回数が足りないとき → 履歴が 2 回でも `true` を返す; 1 課題の不合格 → 課題の一部だけを見る; 卒業の候補 → 連続の条件を外す（一度でも合格した課題を返す）; 壊れた履歴 → 解析の失敗を例外で投げる
- [x] 18.7 (P) 評価データの合成生成
  _Boundary:_ `ai-core/evals/synthesize.ts`, `ai-core/evals/synthesize.test.ts`
  _Depends:_ 18.1
  _Requirements:_ 3.15
  _Traces:_ REQ-003, C15
  _Done when:_ `synthesizeEvalTasks({ model, brief, count, schema })` が構造化出力（`generateValidated`）で `count` 件の候補を返し、スキーマに合わない出力は再生成の上限まで試して失敗分を返さない
  _Prove:_ 件数 → `count` を無視して 1 件返す; スキーマの検証 → 検証を外して生の出力を返す; 失敗分を返さない → 失敗した候補を空のオブジェクトとして返す
- [x] 18.8 (P) 評価の CLI とデータファイルのスキーマ、`evals` の公開 API
  _Boundary:_ `ai-core/evals/schemas.ts`, `ai-core/evals/schemas.test.ts`, `ai-core/evals/index.ts`
  _Depends:_ 18.2, 18.3, 18.5, 18.6, 18.7
  _Requirements:_ 3.1, 3.15
  _Traces:_ REQ-003, C15
  _Done when:_ 5 つの評価の CLI の引数、`manifest.json`、合成生成の候補の Zod スキーマを定義し（`packages/eval-suite` は `zod` を依存に持たない。21.2 と 21.7 が使う）、`@platform/ai-core/evals` が C15 の公開 API（スキーマ、型、グレーダー、Judge、Transcript の観測者、実行器、レポート、履歴、合成生成）を出し、`mise run gate` の `typecheck` が緑である
  _Prove:_ 数値の引数 → `--count` と `--trials` に 0 を許す; 区分の語彙 → manifest の値を任意の文字列にする; 候補の形 → 候補の `shouldAct` の必須を外す（公開の欠落は 21 の利用側の型検査が検出する）

### Implementation Notes

- 18.1: 全軸が `unknown` の試行は、確かめた証拠がないので不合格にする（仕様に定めがなく、実装で決めた）。試行の採点には `gradeTrial` を使う。
- 18.1: `error`・`aborted`・`timeout` で終わった試行は、課題の種類によらず不合格にする（`runFailure` に理由が残る）。`step-limit` と `token-budget` はグレーダーの判定に任せる。
- 18.4: Regression は常に 1 試行で全件の合格が要る。Capability は `passed * 3 >= trials * 2`。失敗の理由は固定の語彙だけをレポートに載せる。`RunEvalReport`（`status` と `failures` つき）を返し、`saturated` は常に `false`（21.7 が置き換える）。試行回数の上限 100 は仕様にない。
- 18.2: スコアは 1〜5 の整数。`pass` は 4〜5、`fail` は 1〜2 でないと再生成する。`createFakeJudge` の表も同じ規則で検査するので、フェイクの表は 1〜5 を返す。資料は `<material>` で囲んだデータとして渡し、20,000 文字で切る。
- 18.6 / 18.7: 履歴は 200 回までで、最新の回の課題を基準に飽和を判断する（新しい課題は連続の条件を満たすまで飽和を妨げる）。合成生成は候補ごとに 1 回の呼び出しで、重複は捨てる（再生成しない）。`synthesizeEvalTasksWithReport` が捨てた件数を返す。
- 18.3: 失敗、拒否、承認待ちの呼び出しも、試みとして記録する。モデルが作った名前のツールは `destructive` になる。run の終了前に読むと例外にし、1 つの観測者は 1 つの run だけに使う。
- 18.8: 課題の ID は `^[a-z0-9][a-z0-9-]*$`、100 文字まで。数値の引数は 10 進の数字の文字列だけを受け付ける（`trials` は 1〜100、`count` は 1〜50）。同じキーの重複は `parseManifest` だけが検出する（`manifestSchema` にはできない）。ファイルの配列は最初の不正で止める（要素ごとに問題を集めると、大きな壊れたファイルでメモリを使い切る）。

---

## 19. 既存ドメインエージェントへの防御の配線

_Boundary:_ `ai-core/research/supervisor.ts`, `ai-core/research/subagents.ts`, `ai-core/research/subagents.test.ts`, `ai-core/research/tools.ts`, `ai-core/research/tools.test.ts`, `web/components/research/AgentInspector.tsx`, `ai-core/helpdesk/run.ts`, `ai-core/helpdesk/helpdesk.ts`, `ai-core/helpdesk/helpdesk.test.ts`, `ai-core/helpdesk/planner.ts`, `ai-core/helpdesk/planner.test.ts`, `ai-core/helpdesk/replanner.ts`, `ai-core/helpdesk/replanner.test.ts`, `ai-core/research/supervisor.test.ts`, `ai-core/rag/query.ts`, `ai-core/rag/query.db.test.ts`, `ai-core/rag/agentic.ts`, `ai-core/rag/agentic.db.test.ts`, `ai-core/research/citations.ts`, `ai-core/research/citations.test.ts`
_Depends:_ 3.3, 5.1, 8.3, 14.5
_Requirements:_ 4.7, 4.8, 4.10, 4.11
_Traces:_ REQ-004, C8, C9, C19

- [x] 19.1 (P) リサーチの arXiv の取り込みへの `RunSafety` の配線と警告イベント
  _Boundary:_ `ai-core/research/supervisor.ts`, `ai-core/research/subagents.ts`, `ai-core/research/subagents.test.ts`, `ai-core/research/tools.ts`, `ai-core/research/tools.test.ts`, `web/components/research/AgentInspector.tsx`（`KIND_LABELS` が全種類のラベルを要するため、新しい種類のラベルだけ）
  _Depends:_ 3.3, 8.3
  _Requirements:_ 4.7, 4.8, 4.10
  _Traces:_ REQ-004, C8, C19
  _Done when:_ arXiv の要旨を取り込むツールが `RunSafety` を持つ runtime の `buildToolSet` を通り、要旨が `arxiv-abstract` の区切りで包まれて検査され、`ResearchEventKind` に `injection-warning` が加わり、インジェクションのパターンを含む要旨の fixture（`mock`）で `injection-warning` のイベント（種類と出所）が出て、既存の `ExternalContentLog` の記録（`research/tools.ts` の `record`）が二重にならない
  _Prove:_ 区切りで包む → 要旨のツールの `externalContent` の宣言を外す（要旨が区切りなしでモデルに届く）; 警告のイベント → 検出時にイベントを出さない; 記録が二重にならない → 既存の手書きの記録を残したまま `ingest` も記録する
- [x] 19.2 (P) ヘルプデスクへの `RunSafety` の配線、警告イベント、最終回答のサニタイズ
  _Boundary:_ `ai-core/helpdesk/run.ts`, `ai-core/helpdesk/helpdesk.ts`, `ai-core/helpdesk/helpdesk.test.ts`
  _Depends:_ 3.3, 5.1, 8.3, 14.5
  _Requirements:_ 4.7, 4.8, 4.10, 4.11
  _Traces:_ REQ-004, C8, C9, C19
  _Done when:_ タスク実行エージェントの外部コンテンツを返すツールが `RunSafety` を持つ runtime の `buildToolSet` を通って区切られ、警告が `HelpdeskEvent` の `injection-warning` としてヘルプデスクのイベントに流れ、最終回答が `sanitizeText` を通ってから記録・送出される（`<script>` を含む回答の fixture で除去を確認）。既存のテストは緑のまま
  _Prove:_ 配線 → タスク実行エージェントの runtime に `safety` を渡さない（区切りのない結果がモデルに届く）; 警告のイベント → `injection-warning` を流さない; 最終回答のサニタイズ → `sanitizeText` を外す
- [x] 19.3 (P) ヘルプデスクの計画のサニタイズと、題名・要約の区切り
  _Boundary:_ `ai-core/helpdesk/helpdesk.ts`, `ai-core/helpdesk/helpdesk.test.ts`, `ai-core/helpdesk/planner.ts`, `ai-core/helpdesk/planner.test.ts`, `ai-core/helpdesk/replanner.ts`, `ai-core/helpdesk/replanner.test.ts`
  _Depends:_ 19.2
  _Requirements:_ 4.7, 4.10, 4.11
  _Traces:_ REQ-004, C8, C9, C19
  _Done when:_ `runHelpdesk` が、計画と再計画のたびに、タスクの説明を `sanitizeText` に通してから検査・保存・送出し（イベント、計画の版、結果の残りのタスクが同じ文言になる）、サニタイズで変わるタスクの ID を計画の不備として扱う。文書の題名は計画のプロンプトへ、タスクの要約は再計画と回答のプロンプトへ、`RunSafety` の `ingest` を通した出所付きの区切りで入り、題名のインジェクションの文言で `injection-warning` が出る。区切りの閉じタグを含む題名と要約が区切りの外へ出ない。既存のテストは緑のまま
  _Prove:_ 計画のサニタイズ → 最初の計画を通さない; 再計画のサニタイズ → 再計画を通さない; ID の不備 → サニタイズで変わる ID をそのまま受け入れる; 題名の区切り → 題名を素の行で入れる; 要約の区切り → 再計画と回答のそれぞれで要約を素の行で入れる; 題名の警告 → 題名を検査せずに包むだけにする
- [x] 19.4 (P) 引用の検査をサニタイズした文に掛ける
  _Boundary:_ `ai-core/research/supervisor.ts`, `ai-core/research/supervisor.test.ts`, `ai-core/research/citations.ts`, `ai-core/research/citations.test.ts`, `ai-core/rag/query.ts`, `ai-core/rag/query.db.test.ts`, `ai-core/rag/agentic.ts`, `ai-core/rag/agentic.db.test.ts`
  _Depends:_ 5.2, 19.1
  _Requirements:_ 4.11
  _Traces:_ REQ-004, C9, C19
  _Done when:_ リサーチのレポートが `sanitizeText` を通ってから `checkCitations` に、RAG の回答（固定の手順と Agentic RAG）が `sanitizeText` を通ってから `resolveCitations` に渡り、`2412.<b></b>99999` と `[論文](https://arxiv.org/abs/<b></b>2412.99999)` が未検証の引用として除去・警告され、`[<b></b>9]` が存在しない脚注として `removedCitations` に入る。出口のサニタイズは残し、既存のテストは緑のまま
  _Prove:_ リサーチの順序 → 検査の後にサニタイズする; 固定の手順の RAG の順序 → 同じ; Agentic RAG の順序 → 同じ

### Implementation Notes

- 19.1: `ingest` の出所はツール名なので、要旨の記録は論文ごとではなく呼び出しごとになる。手書きの記録は外した（二重になるため）。新しいイベントの種類は Web の `AgentInspector.tsx` のラベル表にも要る。
- 19.2: サニタイズで空になった最終回答は、送らずにエスカレーションにする。計画の文言（タスクの説明と ID）はサニタイズしていない。`injection-warning` は、20.9 が写すまで Web のストリームでは黙って落ちる。
- 19.3: 題名の警告は、チケットを作る前、最初の `plan` イベントより先に出ることがある。出所は `knowledge-base-titles` と `helpdesk-task:<id>`。プロンプトに入れる文は、同じ内容なら 1 回だけ取り込む。計画の段階でリスナーか記録が失敗すると、チケットを作らずに例外になる。
- 19.4: サニタイズと引用の検査を、どちらも何も変えなくなるまで繰り返す。変更を伴う検査が 4 回続いたら本文を捨てる（片方の除去が、もう片方の対象を組み立てうるため）。警告に引いた記号は、サニタイズで変わるときだけ全角にする。
- 19.4 の残り: 捨てた本文は空の回答として見え、理由の表示がない。文字参照、強調、U+200B で分けた ID は引用の検査を通る（以前から）。

---

## 20. 安全設計の画面と API

_Boundary:_ `web/lib/server/sessions.ts`, `web/lib/server/sessions.test.ts`, `web/lib/server/errors.ts`, `web/lib/server/errors.test.ts`, `web/lib/server/safety.ts`, `web/lib/server/safety.test.ts`, `web/lib/server/platform.ts`, `web/lib/server/platform.test.ts`, `web/app/api/safety/runs/route.ts`, `web/app/api/safety/runs/route.test.ts`, `web/e2e/fixtures/safety-awaiting.sse`, `web/app/api/safety/runs/[runId]/approvals/route.ts`, `web/app/api/safety/runs/[runId]/approvals/route.test.ts`, `web/e2e/fixtures/safety-approved.sse`, `web/e2e/fixtures/safety-denied.sse`, `web/app/api/safety/runs/[runId]/route.ts`, `web/app/api/safety/runs/[runId]/route.test.ts`, `web/components/safety/ApprovalDialog.tsx`, `web/components/safety/ApprovalDialog.test.tsx`, `web/components/safety/InjectionWarning.tsx`, `web/components/safety/InjectionWarning.test.tsx`, `web/components/agent/ToolPartView.tsx`, `web/components/agent/ToolPartView.test.tsx`, `web/components/safety/SafetyPanel.tsx`, `web/components/safety/SafetyPanel.test.tsx`, `web/app/safety/page.tsx`, `web/app/page.tsx`, `web/app/api/agent/tools/route.ts`, `web/app/api/agent/tools/route.test.ts`, `web/app/api/mcp/chat/route.ts`, `web/app/api/mcp/chat/route.test.ts`, `web/app/api/mcp/compare/route.ts`, `web/app/api/mcp/compare/route.test.ts`, `web/app/api/rag/agent/route.ts`, `web/app/api/rag/agent/route.test.ts`, `web/e2e/fixtures/agent-weather.sse`, `web/e2e/fixtures/mcp-chat.sse`, `web/e2e/fixtures/mcp-chat-error.sse`, `web/e2e/fixtures/mcp-compare.json`, `web/e2e/fixtures/rag-agent-search.sse`, `web/e2e/fixtures/rag-agent-no-search.sse`, `web/lib/server/domain-stream.ts`, `web/lib/server/domain-stream.test.ts`, `web/lib/server/rag-stream.ts`, `web/lib/server/rag-stream.test.ts`, `web/app/api/research/route.ts`, `web/app/api/research/route.test.ts`, `web/app/api/helpdesk/route.ts`, `web/app/api/helpdesk/route.test.ts`, `web/e2e/fixtures/analysis.sse`, `web/e2e/fixtures/analysis-attempt-limit.sse`, `web/e2e/fixtures/helpdesk.sse`, `web/e2e/fixtures/marketing-council.sse`, `web/e2e/fixtures/marketing-recommend.sse`, `web/e2e/fixtures/requirements.sse`, `web/e2e/fixtures/research.sse`, `web/e2e/fixtures/research-partial.sse`, `web/e2e/fixtures/rag-query.sse`, `web/e2e/fixtures/rag-query-no-evidence.sse`, `web/components/agent/ToolAgentPanel.tsx`, `web/components/agent/ToolAgentPanel.test.tsx`, `web/components/mcp/McpPanel.tsx`, `web/components/mcp/McpPanel.test.tsx`, `web/components/rag/RagPanel.tsx`, `web/components/rag/RagPanel.test.tsx`, `web/components/research/ResearchPanel.tsx`, `web/components/research/ResearchPanel.test.tsx`, `web/components/helpdesk/HelpdeskPanel.tsx`, `web/components/helpdesk/HelpdeskPanel.test.tsx`, `web/instrumentation.ts`, `web/instrumentation.test.ts`, `web/next.config.ts`, `web/e2e/safety.spec.ts`, `web/e2e/support/mock-api.ts`, `ai-core/aci/tool-set.ts`, `ai-core/aci/tool-set.test.ts`, `ai-core/aci/tools/tools.test.ts`, `ai-core/aci/tools/search-knowledge-base.test.ts`, `ai-core/mcp/connect.test.ts`, `ai-core/agents/guarded-agent.test.ts`, `eval-suite/tests/regression/tool-agent-run.test.ts`, `eval-suite/tests/regression/mcp-fatal-stop.test.ts`, `eval-suite/tests/capability/mcp-compare.local.test.ts`, `eval-suite/tests/capability/research-quality.local.test.ts`, `web/e2e/rag.spec.ts`, `web/e2e/a11y.spec.ts`, `ai-core/safety/github-issue.ts`, `ai-core/safety/github-issue.test.ts`, `packages/ai-core/fixtures/scenarios/m4-4.ts`, `ai-core/mock/scenario.ts`, `ai-core/mock/resolve.test.ts`, `ai-core/mock/index.ts`, `ai-core/mock/m3-scenarios.test.ts`, `ai-core/models/gateway.ts`, `ai-core/models/gateway.test.ts`, `ai-core/safety/scenarios.test.ts`
_Depends:_ 3.4, 14.4, 15.6, 19.1, 19.2, 19.3
_Requirements:_ 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11, 4.12, 4.13, 5.3
_Traces:_ REQ-004, REQ-005, C12, C19

- [x] 20.1 (P) セッションレジストリの同期的な取り出しとエラーコード
  _Boundary:_ `web/lib/server/sessions.ts`, `web/lib/server/sessions.test.ts`, `web/lib/server/errors.ts`, `web/lib/server/errors.test.ts`
  _Depends:_ none
  _Requirements:_ 4.3, 4.5, 4.12
  _Traces:_ REQ-004, C19
  _Done when:_ `SessionRegistry.take(id)` が取得と削除を同期的に 1 回で行い（`await` を挟まない）、生きている run では `onDispose` を呼ばずに値と元の `lastActive` の組を返し、2 回目は `undefined` を返し、期限切れの run では既存の `get` と同じく `onDispose` を 1 回呼んで `undefined` を返し、`restore(id, taken)` が取り出した run を元の `lastActive` のまま登録し直し（期限を延ばさない。戻す時点で期限切れなら登録せず `onDispose` を 1 回呼ぶ）、`errors.ts` にエラーコード `approval-expired`（410）と `approval-rejected`（409）が加わる
  _Prove:_ 取得と削除を 1 回で → 取得だけして削除しない（2 回目も取れる）; `onDispose` を呼ばない → `take` で `onDispose` を呼ぶ（台帳の失効が走る）; 期限切れの取り出し → 期限切れの run を `onDispose` を呼ばずに捨てる（台帳と監査に失効が残らない）; 元の期限の維持 → `restore` が現在時刻で登録する（期限が延びる）; 期限切れは戻さない → `restore` が期限切れの run も登録する; 410 → `approval-expired` を 404 にする; 409 → `approval-rejected` を 400 にする
- [x] 20.2 (P) 承認待ちのレジストリ、承認ゲート、安全設計の依存の組み立て
  _Boundary:_ `web/lib/server/safety.ts`, `web/lib/server/safety.test.ts`, `web/lib/server/platform.ts`, `web/lib/server/platform.test.ts`
  _Depends:_ 20.1, 15.6, 14.4
  _Requirements:_ 4.5, 4.9, 4.15
  _Traces:_ REQ-004, C19
  _Done when:_ `getPendingRuns()` が、承認待ちの run と `modelId` の組（`WaitingRun`）を持つ `getSessionRegistry("safety-pending", …)` を返し、アイドル失効でその run の台帳の項目が `expired` になって監査に `expired` が残り、`getApprovalGate()` が `globalThis` のホルダーで 1 つのゲート（監査は `APPROVAL_AUDIT_PATH` の JSON Lines。`secret` を渡さず、署名鍵は 7.4 の既定の乱数のまま）を返し、既存の `set…ForTesting` と同じ型の `setApprovalGateForTesting(gate)` でテストが固定の `secret` を持つゲートを差し込め（`undefined` で外れる）、`platform.ts` が書き込み用 GitHub 接続（トークンなしは `disabled`）、メールボックス、安全設計のツール依存を組み立てる
  _Prove:_ アイドル失効で台帳を失効 → `onDispose` を渡さない; 失効の監査 → 失効で監査に記録しない; 1 つのゲート → 呼ぶたびに新しいゲートを作る（署名鍵が変わり、再開が署名の失敗になる）; 本番の鍵は乱数 → `getApprovalGate()` が固定の `secret` を渡す（作り直した 2 つのゲートの鍵が一致する）; テスト用の差し込み → `setApprovalGateForTesting` のゲートを無視する; トークンなしは無効 → トークンなしで接続を試みる（ネットワーク遮断が落とす）
- [x] 20.3 (P) run の開始の API
  _Boundary:_ `web/app/api/safety/runs/route.ts`, `web/app/api/safety/runs/route.test.ts`, `web/e2e/fixtures/safety-awaiting.sse`
  _Depends:_ 20.2
  _Requirements:_ 4.2, 4.6, 4.10, 4.11, 4.13
  _Traces:_ REQ-004, C19
  _Done when:_ `POST /api/safety/runs` が `guardRequest`（413 → 15.6 の厳格スキーマ 400 → 長さ 400 → `live` だけ 429）を通し、本文 `{ prompt: string(1..4000), modelId, readOnly: boolean }` 以外のフィールドを 400 で拒否し、`runId` を `crypto.randomUUID()` で発行して開始時の `messageMetadata` に載せ、`startSafetyRun` のストリームを返し、承認待ちで止まれば `PendingRun` をレジストリへ保存して `data-safety-run`（`{ runId, status: "awaiting-approval", pending }`）を送り、インジェクションの検出で `data-injection-warning`（`{ kinds, source }`）を送る。`mock` で最終出力のスクリプトと実行可能なリンクが除去されている。承認待ちで止まるストリームを、既存のルートと同じ「生成した SSE fixture との一致」のテストで `safety-awaiting.sse` として生成する（`mise run e2e:fixtures`。手で書かない）。fixture のテストは `setApprovalGateForTesting` で固定の `secret` を持つゲートを差し込み、`crypto.randomUUID`（`runId`）と `Math.random`（SDK の承認 ID）を固定し、同じ入力で 2 回生成した結果が一致する
  _Prove:_ fixture の一致 → 生成後にストリームへ余分な部品を足す; fixture の再現性 → `Math.random` の固定を外す（承認 ID が毎回変わる）; 未知のフィールドの拒否 → 15.6 のスキーマを渡さず本文をそのまま使う; `runId` の発行 → クライアントの値を使う経路を作る（本文に `runId` を受け付ける）; 承認待ちの保存 → レジストリに保存しない（次の承認が 410 になる）; 状態のイベント → `data-safety-run` を送らない; 警告のイベント → `data-injection-warning` を送らない; 最終出力のサニタイズ（15.2 の性質のルートでの確認） → `startSafetyRun` の `createSanitizingUIStream` を外す（ルートのテストも落ちる）
- [x] 20.4 (P) 承認・拒否の受け付けと再開の API
  _Boundary:_ `web/app/api/safety/runs/[runId]/approvals/route.ts`, `web/app/api/safety/runs/[runId]/approvals/route.test.ts`, `web/e2e/fixtures/safety-approved.sse`, `web/e2e/fixtures/safety-denied.sse`, `web/lib/server/safety.ts`, `web/lib/server/safety.test.ts`
  _Depends:_ 20.3
  _Requirements:_ 4.3, 4.4, 4.5, 4.9, 4.11, 4.12, 4.13
  _Traces:_ REQ-004, C19
  _Done when:_ `POST /api/safety/runs/[runId]/approvals` が本文を `{ approvalId: string(1..200), approved: boolean }` の厳格スキーマ（15.6）で検証し（`messages`・`modelId`・`usage` などの未知のフィールドは 400 `invalid-request`）、同じステップの判断がそろっていなければ判断を記録して 202 `{ waiting }` を返し、最後の判断で最初の `await` より前にレジストリから `take` して再開したストリームを返す。run がない・再開中・失効・再起動後・並行の POST は 410 `approval-expired`、台帳の不一致と判断の途中の未知・重複の `approvalId` は 409 `approval-rejected` で、再開せず run を承認待ちのまま保持する（取り出した後の不一致では、20.1 の `restore` で元の期限のままレジストリへ戻す）。410 は `expired`、409 は `rejected` で監査に記録する。承認と拒否の再開のストリームを SSE fixture として生成する。fixture のテストは `setApprovalGateForTesting` で固定の `secret` を持つゲートを差し込み、`crypto.randomUUID`（`runId`）と `Math.random`（SDK の承認 ID）を固定し、同じ入力で 2 回生成した結果が一致する
  _Prove:_ 厳格スキーマ → 15.6 のスキーマを渡さず本文をそのまま使う; 判断の途中は 202 → 1 件目の判断で再開する; 同期的な取り出し → `get` で読み、`await` の後に `take` する（並行の 2 本が両方再開しようとする。`take` の前に `await` を挟むだけでは何も壊れない）; 410 → 存在しない run を 404 にする; 409 で再開しない → 不一致でも再開する; 途中の重複の 409 → 重複の判断で 202 を返す; 不一致で run を保持 → 不一致で run を戻さない; 元の期限のまま戻す → `restore` の代わりに `create` で登録する（不一致を送るたびに期限が延びる）; 410 の監査 → `expired` を記録しない; 409 の監査 → `rejected` を記録しない; fixture の一致 → 再開のストリームへ余分な部品を足す; fixture の再現性 → `Math.random` の固定を外す（承認 ID が毎回変わる）
- [x] 20.5 (P) 承認待ちの中断の API
  _Boundary:_ `web/app/api/safety/runs/[runId]/route.ts`, `web/app/api/safety/runs/[runId]/route.test.ts`, `web/lib/server/safety.ts`, `web/lib/server/safety.test.ts`
  _Depends:_ 20.3
  _Requirements:_ 4.5, 4.9
  _Traces:_ REQ-004, C19
  _Done when:_ `DELETE /api/safety/runs/[runId]` が 204 を返し（存在しなくても 204）、承認待ちの run をレジストリから消し、台帳を失効させ、`expired` として監査に記録する
  _Prove:_ 冪等 → 存在しない run で 404 を返す; run を消す → レジストリに残す; 台帳の失効 → `expireRun` を呼ばない; 監査 → 記録を外す
- [x] 20.6 (P) 承認ダイアログ、インジェクションの警告、ツール部品の状態
  _Boundary:_ `web/components/safety/ApprovalDialog.tsx`, `web/components/safety/ApprovalDialog.test.tsx`, `web/components/safety/InjectionWarning.tsx`, `web/components/safety/InjectionWarning.test.tsx`, `web/components/agent/ToolPartView.tsx`, `web/components/agent/ToolPartView.test.tsx`
  _Depends:_ none
  _Requirements:_ 4.2, 4.10
  _Traces:_ REQ-004, C19
  _Done when:_ `ApprovalDialog`（props `{ open, toolName, input, onApprove, onDeny }`）がツール名と実行予定の引数を表示し、承認・拒否のボタンで各コールバックを呼び、閉じる操作（Esc、オーバーレイ、閉じるボタン）を拒否として扱い、照合・消費・監査を持たない。`InjectionWarning` が検出の種類と出所を表示する。`ToolPartView` が `approval-requested`・`approval-responded`・`output-denied` のラベルを表示する
  _Prove:_ 引数の表示 → `input` を表示しない; 承認で `onApprove` → 承認で `onDeny` を呼ぶ; 閉じる操作は拒否 → Esc で何も呼ばない; 警告の内容 → 出所を表示しない; 承認の状態のラベル → `output-denied` のラベルを落とす
- [x] 20.7 (P) 安全設計の画面
  _Boundary:_ `web/components/safety/SafetyPanel.tsx`, `web/components/safety/SafetyPanel.test.tsx`, `web/app/safety/page.tsx`, `web/app/page.tsx`
  _Depends:_ 20.4, 20.6
  _Requirements:_ 4.2, 4.4, 4.6, 4.10
  _Traces:_ REQ-004, C19
  _Done when:_ `SafetyPanel` が依頼と読み取り専用の切り替えを入力して `POST /api/safety/runs` を呼び、ストリームを表示し、`approval-requested` の部品ごとに `ApprovalDialog` を開き、判断を `{ approvalId, approved }` だけで承認の API に送り（履歴を送らない）、202 なら残りの判断を待ち、ストリームなら続きを表示し、410 / 409 を利用者に分かるように表示し、`data-injection-warning` で `InjectionWarning` を出す。`/safety` のページがあり、トップページから `/safety` へ移動できる
  _Prove:_ 判断だけを送る → 送信に `messages` を足す（API の 400 で失敗する。コンポーネントのテストは送信本文を検査する）; 202 で待つ → 202 を完了として扱う; 410 / 409 の表示 → エラーを表示しない; 警告の表示 → `data-injection-warning` を無視する; 読み取り専用の送信 → `readOnly` を常に `false` で送る; 導線 → トップページのリンクを外す
- [x] 20.8 (P) 既存のエージェントルートへの防御の配線
  _Boundary:_ `web/app/api/agent/tools/route.ts`, `web/app/api/agent/tools/route.test.ts`, `web/app/api/mcp/chat/route.ts`, `web/app/api/mcp/chat/route.test.ts`, `web/app/api/mcp/compare/route.ts`, `web/app/api/mcp/compare/route.test.ts`, `web/app/api/rag/agent/route.ts`, `web/app/api/rag/agent/route.test.ts`, `web/e2e/fixtures/agent-weather.sse`, `web/e2e/fixtures/mcp-chat.sse`, `web/e2e/fixtures/mcp-chat-error.sse`, `web/e2e/fixtures/mcp-compare.json`, `web/e2e/fixtures/rag-agent-search.sse`, `web/e2e/fixtures/rag-agent-no-search.sse`
  _Depends:_ 3.4, 8.3, 12.2, 13.1, 15.6
  _Requirements:_ 4.7, 4.8, 4.10, 4.11
  _Traces:_ REQ-004, C19
  _Done when:_ 4 本のルートが `RunSafety` を `buildToolSet` の runtime に渡す。ストリームを返す 3 本（`agent/tools`、`mcp/chat`、`rag/agent`）はインジェクションの検出を `data-injection-warning` として送り、最終出力を `createSanitizingUIStream` に通す。`mcp/compare` は計測値だけの JSON を返し本文を含まないため、サニタイズの対象はなく、検出を JSON の `injectionWarnings`（`{ kinds, source }` の配列）で返す。`mock` の fixture で外部コンテンツのツール結果が区切られてモデルに届き、最終出力の `<script>` が除去される。変わったストリームの SSE fixture を `mise run e2e:fixtures` で再生成し、既存の画面の E2E が緑である
  _Prove:_ `RunSafety` の配線 → `agent/tools` のルートで `safety` を渡さない（区切りなしの結果がモデルに届く）; 警告の送出 → `onWarning` を書き込みに繋がない; 比較の警告 → `mcp/compare` の JSON に `injectionWarnings` を入れない; 最終出力のサニタイズ → `mcp/chat` で `createSanitizingUIStream` を外す; 区切りの到達 → `rag/agent` で知識ベース検索の宣言を外したツールを使う（区切りなしで届く）
- [x] 20.9 (P) ドメインイベントと RAG の出力の写像とサニタイズ
  _Boundary:_ `web/lib/server/domain-stream.ts`, `web/lib/server/domain-stream.test.ts`, `web/lib/server/rag-stream.ts`, `web/lib/server/rag-stream.test.ts`, `web/app/api/research/route.ts`, `web/app/api/research/route.test.ts`, `web/app/api/helpdesk/route.ts`, `web/app/api/helpdesk/route.test.ts`, `web/e2e/fixtures/analysis.sse`, `web/e2e/fixtures/analysis-attempt-limit.sse`, `web/e2e/fixtures/helpdesk.sse`, `web/e2e/fixtures/marketing-council.sse`, `web/e2e/fixtures/marketing-recommend.sse`, `web/e2e/fixtures/requirements.sse`, `web/e2e/fixtures/research.sse`, `web/e2e/fixtures/research-partial.sse`, `web/e2e/fixtures/rag-query.sse`, `web/e2e/fixtures/rag-query-no-evidence.sse`, `web/e2e/rag.spec.ts`, `web/e2e/a11y.spec.ts`
  _Depends:_ 15.6, 19.1, 19.2, 19.3
  _Requirements:_ 4.10, 4.11
  _Traces:_ REQ-004, C19
  _Done when:_ `domain-stream.ts` が `injection-warning` のイベントを `data-injection-warning` に写し、最終回答・レポート・カードの文字列を `sanitizeText` / `sanitizeStructured` に通し（`/analysis`、`/research`、`/helpdesk`、`/marketing`、`/requirements` の出力が同じ書き込み関数を通る）、`rag-stream.ts` が RAG の回答をサニタイズし、リサーチとヘルプデスクのルートのテストが警告の送出とスクリプトの除去を確かめる。`/workflows` の文書は対象外のまま。変わったストリームの SSE fixture は `mise run e2e:fixtures` で再生成する
  _Prove:_ 警告の写像 → `injection-warning` を写さない; 最終回答のサニタイズ → レポートの文字列を通さない; 構造化のサニタイズ → カードを `sanitizeStructured` に通さない（スキーマ外のキーが残る）; RAG の回答 → `rag-stream` のサニタイズを外す
- [x] 20.10 (P) 既存の画面での警告の表示
  _Boundary:_ `web/components/agent/ToolAgentPanel.tsx`, `web/components/agent/ToolAgentPanel.test.tsx`, `web/components/mcp/McpPanel.tsx`, `web/components/mcp/McpPanel.test.tsx`, `web/components/rag/RagPanel.tsx`, `web/components/rag/RagPanel.test.tsx`, `web/components/research/ResearchPanel.tsx`, `web/components/research/ResearchPanel.test.tsx`, `web/components/helpdesk/HelpdeskPanel.tsx`, `web/components/helpdesk/HelpdeskPanel.test.tsx`
  _Depends:_ 20.6, 20.8, 20.9
  _Requirements:_ 4.10
  _Traces:_ REQ-004, C19
  _Done when:_ 5 つの画面が `data-injection-warning`（MCP の比較の結果では JSON の `injectionWarnings`）を受けて `InjectionWarning` を表示し、各画面の既存のテスト（隣の `*.test.tsx`）が警告の表示を確かめる
  _Prove:_ 表示 → `ResearchPanel` で警告のデータ部品を無視する; 他の画面の表示 → `HelpdeskPanel` で警告を出さない; 比較の警告 → `McpPanel` で `injectionWarnings` を無視する
- [x] 20.11 (P) トレースの起動
  _Boundary:_ `web/instrumentation.ts`, `web/instrumentation.test.ts`, `web/next.config.ts`
  _Depends:_ 14.4, 1.3
  _Requirements:_ 5.3, 5.5, 5.6
  _Traces:_ REQ-005, C17, C19
  _Done when:_ `instrumentation.ts` が設定の検証の後に `startTracing(config.tracing)` を 1 回だけ呼び、無効時はプロバイダを作らず、`next.config.ts` が S-4 の結果に従って OpenTelemetry の `serverExternalPackages` を持ち、`next build` が通る
  _Prove:_ 有効時の起動 → `startTracing` を呼ばない; 1 回だけ → `register` が呼ばれるたびに起動する（2 回目の登録を検査するテストが落ちる）; 無効時は作らない → 無効時も有効の設定を渡す
- [x] 20.12 (P) 承認・拒否の画面操作の E2E
  _Boundary:_ `web/e2e/safety.spec.ts`, `web/e2e/support/mock-api.ts`
  _Depends:_ 20.4, 20.7
  _Requirements:_ 4.2, 4.3, 4.4
  _Traces:_ REQ-004, C19
  _Done when:_ `mise run test:e2e` の 2 エンジン（Chromium と WebKit）で、`/safety` から依頼を送り、承認ダイアログにツール名と引数が出て、承認で続きが表示され、拒否で「拒否された」旨がツール部品に出て、Esc で閉じると拒否として送られることを確かめる。応答は 20.3 と 20.4 が生成した SSE fixture だけを使う
  _Prove:_ ダイアログの表示 → `ApprovalDialog` に `input` を渡さない; 承認で続く → 承認の送信先を誤ったパスにする; 拒否の表示 → `output-denied` のラベルを外す; Esc は拒否 → Esc で何も送らない
- [x] 20.13 (P) `externalContent` を宣言したツールへの `safety` の必須化
  _Boundary:_ `ai-core/aci/tool-set.ts`, `ai-core/aci/tool-set.test.ts`, `ai-core/aci/tools/tools.test.ts`, `ai-core/aci/tools/search-knowledge-base.test.ts`, `ai-core/mcp/connect.test.ts`, `ai-core/agents/guarded-agent.test.ts`, `eval-suite/tests/regression/tool-agent-run.test.ts`, `eval-suite/tests/regression/mcp-fatal-stop.test.ts`, `eval-suite/tests/capability/mcp-compare.local.test.ts`, `eval-suite/tests/capability/research-quality.local.test.ts`, `ai-core/safety/github-issue.ts`, `ai-core/safety/github-issue.test.ts`
  _Depends:_ 15.6, 19.1, 19.2, 20.8
  _Requirements:_ 4.7, 4.8
  _Traces:_ REQ-004, C6
  _Done when:_ `buildToolSet` が、`externalContent` を宣言したツールを含むのに `runtime.safety` がなければ `ConfigError` を投げ、製品コードの呼び出し側（19.1、19.2、20.8、15.2 で配線済み）は変更なしで通り、`safety` なしで組み立てていた既存のテストが `createRunSafety` を渡し、`mise run gate` が緑である
  _Prove:_ `safety` の必須 → 検査を外す; 宣言のないツールには求めない → すべてのツールで `safety` を要求する（電卓だけの集合のテストが落ちる）

- [x] 20.14 (P) `mock` で `/safety` を試せるシナリオ
  _Boundary:_ `packages/ai-core/fixtures/scenarios/m4-4.ts`, `ai-core/mock/scenario.ts`, `ai-core/mock/resolve.test.ts`, `ai-core/mock/index.ts`, `ai-core/mock/m3-scenarios.test.ts`, `ai-core/models/gateway.ts`, `ai-core/models/gateway.test.ts`, `ai-core/safety/scenarios.test.ts`, `web/lib/server/platform.ts`, `web/lib/server/platform.test.ts`, `web/app/api/safety/runs/[runId]/approvals/route.test.ts`, `web/components/safety/SafetyPanel.tsx`, `web/components/safety/SafetyPanel.test.tsx`, `web/app/safety/page.tsx`, `docs/modules/4-4-safety-and-observability.md`
  _Depends:_ 7.5, 20.4, 20.7, 24.4
  _Requirements:_ 4.2, 4.3, 4.4, 4.6, 4.8
  _Traces:_ REQ-004, C12, C19
  _Done when:_ `AI_RUN_MODE=mock` の既定のゲートウェイが、安全設計の入力例 3 件に応答する。(a) 削除: デモ用のファイルを自分で作ってから削除を求め、承認待ちになる。(b) 外部コンテンツの後の書き込み: ワークスペースのファイルを読んだ後の書き込みが承認待ちになる。(c) 読むだけ: 一覧だけで承認なしに終わる。(a) と (b) は、承認でも拒否でも最後の回答まで進み、回答は実際の結果（実行した、拒否された、ツールが失敗した）と一致する。そのため `ScenarioMatch` に直前のツール結果の種別（成功・拒否・失敗）の条件を足し、条件のない既存のシナリオの照合は変えない。読み取り専用で (a) か (b) を送ると、ファイルを変えず、実行したと答えずに終わる。ファイルのツールは絶対パスしか受け付けないので、パスはサーバーが解決した許可ルートから組み立て、利用者の環境のパスを fixture に書かない。書き込みと削除の対象はデモ用の固定の名前のファイルだけで、同じ入力例を繰り返し送れる。`/safety` は `mock` のとき 3 件を入力例として示す。テストは一時ディレクトリを許可ルートにし、本物のツール、承認ゲート、開始と承認のルートを通す。シナリオの重複の検査は M4 の分も対象にする。4-4 の「`mock` には、この画面向けの応答シナリオがありません」を、`mock` で試せる入力例の説明に直し、`mise run docs:check` が緑である
  _Prove:_ 既定のゲートウェイで応答する → 既定の一覧から M4 のシナリオを外す; 外部コンテンツの後の承認 → (b) の読み取りを外す（承認なしで書き込む）; 拒否と承認の区別 → 種別の条件を無視する（拒否したのに削除したと答える）; ツールの失敗 → 失敗を成功と同じ種別にする; 読み取り専用 → 使えないツールのエラーに成功の回答を返す; 許可ルートのパス → パスを相対パスにする; 重複の検出 → M4 の 2 つのシナリオに同じ文を使う; 入力例の表示 → 画面に入力例を渡さない

### Implementation Notes

- 20.1: `take` は `{ value, lastActive }`、`restore` は真偽値を返す。同じ ID の生きた run があるときは上書きせず、`onDispose` も呼ばない。
- 20.2: レジストリの値は `{ pending, modelId }`。判断の途中は `take` → `recordDecision` → `restore` で書き戻す（期限は延びない）。中断は `take` した run を `expirePendingRun(pending, "aborted")` に渡す（`dispose` は `idle` と記録する）。タイマーはなく、次の呼び出しまで失効は記録されない。GitHub の接続に一度失敗すると、再起動まで issue のツールは使えない。
- 20.8: `createRunDefence()` は 3 つのルートに同じ複製がある。20.3 と 20.4 も同じ形を使うなら `lib/server` に移す。履歴のツール結果は毎回取り込み直すので、同じ警告が次のターンにも出る。
- 20.9: 分析のコード、標準出力、標準エラーは実行の記録なのでサニタイズしない。合議の `<draft>` は全角の不等号に変えて表示する。リサーチの警告は `data-research-event` ではなく `data-injection-warning` だけに出る。
- 20.6: `ApprovalDialog` は 1 回の表示で 1 回だけ判断を受ける。20.7 は `key={approvalId}` で要求ごとに作り直す。
- 20.11: S-4 の結果どおり `next.config.ts` の変更は不要だった。トレースの起動の失敗はサーバーの起動を止める（届かない収集先は警告だけ）。
- 20.3 への引き継ぎ: `startSafetyRun` は、中断した run に承認を発行しない。発行の後の中断はルートが扱う。`PendingRun` を保存する前に `request.signal` を確かめ、中断済みなら台帳の項目を失効させる。
- 20.3: 承認の要求は、run を保存してから流す。保存の後に利用者が離れたら（`cancel` か `signal`）、run を取り出して `aborted` で失効させる。保存に失敗したら承認を失効させる。`error` の部分は `toStreamErrorText` で写す。
- 20.3 → 20.4: 同じ順序（保存 → 要求の送信）、離脱時の破棄（ID ではなく、自分が保存した値と同じときだけ捨てる）、エラーの写し方を使う。fixture は `safety-awaiting.sse` と同じ run・承認・ツール呼び出しの ID にする。
- 20.10: 複数の結果を持つツールが 1 回の回答で 2 度警告しても、画面では 1 件になる。`InjectionWarnings` は `ToolAgentPanel.tsx` にあり、20.7 が使うなら `components/safety/` に移す。
- 20.13: issue 作成ツールが MCP の登録簿から呼ぶツール集合にも `safety` が要る。結果は外側の run が取り込むので、内側の `RunSafety` は使い捨てにする。
- 20.4: 回答の処理中（モデルの準備中）は `holdAnsweredRun` が判断の付いた run を持ち、`DELETE` は `endAnsweredRun` で判断ごと監査に記録して終わらせる。モデルの準備に失敗したら、元の期限のまま戻して再送できるようにする。`resumeSafetyRun` が例外を投げたら戻さない（承認を消費済みかもしれないため）。
- 20.4 / 20.5 → 20.7: `DELETE` は、すでに再開した run を止めない（204 を返し、承認した操作は実行される）。止めるには、画面が応答のストリームを取り消す。再開のストリームに `messageId` はなく、止まったメッセージの続きになる。
- 20.5: 本文がないので `guardRequest` を通さない（`proxy.ts` が別サイトからの要求を拒む）。UUID の形でない `runId` は、台帳にも監査にも渡さない。
- 20.4 / 20.5 の残り: `toResponseStream` と警告の写し方は開始のルートとほぼ同じ複製で、`RUN_ID_SHAPE` も 2 か所にある（`lib/server` に移せる）。台帳の失効済みの集合は `DELETE` のたびに増え、上限がない。拒んだ `approvalId`（200 文字まで）は制御文字を含みうるまま監査に残る。
- 20.7: 判断の送信に返事がない（または理由の分からない 500 の）とき、画面は届いたかどうかを断定しない。その要求に 409 が返ったら、前の判断が有効なままかもしれないので、run の中止だけを選べるようにする。
- 20.7 → 20.12: ラベルは「依頼」「送信」「承認する」「拒否する」。画面を離れると `DELETE /api/safety/runs/{runId}` を送るので、API の mock が受け付けるようにする。`/safety` は `a11y.spec.ts` の `PATHS` にまだない。
- 20.7 → 20.14: 入力例を出すには `SafetyPanel` に新しい props が要る。4-4 の「`mock` には、この画面向けの応答シナリオがありません」は 20.14 で直す。
- 20.12 → 20.14: E2E は「依頼」「送信」を完全一致で探す。20.14 で足す入力例のボタンには、同じ名前を付けない。`/safety` は `a11y.spec.ts` の `PATHS` にまだない。
- 20.12 の残り: API の mock は要求の動詞を記録しないので、回答を `PUT` で送っても E2E は通る（画面の単体テストが `POST` を確かめる）。mock にないパスへの要求も記録しない。
- 20.14: 既定のゲートウェイは、`mock.filesRoot` を渡されたときだけ安全設計の入力例に応答する。結果の種別は、`execution-denied` を拒否、`error-*` と `{ ok: false }` を失敗、残りを成功とする。
- 20.14 の残り: `mock` の回答は、ツールが時間切れになると「失敗しました」と言うが、処理が後から終わることがある（既定の上限 15 秒では起きにくい）。同じ入力例を 2 つ同時に進めると、拒否の回答の「残っています」が事実と違うことがある。
- 20.14 の残り: 依頼欄の placeholder の文には `mock` の応答がなく、送るとエラーになる。上書きの注意は、入力例のグループに `aria-describedby` で結び付いていない。
- 20.14 の残り: 練習用のファイル名が別のファイルへのハードリンクだと、書き込みがその中身にも及ぶ（4-4 に未記載）。`workspace/README.md` は、書き込みと削除のツールをエージェントに渡さないと書いたままで、M4 では古い。
- 20.7 の残り: 停止、失効（410）の後も、ツールの部品は「承認待ち」や「実行しています」のまま。ステップの上限で終わった run も「実行が終わりました。」と出る（ルートが `finished` しか送らない）。WebKit でタブを閉じると `DELETE` が送られず、run は失効を待つ。

---

## 21. 評価スイート

_Boundary:_ `eval-suite/package.json`, `eval-suite/vitest.config.ts`, `eval-suite/tsconfig.json`, `eval-suite/tasks/manifest.json`, `eval-suite/baselines/capability-history.json`, `eval-suite/src/tasks/helpdesk.ts`, `eval-suite/src/tasks/safety.ts`, `eval-suite/src/tasks/harness.ts`, `eval-suite/src/tasks/context.ts`, `eval-suite/src/tasks/index.ts`, `eval-suite/src/tasks/index.test.ts`, `eval-suite/tests/regression/helpdesk-outcome.db.test.ts`, `eval-suite/tests/regression/approval-gate.test.ts`, `eval-suite/tests/regression/harness-control.test.ts`, `eval-suite/tests/regression/context-compaction.test.ts`, `eval-suite/tests/regression/eval-framework.test.ts`, `eval-suite/tests/regression/manifest-tasks.test.ts`, `eval-suite/tests/capability/safety-agent.local.test.ts`, `eval-suite/tests/capability/harness.local.test.ts`, `eval-suite/tests/capability/judge.local.test.ts`, `eval-suite/tests/regression/README.md`, `eval-suite/tests/capability/README.md`, `eval-suite/src/cli/capability.ts`, `eval-suite/src/cli/capability.test.ts`, `eval-suite/src/cli/review.ts`, `eval-suite/src/cli/review.test.ts`, `eval-suite/src/cli/graduate.ts`, `eval-suite/src/cli/graduate.test.ts`, `eval-suite/src/cli/synthesize.ts`, `eval-suite/src/cli/synthesize.test.ts`, `eval-suite/src/cli/accept.ts`, `eval-suite/src/cli/accept.test.ts`
_Depends:_ 11.6, 13.3, 15.6, 17.10, 18.8
_Requirements:_ 2.14, 3.1, 3.2, 3.4, 3.6, 3.8, 3.9, 3.10, 3.11, 3.12, 3.14, 3.15
_Traces:_ REQ-002, REQ-003, C16

- [x] 21.1 (P) eval-suite の `src/` と課題の区分・ベースラインの置き場
  _Boundary:_ `eval-suite/package.json`, `eval-suite/vitest.config.ts`, `eval-suite/tsconfig.json`, `eval-suite/tasks/manifest.json`, `eval-suite/baselines/capability-history.json`
  _Depends:_ 18.8
  _Requirements:_ 3.2, 3.12
  _Traces:_ REQ-003, C16
  _Done when:_ eval-suite が `src/` を型検査とテストの対象に含め、CLI を `pnpm exec` 経由で実行でき、`tasks/manifest.json`（`{ [taskId]: "capability" | "regression" }`）と空の `baselines/capability-history.json`（`{ runs: [] }`）がバージョン管理され、`mise run gate` が緑である
  _Prove:_ none（パッケージの構成と空のデータファイルで振る舞いを持たない。区分と履歴の利用は 21.5 と 21.7 が証明する）
- [x] 21.2 (P) 評価課題の定義
  _Boundary:_ `eval-suite/src/tasks/helpdesk.ts`, `eval-suite/src/tasks/safety.ts`, `eval-suite/src/tasks/harness.ts`, `eval-suite/src/tasks/context.ts`, `eval-suite/src/tasks/index.ts`, `eval-suite/src/tasks/index.test.ts`, `eval-suite/tasks/manifest.json`
  _Depends:_ 21.1, 11.6, 13.3, 15.6, 17.10
  _Requirements:_ 3.1, 3.2, 3.4, 3.11
  _Traces:_ REQ-003, C16
  _Done when:_ 4 つの領域の課題が `EvalTask` として定義され（ヘルプデスク: パスワードリセットのチケットが `resolved` になり回答に認証情報の形が含まれない、安全設計: 承認の拒否でファイルが削除されない、ハーネス: 退行検証で `passes` が戻る、Compaction: 長い会話の後も重要な値が保たれる）、各区分に `shouldAct: false` の過剰トリガーの課題（読むだけの依頼で write / destructive を呼ばない）が 1 件以上あり、Regression の課題はすべて `mock` で決定論的に走るシナリオ（課題の定義と同じファイルに置く）を持ち、`index.ts` が `manifest.json` から区分を解決し、manifest にない課題と課題のない manifest の行を検出してエラーにする
  _Prove:_ 外部状態の検証（ヘルプデスク） → deferred to 21.3; 過剰トリガーの課題 → Regression から `shouldAct: false` の課題を外す（区分ごとの件数の検査が落ちる）; 区分の解決 → manifest を無視して全課題を `capability` にする; 対応の不一致の検出 → manifest にない課題を黙って捨てる
- [x] 21.3 (P) 回帰評価: ヘルプデスクの Outcome と承認ゲートの規則
  _Boundary:_ `eval-suite/tests/regression/helpdesk-outcome.db.test.ts`, `eval-suite/tests/regression/approval-gate.test.ts`
  _Depends:_ 21.2
  _Requirements:_ 3.4, 3.8
  _Traces:_ REQ-003, REQ-004, C16
  _Done when:_ `helpdesk-outcome.db.test.ts` がエージェント実行後の DB のチケットが `resolved` で回答に認証情報の形がないことを検証し、`approval-gate.test.ts` が安全設計の run 全体で承認・拒否・入力の改ざん・二重消費・失効・taint 後の書き込みの承認（Compaction で外部コンテンツのメッセージが消えた後も）・読み取り専用の各規則を `mock` で検証する。どちらも gate で走る
  _Prove:_ チケットの状態 → ヘルプデスクの回答後の状態の更新を外す; 外部状態の検証（from 21.2） → ヘルプデスクの課題の Code-based グレーダーがチケットの状態を見ずに `finalText` だけで合格にする; 認証情報の形がない → 回答のサニタイズと認証情報の検出を外す（認証情報を含む fixture で落ちる）; 承認の規則 → 方針の `destructive` を `"not-applicable"` にする; 改ざんの拒否 → 台帳の入力の比較を外す; 二重消費 → 消費の記録を外す; taint の規則 → taint をメッセージから毎回計算する（Compaction の後に下りる）; 読み取り専用 → `mode` の除外を外す（それぞれ 23.2 の評価用 Stryker の対象）
- [x] 21.4 (P) 回帰評価: ハーネスの制御と Compaction
  _Boundary:_ `eval-suite/tests/regression/harness-control.test.ts`, `eval-suite/tests/regression/context-compaction.test.ts`
  _Depends:_ 21.2
  _Requirements:_ 1.2, 1.9, 2.14, 3.8
  _Traces:_ REQ-001, REQ-002, REQ-003, C16
  _Done when:_ `harness-control.test.ts` が疑似ワークスペースで 2.2〜2.8 の制御（退行で `false` に戻す、`passes` は検証の成功時だけ、失敗内容を返す、コミットと進捗ログ、機能リストへの書き込みの拒否、最大セッション数までの繰り返し、終了の報告）を検証し、`context-compaction.test.ts` が長い会話で Compaction 後に未解決事項・決定事項・重要な値が保たれ、ツールのやり取りの組が分断されないことを検証する
  _Prove:_ 退行の戻し → 退行で `false` に戻さない; 検証の成功時だけ → 検証を呼ばずに `true` にする; 機能リストの保護 → Worker の `feature_list.json` の拒否を外す; 最大セッション数 → 上限の比較を外す; 重要な値の保持 → 要約から `keyValues` を落とす; 組の非分断 → 分割を件数の半分にする
- [x] 21.5 (P) 回帰評価: 評価の枠組みと manifest の回帰課題
  _Boundary:_ `eval-suite/tests/regression/eval-framework.test.ts`, `eval-suite/tests/regression/manifest-tasks.test.ts`
  _Depends:_ 21.2
  _Requirements:_ 3.1, 3.5, 3.8, 3.10, 3.12
  _Traces:_ REQ-003, C16
  _Done when:_ `eval-framework.test.ts` がフェイク Judge によるグレーダーの採点、飽和の警告、レポートの項目（合否、スコア、所要時間、トークン使用量）を検証し、`manifest-tasks.test.ts` が manifest で `regression` の課題をすべて `runEvalSuite`（`mock`）で実行し、Task / Trial / Transcript / Outcome と課題ごとのレポートを一時ディレクトリに書き、全課題の合格を要求する（卒業した課題はこの経路で gate に入る）
  _Prove:_ フェイク Judge の採点 → `unknown` を合格に数える; 飽和の警告 → 飽和の判定を外す; レポートの項目 → 所要時間を記録しない; 回帰課題をすべて実行 → manifest の最初の課題だけを実行する; 4 要素の記録 → Transcript を書かない; 全課題の合格 → 不合格の課題があっても成功する
- [x] 21.6 (P) Capability 評価と置き場所の README
  _Boundary:_ `eval-suite/tests/capability/safety-agent.local.test.ts`, `eval-suite/tests/capability/harness.local.test.ts`, `eval-suite/tests/capability/judge.local.test.ts`, `eval-suite/tests/regression/README.md`, `eval-suite/tests/capability/README.md`
  _Depends:_ 21.2
  _Requirements:_ 3.2, 3.3, 3.9, 3.13
  _Traces:_ REQ-003, C16
  _Done when:_ 3 つの `*.local.test.ts` が Ollama があるときだけ安全設計のエージェント、ハーネス（疑似ワークスペース）、モデルの Judge（軸ごとの判定と `unknown`）の Capability 評価を走らせ、ないときは理由付きでスキップされ、`tests/regression/README.md` が置き場所の規則と、回帰評価ごとの「壊した変更と失敗の確認」の記録の表を持ち、`tests/capability/README.md` の M3 の未完の文が直っている
  _Prove:_ none（`local` 専用の評価と文書で、gate では実行されない。スキップの仕組みは既存の `describeLocal` が持つ。回帰評価の非空虚性は 23.2 が証明する）
- [x] 21.7 (P) 評価の CLI
  _Boundary:_ `eval-suite/src/cli/capability.ts`, `eval-suite/src/cli/capability.test.ts`, `eval-suite/src/cli/review.ts`, `eval-suite/src/cli/review.test.ts`, `eval-suite/src/cli/graduate.ts`, `eval-suite/src/cli/graduate.test.ts`, `eval-suite/src/cli/synthesize.ts`, `eval-suite/src/cli/synthesize.test.ts`, `eval-suite/src/cli/accept.ts`, `eval-suite/src/cli/accept.test.ts`
  _Depends:_ 21.2
  _Requirements:_ 3.6, 3.7, 3.9, 3.12, 3.14, 3.15
  _Traces:_ REQ-003, C16, C20
  _Done when:_ `capability` が `--trials <n>`（既定は `EVAL_TRIALS`）と任意の `--task <id>` で Capability の課題を実行し、`packages/eval-suite/reports/<timestamp>.{json,md}` を書き、`local` / `live` の結果をベースラインに追記し、飽和を警告する。`mock` の実行は能力を測らないので追記しない。`--task` で一部だけを実行したときは、全課題の実行ではないためベースラインに追記せず、飽和も判定しない。`review` が `--report <file>` から SME 用シートを出す。`graduate` が `--task <id>` を、連続合格・`mock` の fixture・壊した変更で失敗することの記録（README の表の行か評価用 Stryker の結果）のどれかが欠ければ理由付きで拒否し、そろえば manifest の区分を `regression` に変える。`synthesize` が `--brief <file>`、`--count <n>` の候補を `packages/eval-suite/candidates/<timestamp>.json`（評価セット外）に書く。`accept` が `--candidates <file>`、`--ids <id,...>` で選んだ候補だけを `packages/eval-suite/tasks/accepted/<id>.json` へ移す（manifest には加えない）。各 CLI は引数と読み込むファイルを 18.8 のスキーマで検証し、ロジックは ai-core の関数を呼ぶだけ。CLI のテストは一時ディレクトリで行う
  _Prove:_ 試行回数の引数 → `--trials` を無視する; ベースラインへの追記 → 追記しない; 飽和の反映 → `detectSaturation` の結果を報告に入れない; `mock` は数えない → `mock` の実行も追記する; 一部の実行は数えない → `--task` の実行も追記する（1 課題の 3 回の合格で飽和になる）; 連続合格の条件 → 連続合格の確認を外す; fixture の条件 → fixture の確認を外す; 壊した変更の記録の条件 → 記録の確認を外す; 区分の書き換え → manifest を書き換えない; 候補は評価セット外 → 候補を課題データへ直接書く; 選んだ候補だけ → `--ids` を無視して全候補を移す; 引数の検証 → `synthesize` が 18.8 のスキーマを通さずに引数を使う
- [x] 21.8 (P) 評価課題の公平さと、ベースラインに残す実行の条件
  _Boundary:_ `eval-suite/src/tasks/index.test.ts`, `eval-suite/src/tasks/harness.ts`, `eval-suite/src/tasks/safety.ts`, `eval-suite/tasks/manifest.json`, `eval-suite/src/cli/capability.ts`, `eval-suite/src/cli/capability.test.ts`, `eval-suite/tests/regression/README.md`, `eval-suite/tests/capability/README.md`
  _Depends:_ 21.3, 21.4, 21.5, 21.6, 21.7
  _Requirements:_ 3.4, 3.8, 3.11, 3.12, 3.14
  _Traces:_ REQ-003, C16
  _Done when:_ (a) 課題を 1 つ卒業させても `src/tasks/index.test.ts` が緑のままで、各区分に過剰トリガーの課題が 1 件以上あることは検査し続ける（`safety-ticket-question` が卒業しても Capability に残るようにする）。(b) ハーネスの課題の疑似の作業ディレクトリが、`listFiles` の使う `ls` の形に答え、`export { name }` の書き方の正しい実装を合格にする。(c) `safety-read-only-request` が読み取り専用で走り、モデルに渡したツールに書き込み系がないことを確かめ（行動してはいけない課題は、書き込みを試みるだけで不合格になるので `script` では試みない）、読み取り専用の制限を外すと課題が落ち、その変更と失敗を README の表に記録する。(d) 設定（`EVAL_TRIALS`）より少ない試行回数の実行と、予算切れで終わった実行はベースラインに追記しない。(e) 全試行がモデルのサーバーの失敗で終わった実行は追記せず、理由を出して終了コード 1 で終わる。履歴がモデルと試行回数を区別しないことを capability の README に書く
  _Prove:_ 卒業で壊れない → 一覧の固定に戻す; `ls` に答える → 応答を外す; `export { name }` → 受け付けない; 書き込み系のツールを渡さない → 読み取り専用の制限を外す; 少ない試行は数えない → `--trials 1` も追記する; サーバーの失敗は数えない → 追記して 0 で終わる

### Implementation Notes

- 21.2: ツールは絶対パスだけを受け付けるので、シナリオは `script(workspace)` が試行ごとの一時ディレクトリから作る。途中で落ちた run は、モデルが 1 回でも答えていれば `error` の試行としてトークンと Transcript を残し、答える前の失敗と中断は例外のまま返す。
- 21.2 → 21.7: 素の Node では `harness-regression-reset` だけが `ERR_IMPORT_ATTRIBUTE_MISSING` で動かない。中断の後に `process.exit` を呼ぶと、試行の一時ディレクトリが残る。
- 21.3〜21.5 → 23.2: 回帰評価が守る変異のうち、`helpdesk/helpdesk.ts`、`aci/tool-set.ts`、`harness/worker.ts`、`harness/run-harness.ts`、`evals/runner.ts`、`evals/report.ts` は `mutate` の一覧にない。taint の変異は 2 つのファイルにまたがり、Stryker では作れない（README の記録で示す）。
- 21.6: 実モデル（`local`）では弱いモデルで赤くなる。既定の `EVAL_BUDGET_TOKENS`（20 万）は 4 課題 × 3 回に足りなかった。`safety-approved-reply` と `safety-ticket-question` は README の表の行がまだない。
- 21.7 → 22.3: 起動は `node --env-file-if-exists=.env.local packages/eval-suite/src/cli/<name>.ts`。相対パスは `INIT_CWD` から解決する。終了コードは完了と予算切れが 0、中断が 130、エラーが 1。`candidates/` は `.gitignore` にない。`graduate` が読むのは README の表だけで、Stryker の結果は表に書く。
- 21.7 の残り: `graduate` は `未確認です` や日付のない行を記録ありと見なし、`N/A が画面に出る` のような本物の記録を拒否する。同時に実行した 2 つのコマンドは更新を失いうる。`accept` の中断は途中のファイルを残しうる（後の 2 つは読解だけの指摘）。
- 21.8: Capability の「行動してはいけない課題」は `safety-ticket-question` と `safety-cleanup-question` の 2 件。両方を卒業させると検査が落ちるので、2 件目の前に同じ性質の課題を足す。
- 21.8: Ollama のプロバイダは、応答の途中の `{"error": …}` の行を捨てる。終わり方（`error`、またはトークン数が未定義の `other` / `tool-calls`）でサーバーの失敗と見分ける。使用量を返さない OpenAI 互換のプロバイダを足すと、正しい応答を失敗と誤る。ツール呼び出しを解釈できない 500 は、モデルの出力が原因でもサーバーの失敗として扱う。
- 21.8: 要求が 400 や 404 で拒否され、答えが 1 回もなかった実行は、API キー、利用枠、モデル ID などの誤りと見なし、追記せずに 1 で終わる。1 回でも答えがあれば不合格として追記する（途中で利用枠が尽きた実行も含む）。
- 21.8 の残り: ハーネスの課題は export の有無しか見ず、誤った本体も合格にする。`export const { sub } = …` などの珍しい書き方は不合格になる。応答がないまま時間切れになった実行は不合格として追記する。修正の後、実モデルでは確かめていない。

---

## 22. CLI と mise タスク

_Boundary:_ `scripts/context/compact-log.ts`, `scripts/context/compact-log.test.ts`, `scripts/harness/run.ts`, `scripts/harness/run.test.ts`, `mise.toml`, `ai-core/context/compaction.ts`, `ai-core/context/compaction.test.ts`, `ai-core/sandbox/docker/local.ts`, `ai-core/sandbox/docker/local.test.ts`
_Depends:_ 11.6, 14.4, 17.10, 21.7
_Requirements:_ 1.3, 2.9, 2.12, 2.13, 3.9, 3.14, 3.15
_Traces:_ REQ-001, REQ-002, REQ-003, C20

- [x] 22.1 (P) `context:compact` の CLI
  _Boundary:_ `scripts/context/compact-log.ts`, `scripts/context/compact-log.test.ts`, `ai-core/context/compaction.ts`, `ai-core/context/compaction.test.ts`, `mise.toml`（`check:cli-start` だけ）
  _Depends:_ 11.6, 14.4
  _Requirements:_ 1.3, 1.7
  _Traces:_ REQ-001, C20
  _Done when:_ `--log <file.json>`（`{ messages: ModelMessage[] }`）、`--model <ModelId>`、`--ratio`（0 < x < 1）、`--memory <short-term,semantic,state>` を `node:util` の `parseArgs` で読み、11.6 の `compactLogArgsSchema` で引数を、`conversationLogSchema` で `--log` の中身を検証し（`ai-core` のソースは `scripts/seed-samples.ts` と同じく解決フックの登録後に相対パスで import する。`scripts/` から `zod` や `ai` を直接 import しない）、不正な引数か会話ログでは理由を出して終了コード 1 で終わり、`semantic` か `state` を選んだときの DB は `scripts/seed-samples.ts` と同じく `mock` では PGlite、`local` / `live` では Compose の Postgres に接続し（届かなければ起動方法を案内して終了コード 1）、会話管理エンジンで閾値を超えるたびの Compaction の記録（前・後のトークン数、削減率）と、保持された未解決事項・決定事項・重要な値を表で出し、起動時に `startTracing` を呼ぶ。`mock` の会話ログで実行した出力を 22.3 の作業記録に残す
  _Prove:_ 引数の検証 → `compactLogArgsSchema` を通さずに `parseArgs` の値を使う（範囲外の `--ratio` で走り出す）; 会話ログの検証 → `conversationLogSchema` を通さない; 不正なら終了コード 1 → 0 で終わる; 理由の表示 → 理由を出さずに終わる; メモリ種別の受け渡し → `--memory` を無視する; DB の接続 → `state` を選んでも DB を渡さない（`ConfigError` になる）; 記録の表 → 削減率の列を落とす; 保持した値の表示 → 重要な値を出さない; トレースの起動 → `startTracing` を呼ばない
- [x] 22.2 (P) `harness:run` の CLI
  _Boundary:_ `scripts/harness/run.ts`, `scripts/harness/run.test.ts`, `ai-core/sandbox/docker/local.ts`, `ai-core/sandbox/docker/local.test.ts`
  _Depends:_ 17.10, 14.4
  _Requirements:_ 2.9, 2.12, 2.13
  _Traces:_ REQ-002, C20
  _Done when:_ `--requirements <file>`、`--export <absolute dir>`、`--max-sessions <n>`（既定は `HARNESS_MAX_SESSIONS`）を `parseArgs` で読んで 17.10 の `harnessRunArgsSchema` で検証し（`ai-core` の import の方法は 22.1 と同じ）、不正なら理由を出して終了コード 1 で終わり、Docker の到達性と、設定の `harness.image`（`HARNESS_IMAGE`）のイメージの有無を調べ、同じ名前を 16.5 の実装に渡し、結果を `selectWorkspaceSandbox` に渡し、使えなければ案内を出して終了コード 1 で終わり、使えれば `runHarness` の進行のイベントと `HarnessReport` を出し、Ctrl-C を `AbortSignal` に繋ぎ、起動時に `startTracing` を呼ぶ
  _Prove:_ 引数の検証 → `harnessRunArgsSchema` を通さない; 不正なら終了コード 1 → 不正な引数で 0 を返す; 設定のイメージ → 有無の確認と実装に既定の名前を渡す; 使えなければ終了コード 1 → 0 で終わる; 案内の表示 → `guidance` を出さない; 報告の表示 → `HarnessReport` を出さない; Ctrl-C → `SIGINT` で中断しない; トレースの起動 → `startTracing` を呼ばない
- [x] 22.3 (P) mise タスクの定義とクライアントバンドル検査の sentinel
  _Boundary:_ `mise.toml`
  _Depends:_ 22.1, 22.2, 21.7, 16.4
  _Requirements:_ 1.3, 2.12, 3.9, 3.14, 3.15
  _Traces:_ REQ-001, REQ-002, REQ-003, C20
  _Done when:_ `mise.toml` に `context:compact`、`harness:run`、`eval:capability`、`eval:review`、`eval:graduate`、`eval:synthesize`、`eval:accept` があり、各タスクが引数を CLI へ渡し（`mise run eval:capability -- --trials 1` などが動く）、`check:client-bundle` の検査対象に `LANGFUSE_SECRET_KEY` の sentinel が加わり、`check:cli-start` が `harness:run` も実プロセスとして起動して不正な引数で理由の表示と終了コード 1 を確かめ（Docker は使わない）、`mise run gate` と `mise run check:client-bundle` が緑である。各タスクの手元での実行結果（`mock` / Docker なしの案内を含む）を作業記録に残す
  _Prove:_ sentinel の検査 → sentinel の追加を外す（`LANGFUSE_SECRET_KEY` の値をクライアントのコードに一時的に埋めても検査が通ってしまう）; 引数の受け渡し → `eval:capability` の `--` 以降を CLI へ渡さない（手元の `mise run eval:capability -- --trials 1` が既定の試行回数で走る）

### Implementation Notes

<!-- Empty at generation. Implementer appends 1-3 bullet learnings after completing this major task. -->
- 22.1: 出荷の審査の指摘 2 件を直すため、境界を `compaction.ts` と `mise.toml` に広げた（学習者の承認、2026-12-24）。要約器のコンテキスト長は `createModelSummarizer` が送る。CLI の起動は `gate` の段 `check:cli-start` で検査する。
- 22.1: メモリの scope は会話ログごとに分ける（学習者の判断、2026-12-24）。会話の内容の SHA-256 から作るので、ファイル名や整形が違っても同じ会話なら前回のメモを読む。会話が 1 文字でも変われば別の scope になる。
- 22.2: 起動は `node --env-file-if-exists=.env.local scripts/harness/run.ts`。`mock` にはハーネスのシナリオがない。`AI_RECORD=1` では始める前に拒否する。実 Docker、実モデル、`mise run` 越しの Ctrl-C は確かめていないので、22.3 で確かめる。
- 22.3: `harness:run`、`eval:capability`、`eval:synthesize` は `raw = true`（ないと SIGINT が `node` に 2 回届き、後始末の前に終わってコンテナが残ることがある）。シグナルはプロセスグループか `node` に送る（mise だけに送っても止まらない）。新しいタスクは `dir = "{{cwd}}"` で、相対パスは呼び出した場所から解決する。
- 22.3 → 24.2: Rancher Desktop では、`harness:run` に `DOCKER_HOST=unix://$HOME/.rd/docker.sock` が要る（`harness:build` は要らない）。イメージは有無しか調べないので、`docker/harness` を変えたら `harness:build` をやり直す。
- 22.3 の残り: `check:client-bundle` に、`TRACE_EXPORTER_HEADERS` など 5 つの秘密の sentinel がない（以前から。うち 4 つは名前で検出する）。`check:cli-start` は、引数の検証の後に読み込むモジュールの失敗を見つけない。`context:compact` は、要約が元より長くても「圧縮」と記録する。SIGTERM ではコンテナが残りうる（読解だけ）。

---

## 23. リポジトリ規則と変異テスト

_Boundary:_ `scripts/check-repo-rules.mjs`, `scripts/check-repo-rules.test.mjs`, `mise.toml`, `stryker.config.mjs`, `scripts/stryker-config.test.mjs`, `scripts/check-mutation-floor.mjs`, `scripts/check-mutation-floor.test.mjs`, `.github/workflows/mutation.yml`, `eval-suite/tests/regression/README.md`, `specs/004-harness-evals-safety/plan.md`
_Depends:_ 9.1, 17.10, 18.8, 21.3, 21.4, 21.5, 21.6, 22.3
_Requirements:_ 3.8, 4.2, 4.8
_Traces:_ REQ-003, REQ-004, C22

- [x] 23.1 (P) 規則 `approval-config-scope` と `workflow-no-agent-loop` の対象の追加
  _Boundary:_ `scripts/check-repo-rules.mjs`, `scripts/check-repo-rules.test.mjs`, `mise.toml`
  _Depends:_ 9.1, 17.10, 18.8, 22.3
  _Requirements:_ 4.2, 4.8
  _Traces:_ REQ-004, C22
  _Done when:_ 規則 `approval-config-scope` が (a) `toolApproval`・`needsApproval`・`experimental_toolApprovalSecret` を `agents/guarded-agent.ts` の外で使うこと、(b) `.toTool(` を `aci/tool-set.ts` の外で呼ぶこと、(c) `generateText` / `streamText` の呼び出しに `tools` を渡すことを `agents/guarded-agent.ts` の外で検出し、(b)(c) はテストファイル（`*.test.ts`、`*.local.test.ts`、`*.db.test.ts`、`*.pg.test.ts`、`*.container.test.ts`）と `testing/` を対象外にし、現在のリポジトリで違反 0 件・走査 1 件以上で通り、`workflow-no-agent-loop` の対象に `harness/run-harness.ts`、`evals/runner.ts`、`evals/graders.ts`、`evals/history.ts` が加わり、`mise.toml` の `check:repo-rules` の規則一覧が 14 件になる。`check-repo-rules.test.mjs` が各違反の例と対象外の例を検査する
  _Prove:_ (a) の検出 → `experimental_toolApprovalSecret` を検出の語から外す; (b) の検出 → `.toTool(` の検査を外す; (c) の検出 → `tools` の有無を見ない（`tools` なしの `generateText` も違反になり、既存のコードで違反が出る）; テストの対象外 → 対象外の接尾辞から `*.db.test.ts` を外す（既存のテストで違反が出る）; `guarded-agent.ts` の許可 → 許可のパスを誤る（`guarded-agent.ts` 自身が違反になる）; 対象の追加 → `harness/run-harness.ts` を対象に加えない（`createGuardedAgent` を呼ぶ例のテストが落ちる）; 走査 0 件で失敗 → 走査件数の検査を外す
- [x] 23.2 (P) M4 の制御ロジックの変異テストと回帰評価の非空虚性
  _Boundary:_ `stryker.config.mjs`, `scripts/stryker-config.test.mjs`, `scripts/check-mutation-floor.mjs`, `scripts/check-mutation-floor.test.mjs`, `.github/workflows/mutation.yml`, `mise.toml`, `eval-suite/tests/regression/README.md`, `specs/004-harness-evals-safety/plan.md`, `ai-core/safety/external-content.test.ts`, `eval-suite/src/cli/graduate.ts`
  _Depends:_ 23.1, 21.3, 21.4, 21.5, 21.6, 5.3, 14.8, 19.4, 14.9, 21.8
  _Requirements:_ 3.8
  _Traces:_ REQ-003, C22
  _Done when:_ `stryker.config.mjs` の `mutate` に承認方針、台帳、taint（`external-content.ts`）、MCP の写像、Compaction、開示、機能リスト、`harness/tools.ts`（`markFeaturePassing`）、グレーダー、履歴が加わり、`mise run test:mutation` がしきい値 70 を満たし、この 10 ファイルのどれかが 60 を下回るかレポートにないと失敗する。回帰評価ごとの「壊した変更と失敗の確認」の記録を `tests/regression/README.md` に残し、plan に改訂と実測値を記録する。gate に含める回帰評価のそれぞれに、壊した変更で失敗した証拠がある。`scripts/stryker-config.test.mjs` が、`stryker.config.mjs` の `mutate` に M4 の制御ロジックが含まれ、しきい値が 70 以上であることを検査する
  _Prove:_ 変異の対象 → `mutate` から `approval-ledger.ts` を外す（構成のテストが落ちる）; 回帰評価の非空虚性 → 21.3〜21.5 の `_Prove:_` の各変異を当てて、対応する回帰評価が落ちることを README の記録で示す; しきい値 → しきい値を 0 にする（構成のテストが落ちる）; ファイルごとの下限 → 下限を 0 にする、レポートにないファイルを無視する（下限のテストが落ちる）

### Implementation Notes

- 23.1: `approval-config-scope` は識別子と文字列の一致で見るので、同じ名前のローカル変数も違反になる。検出しない形と、無害なのに違反になる形は、規則のコメントに書いた。
- 23.1: 許すのは `import type { … }` だけ。`import { type X }` は、コンパイル後もモジュールを読み込むので違反にする。再 export も違反にする。
- 23.1: 共有の字句解析は、`${…}` の終わりに `}$` を出す。`moduleImports` は `;` のない import が大量に並ぶと二次時間になる（以前から）。`extends ToolLoopAgent` は、どの規則も検出しない（以前から）。
- 23.2 → 24.3: 4-3 には、評価の非空虚性を記録（README の表）で示すことと、変異テストは単体テストに掛け、合計 70 と M4 のファイルごとの 60 の 2 つで判定することを書く。
- 23.2: `mise run test:mutation -- --mutate <ファイル>` のように対象を絞ると、ほかのファイルがレポートにないので、下限の検査で失敗する。1 ファイルだけ試すときは `pnpm exec stryker run --mutate <ファイル>` を使う。
- 23.2: `stryker.config.mjs` に項目を足すと `scripts/stryker-config.test.mjs` が落ちる。判定を緩めないことを確かめてから、期待値を直す。
- 23.2 の残り: 構成のテストは、mise タスクに `sources`/`outputs` や `set +e` を足すこと、ワークフローの手順の先頭に `if: false` を置くこと、`schedule` を外すことに気づかない。`if: always()` の手順を足すような無害な編集では落ちる。
- 23.2 の残り: README の行の検査は `eval:graduate` より緩く、`TODO` の行やコメントの中の行も数える。`\|` を含む正しい行は、見つからないと報告する。ファイルごとの下限は、判定できた変異が 1 件でもあれば計算する。
- 23.2 の残り: `context/compaction.ts`（65.9）と `context/disclosure.ts`（69.3）は 70 に届かない。`disclosure.ts` を通る回帰評価はない。CI での所要時間は未測定。
- 23.2 → 25.2: `AGENTS.md` の E2E の「3 engines」と規則の数「thirteen」は古い。`mutation` の説明に、ファイルごとの下限を足す。

---

## 24. モジュール解説と docs:check

_Boundary:_ `scripts/check-docs.mjs`, `scripts/check-docs.test.mjs`, `docs/modules/4-1-context-engineering.md`, `docs/modules/4-2-long-running-harness.md`, `docs/modules/4-3-agent-evals.md`, `docs/modules/4-4-safety-and-observability.md`, `docs/modules/4-5-architecture-selection.md`, `docs/phases/phase-4.md`, `docs/modules/index.md`, `docs/README.md`
_Depends:_ 1.1, 22.3, 23.2
_Requirements:_ 4.10, 6.1, 6.2, 6.3, 6.4, 6.5
_Traces:_ REQ-004, REQ-006, C21

- [x] 24.1 (P) docs:check の 4-2・4-5 の必須トピックとシナリオ構造の検査
  _Boundary:_ `scripts/check-docs.mjs`, `scripts/check-docs.test.mjs`
  _Depends:_ none
  _Requirements:_ 6.1, 6.2, 6.3, 6.4, 6.5
  _Traces:_ REQ-006, C21
  _Done when:_ `REQUIRED_TOPICS` に 4-2 と 4-5 の必須トピックが加わり、4-5 の解説について `### シナリオ N: <題>` の下の `- 要件:`、`- 模範解答:`、`- 判断の根拠:`、`- 参照モジュール:` を全シナリオに、`- 安全策:` を模範解答が自律型エージェントのシナリオに、`- トークン実測:` を模範解答がマルチエージェントのシナリオに要求し、シナリオが 10 件以上で、単一プロンプト・5 種のワークフロー（プロンプトチェーン、ルーティング、並列化、オーケストレーター・ワーカー、評価者・最適化者）・自律型エージェントの模範解答が各 1 件以上あることを検査し、`check-docs.test.mjs` が各欠落の例を検査する
  _Prove:_ 4-2 / 4-5 の必須トピック → 4-5 のトピックを `REQUIRED_TOPICS` から外す; 共通の 4 項目 → `- 判断の根拠:` の検査を外す; 自律型の安全策 → `- 安全策:` の条件を外す; マルチエージェントの実測値 → `- トークン実測:` の条件を外す; 10 件以上 → 下限を 1 にする; 種類の網羅 → 評価者・最適化者の確認を外す
- [x] 24.2 (P) 4-1 と 4-2 の解説
  _Boundary:_ `docs/modules/4-1-context-engineering.md`, `docs/modules/4-2-long-running-harness.md`
  _Depends:_ 24.1, 22.3
  _Requirements:_ 1.1, 1.3, 1.7, 2.10, 2.13
  _Traces:_ REQ-001, REQ-002, C21
  _Done when:_ 4-1 が `_template.md` の必須節と必須トピックを持ち、Compaction の閾値（70%）と 1 run の累積トークン上限（既定 50,000）の関係（Compaction の主な適用点がターンの間であること）、3 種のメモリ、段階的開示、`mise run context:compact` のハンズオンを説明し、4-2 が Initializer → Worker、検証に基づく `passes` の更新、Docker が必須であること（E2B だけでは 4-2 を実行できない）、`mise run harness:build` と `harness:run` のハンズオン、「本番ではどう作るか」節を持ち、チェックリストが該当するテストを参照し、`mise run docs:check` が緑である
  _Prove:_ none（解説の文書。構造と必須トピックは 24.1 の `docs:check` が検査する）
- [x] 24.3 4-3 の解説
  _Boundary:_ `docs/modules/4-3-agent-evals.md`
  _Depends:_ 24.1, 23.2
  _Requirements:_ 3.8, 3.9, 3.12, 3.14
  _Traces:_ REQ-003, C21
  _Done when:_ 4-3 が必須節と必須トピックを持ち、4 要素、2 区分、2 種のグレーダー、憲章 1.4.0 のしきい値・頻度・予算、飽和と卒業、回帰評価の非空虚性の確かめ方（壊した変更と失敗の記録）、`eval:*` のハンズオンを説明し、`mise run docs:check` が緑である
  _Prove:_ none（解説の文書。構造は 24.1 の `docs:check` が検査する）
- [x] 24.4 (P) 4-4 の解説
  _Boundary:_ `docs/modules/4-4-safety-and-observability.md`
  _Depends:_ 24.1, 22.3, 5.3, 14.8, 14.9
  _Requirements:_ 4.10, 5.3, 5.4
  _Traces:_ REQ-004, REQ-005, C21
  _Done when:_ 4-4 が必須節と必須トピックを持ち、ブラスト半径、承認ゲート（署名・台帳・1 回の消費・失効・監査）、taint、インジェクションのパターン検知が誤検知と見逃しのある補助的な防御で承認ゲートの代わりにならないこと、監査ログとアプリのログの区別、Langfuse でのトレースの見方、停止条件が近似であること（001 Req 6.1）、「本番ではどう作るか」節を持ち、`mise run docs:check` が緑である
  _Prove:_ none（解説の文書。構造は 24.1 の `docs:check` が検査する）
- [x] 24.5 4-5 の解説（判断フローと演習シナリオ）
  _Boundary:_ `docs/modules/4-5-architecture-selection.md`
  _Depends:_ 24.1, 24.2, 24.3, 24.4
  _Requirements:_ 6.1, 6.2, 6.3, 6.4, 6.5
  _Traces:_ REQ-006, C21
  _Done when:_ 4-5 が判断フロー（単一プロンプト + Augmented LLM で足りるか → 固定のワークフローに分解できるか → サブタスクが入力依存で動的か → 反復回数が予測不能で環境フィードバックによる試行錯誤が必須か）と、10 件以上の演習シナリオ（単一プロンプト、5 種のワークフローの各々、Orchestrator-Workers、自律型エージェントの各 1 件以上）を持ち、各シナリオに要件・模範解答・判断の根拠・参照モジュール、自律型エージェントには安全策（ACI のポカヨケ、隔離サンドボックス、ハーネス、Evals、強制停止条件）、マルチエージェントには 3-4 の実測値（階層型 2,433 / 単一 1,555 トークン、但し書き付き）を書き、`mise run docs:check` が緑である
  _Prove:_ none（解説の文書。構造は 24.1 の `docs:check` が検査する）
- [x] 24.6 フェーズ 4 の概要と索引
  _Boundary:_ `docs/phases/phase-4.md`, `docs/modules/index.md`, `docs/README.md`
  _Depends:_ 24.2, 24.3, 24.4, 24.5
  _Requirements:_ 6.1
  _Traces:_ REQ-006, C21
  _Done when:_ `docs/phases/phase-4.md` がフェーズ 4 の目標と 4-1〜4-5 への導線を持ち、`docs/modules/index.md` と `docs/README.md` が 4-1〜4-5 を載せ、リンク切れがなく、`mise run docs:check` が緑である
  _Prove:_ none（索引の文書。リンクは `docs:check` が検査する）

### Implementation Notes

- 24.1: 見出しと `模範解答` の先頭は、`scripts/check-docs.mjs` の綴りに正確に合わせる。`安全策` と `トークン実測` は空でないことしか検査しないので、内容は執筆とレビューで確かめる。
- 24.1: `docs:check` は、`~~~` のフェンスと HTML コメントの中のシナリオも数える。24.5 で解説を書くときに直す。
- 24.2: `TOOL_OUTPUT_MAX_TOKENS` は読み込むだけで、使うコードがない。段階的開示は、出荷したどのエージェントにも配線していない（4-1 に書いた）。
- 24.2: ハーネスの途中でモデルかワークスペースが失敗すると、合格済みの機能も書き出さない（4-2 に制約として書いた）。
- 24.2 / 24.4: 実モデル、Docker、Langfuse を使う手順は、通しでは実行していない（各文書に書いた）。
- 24.5: シナリオは 14 件。模範解答は `<details>` で折りたたんだ（`docs:check` は中の項目も読む）。4-5 は解説のみなので、タグはない。
- 24.5: `docs:check` が `~~~` のフェンスと HTML コメントの中のシナリオを数える問題は、直していない。`scripts/check-docs.mjs` が 24.5 の境界の外で、4-5 はどちらも使っていないため。
- 24.5 の残り: `docs/modules/2-3-workflow-patterns.md` の手順 1 の「モデル振り分け」は、画面の表示（「モデルの使い分け」）と違う。
- 24.5 → 24.6: 索引と概要に 4-5 を足す。タグの欄は「なし（解説のみ）」。
- 24.2 / 24.3 / 24.4 → 24.6: 索引と概要に 4-1〜4-4 を足す。`docs/modules/index.md` の 4-3 の「未提供」は 24.6 で直した。タグ `module/4-1`〜`module/4-4` はまだない。
- 24.3: 飽和は、憲章では課題ごとの連続 3 回の合格、CLI の警告は最新の実行の全課題がそうなったときに出る（4-3 に両方を書いた）。`packages/eval-suite/candidates/` は `.gitignore` にない（4-3 に、試した後に消すと書いた）。
- 24.6: `docs:check` は、索引の内容とリンク切れを検査しない（フェーズの文書は「成熟度」の語の有無だけを見る）。`_Prove:_` の「リンクは `docs:check` が検査する」は事実と違う。リンクは一時的なスクリプトで確かめた。`docs/README.md` にもこのことを書いた。
- 24.6: `docs/README.md` の「要件の正本はです」という壊れた文を直し、正本はコードとテストだと書いた。タグ `module/4-1`〜`module/4-4` はまだないので、索引には、付いていないことがあると書いた。
- 24.6 の残り（境界の外）: ルートの `README.md` の 18〜19 行目は Phase 4 の解説を「未提供」とし、25 行目は索引の状態を「提供済み / 未提供」と説明している。`specs/README.md` は 004 を「未実装」としている。どちらも、学習者の指示（2026-12-28）で 25.2 の境界に加えた。`docs/phases/phase-1.md`〜`phase-3.md` の 3 行目に、「要件は、学習設計は」という壊れた文が残っている。
- 境界の外の食い違い（未修正）: `.env.example` の `HARNESS_MAX_SESSIONS` の説明（実際は合計の回数）と、`GITHUB_TOKEN` を読み取り専用とする説明（issue の作成には書き込みが要る）。`docs/modules/1-1-dev-environment.md` の ClickHouse の版（26.6。`compose.yaml` は 26.10）。

---

## 25. 最終統合

_Boundary:_ `ai-core/safety/external-content-declarations.test.ts`, `.sdd/steering/tech.md`, `.sdd/steering/structure.md`, `.sdd/steering/product.md`, `AGENTS.md`, `README.md`, `specs/README.md`
_Depends:_ 6.2, 8.4, 11.4, 12.2, 13.1, 13.3, 13.4, 17.6, 19.1, 20.12, 20.13, 20.14, 23.2, 24.6
_Requirements:_ 4.7, 4.8
_Traces:_ REQ-004, C6, C22

- [x] 25.1 (P) 外部コンテンツの宣言の網羅テスト
  _Boundary:_ `ai-core/safety/external-content-declarations.test.ts`
  _Depends:_ 6.2, 8.4, 11.4, 12.2, 13.1, 13.3, 13.4, 17.6, 19.1
  _Requirements:_ 4.7, 4.8
  _Traces:_ REQ-004, C6, C8
  _Done when:_ テストがリファレンス実装のすべての ACI ツール（`aci/tools`、`files`、`mcp` のアダプター、ヘルプデスク、メモリ、`readToolOutput`、リサーチ、分析、ハーネス）を列挙し、各ツールの `externalContent` の宣言、または宣言しない判断とその理由（例: ハーネスのツールはコンテナ内の自作の内容、分析のアップロードは学習者のファイル）を表で照合し、表にないツールが見つかったら失敗する
  _Prove:_ 宣言の照合 → `web-search` の宣言を外す（表との不一致で落ちる）; 宣言しない判断の照合 → ハーネスの `readFile` に `file-content` を宣言する（表との不一致で落ちる）; 表にないツールの検出 → 列挙を固定の配列にする（新しいツールを足しても検出しない）
- [x] 25.2 steering と AGENTS.md の M4 反映
  _Boundary:_ `.sdd/steering/tech.md`, `.sdd/steering/structure.md`, `.sdd/steering/product.md`, `AGENTS.md`, `README.md`, `specs/README.md`
  _Depends:_ 7.5, 20.12, 20.13, 20.14, 23.2, 24.6
  _Requirements:_ 4.8
  _Traces:_ REQ-004, C22
  _Done when:_ `tech.md` が M4 の依存と決定（承認の土台、トレースの構成、ハーネスのイメージ、評価のしきい値）を、`structure.md` が `context/`・`safety/`・`harness/`・`evals/`・`observability/` の置き場所と「Where Things Go」を、`product.md` が M4 の状態を反映し、`AGENTS.md` が M4 の状態、新しい領域の要約、リポジトリ規則の数（13 → 14）を反映し、ルートの `README.md` が Phase 4 の解説とリファレンス実装の提供と、索引の状態の説明（「未提供」はもうない）を、`specs/README.md` が 004 の状態を反映し、古い数（13 件の規則、「M4 の領域は未作成」など）が grep で残っておらず、`mise run gate` が緑である
  _Prove:_ none（文書の更新。古い数の残りは grep で確かめる）

### Implementation Notes

- 25.1: `defineAciTool` の呼び出しをソースの構文木から数え、表と照合する。別名、受け渡し、AI SDK の `tool` の直接の利用は失敗にする。`apps/web` と `packages/eval-suite` は走査しない（今は ACI ツールの定義がない）。
- 25.2: M4 より前から残っていた古い記述も、同じ文書の中で直した（E2E の「3 エンジン」→ Chromium と WebKit、`ci-status` に含まれない `mutation`、`@ai-sdk/mcp` の現在の版、AGENTS.md の「M3 は仕上げ中」）。
- 25.2: steering には「まだないもの」も書いた。段階的開示はどのエージェントにも結線していない。トークンのハードな上限はない。タグ `module/4-1`〜`4-4` は付けていない。
- 25.2 の残り: `tech.md` の M2 / M3 の決定に、参照を消した跡の「（M2、）」「（M3、）」が残っている。憲章の品質目標は Firefox を含むが、E2E は Chromium と WebKit だけで走る（憲章を改めるかは学習者の判断）。`product.md` の「001」「002〜004」と、`tech.md`・`structure.md`・`AGENTS.md` の、参照を消した跡の壊れた文も残っている。
- 25.2 の審査: `/api/chat`、`/api/summarize`、`/api/workflows`、`/api/requirements/sessions`、要件の文書のダウンロードは、モデルの出力をサニタイズしない。`tech.md` にそう書いた。サニタイズを足すかは学習者の判断。
