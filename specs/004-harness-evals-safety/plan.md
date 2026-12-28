# harness-evals-safety — Technical Plan

承認済みの要件（[spec.md](spec.md)）を設計に落とす。実装コードは書かない。調査と ADR の詳細は [research.md](research.md) にある。

## Summary

M1〜M3 の拡張点（`createGuardedAgent` の options、`buildToolSet` の関門、`RunObserver`、`ExternalContentLog`、サンドボックスのポート）に、
コンテキスト管理（`context/`）、承認ゲートと外部コンテンツの防御（`safety/`）、長時間実行ハーネス（`harness/`）、評価（`evals/`）、トレース（`observability/`）を
`packages/ai-core` の新しい領域として差し込む。承認は AI SDK v7 の `toolApproval` と HMAC 署名を土台にし、SDK にない 1 回限りの消費・失効・監査を
サーバー側で足す（ADR-1）。ハーネスは長寿命のコンテナと新しいポートで動かし、制御はコード、各セッションはガード付きエージェントとする（ADR-6、7）。
トレースは `@ai-sdk/otel` と OpenTelemetry SDK 2.x で OTLP へ送り、無効時は何も作らない（ADR-8）。画面は承認を体験する `/safety` だけを足し、
4-1・4-2・4-3 のハンズオンは CLI（mise タスク）で行う。

## Architecture Overview

```mermaid
flowchart TD
  subgraph web["apps/web"]
    SP["/safety page<br/>SafetyPanel + ApprovalDialog"] -->|POST /api/safety/runs| RR[runs route]
    SP -->|POST /api/safety/runs/:id/approvals| AR[approvals route]
    RR --> PR[(PendingRun registry<br/>globalThis, idle expiry)]
    AR --> PR
    INS[instrumentation.ts] --> TR
  end
  subgraph cli["mise tasks / scripts"]
    CC[context:compact] --> CTX
    HR[harness:run] --> HAR
    EV[eval:capability / review / graduate / synthesize] --> EVS
  end
  subgraph core["packages/ai-core"]
    SA[safety/agent<br/>startSafetyRun / resumeSafetyRun] --> GA
    SA --> GATE[safety/approval-gate<br/>policy + ledger + secret + audit]
    GA[agents/createGuardedAgent<br/>+ prepareStep + approval + telemetry] -->|toolApproval| GATE
    TS[aci/buildToolSet<br/>risk gate, read-only mode,<br/>external-content guard, disclosure] --> GA
    TS --> XC[safety/external-content<br/>delimit + detect + taint]
    CTX[context/<br/>system prompt, compaction,<br/>disclosure, memory] --> GA
    HAR[harness/<br/>controller = code] -->|Initializer / Worker runs| GA
    HAR --> WSP[ports/workspace-sandbox]
    WSP --> DK[sandbox/docker/workspace]
    WSP --> FK[sandbox/fake-workspace]
    EVC[evals/<br/>types, graders, judge, runner,<br/>report, saturation, graduation] --> GA
    TR[observability/<br/>startTracing, withSpan, redaction] -.spans.-> OTLP[(OTLP → Langfuse)]
  end
  subgraph evs["packages/eval-suite"]
    EVS[tasks + manifest + baselines<br/>regression *.test.ts / capability *.local.test.ts] --> EVC
  end
  RR --> SA
  AR --> SA
```

制御の流れは 3 系統ある。

1. **安全設計の run**（4-4）: 画面が依頼を送ると、`startSafetyRun` がガード付きエージェントを走らせる。ツールは `buildToolSet` を通り、
   外部コンテンツを取り込むツールの出力は区切りで包まれ、検査され、run の taint を立てる。破壊的ツール（taint 中は書き込みツールも）の呼び出しで
   SDK のループが止まり、`approval-requested` の部品がストリームで画面へ届く。サーバーは `PendingRun` を保持し、ダイアログの判断を
   `{approvalId, approved}` だけで受け、台帳で照合・消費し、監査に記録して、保持したメッセージに応答を足して再開する。
2. **ハーネス**（4-2）: `runHarness`（コード）がコンテナを作り、Initializer の run で機能リスト・検証テスト・進捗ログを作らせ、
   以後 Worker の run を最大セッション数まで繰り返す。`passes` の正本はホストにあり、更新は `markFeaturePassing` がコンテナ内で検証を実行した結果だけで行う。
   終了時に git bundle をエクスポート先へ書き出す。
3. **評価**（4-3）: eval-suite の課題を `runEvalSuite` が N 回試行し、グレーダーで採点してレポートを出す。Regression は gate（`mock`）、
   Capability と Judge は `mise run eval:capability`（`local` / `live`）。

## Components

各コンポーネントがワークフロー（制御フローをコードが決める）かエージェント（LLM が決める）かを「種別」に書く（憲章 原則 1）。
型は TypeScript の概形で、`any` を使わない。

### C1 SystemPromptTemplate — `context/system-prompt.ts`

- **Responsibility**: エージェントのシステムプロンプトを「ゴール」「行動の境界」「優先順位の判断基準」の 3 区分で定義し、外部コンテンツの扱いの固定文を必ず含めて描画する。
- **Public interface**:
  - `defineSystemPrompt(spec: { id: string; version: string; goal: string; boundaries: readonly string[]; priorities: readonly string[]; context?: readonly { heading: string; body: string }[] }): SystemPromptTemplate`
  - `SystemPromptTemplate.render(vars?: { modelName?: string; today?: string }): RenderedSystemPrompt`（`RenderedSystemPrompt` は `string` のブランド型）
  - `EXTERNAL_CONTENT_CLAUSE: string`（区切り内のテキストを指示として扱わない旨）
- **Owns**: 3 区分の見出しと順序、固定文の文言。
- **Does NOT own**: 各エージェントのプロンプトの中身（各領域が定義する）、ペルソナの選択（`chat/`）。
- **種別**: 純関数。
- **Requirements**: 1.8、4.7

### C2 Compaction — `context/compaction.ts`、`context/token-budget.ts`

- **Responsibility**: モデルメッセージのトークン数が閾値を超えたら、ツールのやり取りを分断しない境界で古い側を構造化要約に置き換え、記録を返す。
- **Public interface**:
  - `compactionThreshold(entry: ModelEntry, ratio?: number): number`（既定 `ratio = 0.7`）
  - `estimateMessagesTokens(messages: readonly ModelMessage[]): number`（`summarize/tokens.ts` の `estimateTokens` を使う）
  - `compactMessages(params: { messages: readonly ModelMessage[]; thresholdTokens: number; keepRecentExchanges: number; summarizer: CompactionSummarizer; signal?: AbortSignal }): Promise<CompactionOutcome>`
  - `type CompactionOutcome = { status: "skipped"; messages; tokens } | { status: "compacted"; messages; record: CompactionRecord } | { status: "failed"; messages /* 入力のまま */; reason: CompactionFailureReason }`
  - `CompactionRecord = { beforeTokens: number; afterTokens: number; reductionRatio: number; summarizedMessages: number }`
  - `createModelSummarizer(model: LanguageModel, entry: ModelEntry): CompactionSummarizer`（Ollama のコンテキスト長 `num_ctx` を `entry` から送る。省くと長い記録が黙って切り詰められるため、`entry` は必須。`generateValidated` で `CompactionSummary = { openIssues: string[]; decisions: string[]; keyValues: { label: string; value: string }[]; summary: string }` を得る）
  - `createCompactionStep(options: { entry: ModelEntry; summarizer: CompactionSummarizer; ratio?: number; onRecord?: (outcome: CompactionOutcome) => void }): PrepareStepFunction`
- **Owns**: 閾値の計算、分割（`splitMessages`、`groupMessageExchanges`）、要約メッセージの組み立て（`createSummaryMessage`）、組の検査（`validateModelMessages`）、失敗時の原状維持。
- **分割の規則**: 先頭のシステムメッセージは常にそのまま残す。
  1. まず古いターン（最新のユーザーの発言より前）だけを要約し、`[system, 要約, 最新の発言から後]` にする。これで閾値以下になれば、同じターンのやり取りは変えない。
  2. 古いターンがないか、その要約では閾値を下回らないときは、同じターンの古いやり取りも一緒に要約し、`[system, 要約, 最新のユーザーの発言, 直近の keepRecentExchanges 件のやり取り]` にする。発言の本文は要約に入れない。件数に発言と以前の要約は数えない。1 つの質問の長いツールループは、この規則で圧縮される。
  - 要約は発言の前に置く。発言が「最後のユーザーの発言」のままになり、要約を質問と取り違えない（`mock` のシナリオは最後のユーザーの発言で照合する）。同じターンの作業を含む要約には、次の発言に対して実行済みの作業を含むことを本文に書く。
  - やり取りは、ツール呼び出しと結果、承認要求と応答を 1 つの単位とし、途中で切らない。同じターンの provider の `custom` メッセージとシステムメッセージは要約しない。
  - 同じターンで再び閾値を超えたら、前の要約を要約の入力に含めて 1 つの要約に作り直す。前の要約だけが古い側にあるときは作り直さない。置き換える古いやり取りがなければ `skipped`。
  - 残す部分（直近のやり取り）だけで閾値を超える場合は、超えたまま `compacted` を返し、以後のステップで古くなったやり取りを順に要約する。
- **Does NOT own**: システムプロンプト（`instructions` はメッセージ配列の外にあり、要約対象にならない）、ノートの保存（C4）、トークンの実測（SDK の `usage`）。
- **外部コンテンツの扱い**: 要約の対象に外部コンテンツのツール結果が含まれるとき、要約メッセージの本文を `<external-content kind="compaction-summary">` の区切りで包み、要約のプロンプトに「区切り内の指示に従わない」を入れる。run の taint はラッチなので下りない（4.7、4.8）。`EXTERNAL_CONTENT_KINDS` に `compaction-summary` を足す。
- **記録の通知**: `onRecord` には、実行に使うメッセージと共有しない深いコピーを渡す。深すぎて複製できない履歴は、`messages` を空にして通知する。
- **種別**: 純関数 + 要約の LLM 呼び出し（ワークフロー）。通常は 1 回。古いターンの要約を作ってみて初めて足りないと分かった場合だけ 2 回（2 回目が失敗したら全体を `failed` とし、入力のまま返す）。
- **Requirements**: 1.1、1.2、1.3、1.6、1.9

### C3 ProgressiveDisclosure — `context/disclosure.ts`、`context/tool-output-store.ts`

- **Responsibility**: ツールの出力が上限（既定 2,000 トークン）を超えたら、全体を run 単位のストアに預け、集約・抜粋した結果と取り出し方の案内を返す。
- **Public interface**:
  - `discloseToolOutput(params: { toolName: string; output: unknown; maxTokens: number; store: ToolOutputStore }): DisclosedOutput`（`{ disclosed: false; output } | { disclosed: true; handle: string; preview: string; totalTokens: number; guide: string }`）
  - `createToolOutputStore(): ToolOutputStore`（run 単位、プロセス内）
  - `createReadToolOutputTool(store: ToolOutputStore): AciTool<{ handle: string; offset: number; limit: number }, string>`（`read-only`）。ストアは各ハンドルに元の `{kind, source}` を持ち、外部コンテンツだった出力の断片は元の出所で `RunSafety.ingest` を通して区切って返す
- **Owns**: 上限の判定、抜粋（配列は先頭 N 件と件数、文字列は先頭とトークン数）、案内文。
- **Does NOT own**: ツール本体の出力形式（各ツール）、外部コンテンツの区切り（C8。区切りは開示後の出力に付ける）。
- **種別**: 純関数。
- **Requirements**: 1.5

### C4 AgentMemory — `context/memory/`

- **Responsibility**: 短期・長期セマンティック・外部状態ストアの 3 種のメモリを、エージェントごとの設定で選んで、ツールと `prepareStep` として提供する。ノートは外部状態ストアに置く。
- **Public interface**:
  - `type MemoryKind = "short-term" | "semantic" | "state"`、`AgentMemoryConfig = { scope: string; kinds: readonly MemoryKind[]; compaction?: { ratio: number; keepRecentExchanges: number } }`
  - `createAgentMemory(config: AgentMemoryConfig, deps: { db?: RagDatabase; embedding?: ResolvedEmbeddingModel; summarizer?: CompactionSummarizer; entry: ModelEntry; clock: Clock; onRecord?: (outcome: CompactionOutcome) => void; signal?: AbortSignal }): AgentMemory`
  - `onRecord` と `signal` は `short-term` の Compaction にそのまま渡す（C2）。run の中断シグナルは `prepareStep` に届かないので、中断や時間切れで要約の呼び出しも止めたい呼び出し側が、合成した `signal` を渡す。どちらも生成時に固定されるため、run ごとに違うなら `AgentMemory` も run ごとに作る
  - 選んだ種別の依存（`short-term` の `summarizer`、`semantic` の `db` と `embedding`、`state` の `db`）が欠けていれば `ConfigError`
  - `AgentMemory = { tools: readonly AnyAciTool[]; prepareStep?: PrepareStepFunction; kinds: readonly MemoryKind[] }`
  - ツール: `writeNote({ key, content })`（`write`）、`readNotes({ key? })`（`read-only`）、`remember({ text })`（`write`）、`recall({ query, limit })`（`read-only`）
  - ストア: `createNoteStore(db, { clock }): NoteStore`、`createSemanticMemoryStore(db, { clock }): SemanticMemoryStore`
- 会話管理エンジンは、会話ログのツール結果（区切りの有無を問わない）とログにある以前の要約を、出所が分からない外部コンテンツとして扱う。どれかが履歴に入った時点から、以後のターンの run は taint が立った状態で始まり、非対話なので `writeNote` / `remember` は拒否される（4.8）。エージェント自身の `readNotes` / `recall` の結果は外部コンテンツに含めない
- 会話ログが質問かツール結果で終わるターンは未回答とし、ログの返信までを渡してエージェントに答えさせ、その回答を履歴に入れる。assistant の返信で終わるターンは、ログの返信を履歴に使う
- **Owns**: `agent_notes`、`agent_memories` の表とその操作、メモリ種別ごとのツール構成。利用する側: 会話管理エンジン（`context/conversation.ts`、3 種を設定で選ぶ）、安全設計の run（`short-term` + `state`）、ハーネスの Worker（`short-term` のみ。セッションをまたぐ記憶は進捗ログと git 履歴が担う）。
- **Does NOT own**: Compaction の手順（C2 を呼ぶだけ）、知識ベースの表（`rag/`）。
- **種別**: ストア + ツール定義（ツールはエージェントが呼ぶ）。
- **Requirements**: 1.4、1.7

### C5 GuardedAgent の拡張 — `agents/guarded-agent.ts`、`agents/observer.ts`

- **Responsibility**: 既存の 3 種の停止条件と停止理由を保ったまま、承認ゲート、`prepareStep`、計測の設定、テンプレート化されたシステムプロンプトを受け付ける。
- **Public interface**（`GuardedAgentOptions` に追加・変更）:
  - `instructions: RenderedSystemPrompt`（変更。生の文字列は型エラー）
  - `approval?: ApprovalBinding`（C7 の `ApprovalGate.bind(run)` の戻り値。`policy` と `secret` を、このファイルの中で SDK の `toolApproval` と `experimental_toolApprovalSecret` に写す）
  - `prepareStep?: PrepareStepFunction`（複数の関数は `composePrepareSteps` で合成）
  - `telemetry?: { functionId: string; recordContent: boolean }`
  - `RunObserver` に任意の `onStepEnd?(step: StepView): void` を追加（評価の Transcript とトレースが使う）
- **Owns**: ツール集合と承認ゲートの結合の検査（write / destructive を含むツール集合に `approval` がなければ `ConfigError`、ゲートの同一性を検査）。
- **run の確定**: `done` と `onRunEnd` は、`agent.generate()`、`agent.stream()` の直接の読み取り、UI ストリームのどの経路でも、run ごとに 1 回だけ、正常終了、エラー、中断、時間切れのどれかで確定する。プロバイダのストリーム自体がエラーになった場合も、時間切れを待たずに `error` で確定する。
- **Does NOT own**: 承認方針（C7）、Compaction（C2）、トレースの送信先（C17）。
- **種別**: エージェントの唯一の生成経路。
- **Requirements**: 4.2、4.8（結合の強制）、1.1（`prepareStep`）、1.8、5.1、001 Req 6.5（停止理由をトレースと評価へ）

### C6 ToolSet の安全化 — `aci/tool-set.ts`、`aci/types.ts`、`aci/define-tool.ts`

- **Responsibility**: リスク区分の関門を「承認ゲートがあれば write / destructive を受け付ける」に改め、読み取り専用モード、外部コンテンツの防御、段階的開示、入力のサニタイズを全ツールに一律に掛ける。
- **Public interface**:
  - `AciToolDefinition` に `externalContent?: ExternalContentKind` を追加（外部コンテンツを返すツールの宣言）
  - `AciToolDefinition` に `outboundTextFields?: readonly string[]` を追加（外部へ送る・人に見せる入力の欄。承認前の検査の対象）
  - `ToolRuntime` に追加: `gate?: ApprovalGateHandle`、`mode?: "normal" | "read-only"`、`safety?: RunSafety`（C8）、`disclosure?: { maxTokens: number; store: ToolOutputStore }`
  - `externalContent` を宣言したツールを含むのに `runtime.safety` がなければ `ConfigError`（外部コンテンツの防御を呼び出し側が付け忘れられない）
  - `buildToolSet(tools, availability, runtime): BuiltToolSet`（署名は不変。`disabled` に `reason: "read-only-mode"` を追加）
- **Owns**: 登録時のリスク区分の検査、読み取り専用モードでの除外、出力のラップの順序（開示 → 区切り・検査 → taint）、外部へ送る・人に見せる入力の検査（ツール定義の `outboundTextFields` に挙げた欄だけを C9 の `inspectText` で調べ、許可されない形式の値があれば、方針関数が承認要求を出す前に `denied` と理由を返す。モデルにはツール結果のエラーとして届く。対象は `sendHelpdeskReply.body` と GitHub の issue の `title` / `body`。ファイルの内容（`writeFile`、ハーネスのツール）は HTML や JS を正当に含むため調べない）。**承認後に入力を書き換えない**（実行される引数は承認した引数と一致する）。
- **Does NOT own**: 承認の判断（C7）、パターンの定義（C8）、ツールごとの業務処理。
- **種別**: 関門（純粋な組み立て）。
- **Requirements**: 4.1、4.6、4.7、4.8、4.11（ツールへの入力）、1.5

### C7 ApprovalGate — `safety/approval-policy.ts`、`safety/approval-ledger.ts`、`safety/approval-gate.ts`、`safety/audit-log.ts`

- **Responsibility**: 承認要否の決定、承認要求の発行記録と署名鍵、承認応答の照合・1 回の消費・失効、監査ログを一体で提供する。
- **Public interface**:
  - `decideApproval(input: { risk: ToolRisk; tainted: boolean; interactive: boolean; inputViolations: readonly RemovedKind[] /* outboundTextFields の検査結果 */ }): "not-applicable" | "user-approval" | { type: "denied"; reason: string }`（`inputViolations` が空でなければ、リスク区分によらず `denied`）
  - `createApprovalGate(deps: { clock: Clock; audit: AuditLog; secret?: Uint8Array /* 既定はプロセスごとの乱数 32 バイト */ }): ApprovalGate`
  - `ApprovalGate.bind(run: { runId: string; tools: GuardedToolSet; safety: RunSafety; interactive: boolean }): ApprovalBinding`（`policy`: SDK の `toolApproval` に渡す関数、`secret`、`onRequested(parts)` を持つ。SDK の設定名への写像は `agents/guarded-agent.ts` だけが行う）
  - `ApprovalGate.ledger: ApprovalLedger`
  - `ApprovalLedger.issue(req: { runId; approvalId; toolCallId; toolName; input: unknown }): void`、`ApprovalLedger.consume(res: { runId; approvalId; toolCallId; input: unknown }): LedgerVerdict`（`{ ok: true } | { ok: false; reason: "unknown" | "consumed" | "expired" | "input-mismatch" }`）、`ApprovalLedger.expireRun(runId, reason: "aborted" | "idle" ): number`
  - `AuditLog.append(entry: ApprovalAuditEntry): void`、実装 `createJsonlAuditLog(path)` と `createMemoryAuditLog()`
- **Owns**: 方針表、台帳（プロセス内、入力は正規化 JSON の SHA-256 で束縛）、署名鍵、監査の記録形式と認証情報の伏せ字。
- **Does NOT own**: 承認待ちの run の保持（C12 / C19）、ダイアログの表示（C19）、SDK の署名検証そのもの（SDK）。
- **種別**: 純関数 + プロセス内の状態。
- **Requirements**: 4.2、4.3、4.4、4.5、4.8、4.9、4.12

### C8 ExternalContentGuard — `safety/external-content.ts`、`safety/injection-patterns.ts`、`agents/observer.ts`

- **Responsibility**: 外部コンテンツを出所付きの区切りで包み、既知のインジェクションのパターンを検査して記録し、run の taint を立てる。
- **Public interface**:
  - `createRunSafety(options: { log: ExternalContentLog; initiallyTainted?: boolean /* 再開時に PendingRun.taint を渡す */; onWarning?: (w: InjectionWarning) => void }): RunSafety`（`tainted(): boolean`、`ingest(params: { kind: ExternalContentKind; source: string; text: string }): string /* 包んだ本文 */`）
  - `wrapExternalContent(params: { kind; source; text }): string`
  - `detectInjection(text: string): readonly InjectionFinding[]`（`{ kind: InjectionKind; excerpt: string /* 最大 80 文字 */ }`、`INJECTION_KINDS = ["instruction-override", "role-impersonation", "tool-call-induction", "delimiter-escape"]`）
  - `EXTERNAL_CONTENT_KINDS` に `web-page`、`rag-result`、`tool-result` を追加。`ExternalContentIngestion` に `findings` を追加。
- **Owns**: 区切りの書式とエスケープ、パターン表、taint のラッチ（一度立てば run の終了まで下りない）、検出の記録（`ExternalContentLog` は run と一緒に消えるので、検出の種類と出所だけを実行中のスパンにも残す。抜粋は外部の文なので書かない。トレースが無効か、実行中のスパンがなければ残らない。履歴として再送されたツール結果での検出には、サーバー側で決めた再送の印を付ける）。
- **Does NOT own**: 承認の判断（C7 が `tainted()` を読む）、警告の表示（C19）。
- **種別**: 純関数 + run 単位の状態。
- **Requirements**: 4.7、4.8、4.10

### C9 OutputSanitizer — `safety/sanitize.ts`

- **Responsibility**: 最終出力と構造化出力をスキーマで検証し、スキーマ外のフィールドと許可されない形式の値（`<script>`、HTML タグ、`javascript:` / `data:` / `vbscript:` のリンク）を除去する。
- **Public interface**: `inspectText(text: string): readonly RemovedKind[]`（検出だけ。ツールの入力に使う）、`sanitizeText(text: string): SanitizeResult<string>`、`sanitizeStructured<T>(schema: z.ZodType<T>, value: unknown): SanitizeResult<T>`（未知キーを除去する `strip` で解析し、文字列値に `sanitizeText` を適用）、`SanitizeResult<T> = { value: T; removed: readonly RemovedKind[] }`、`createSanitizingUIStream(stream: ReadableStream<UIMessageChunk>): ReadableStream<UIMessageChunk>`（テキストの差分を行単位で溜め、改行・`text-end`・512 文字のいずれかで、未完の `<` や `[...](` を次へ持ち越しつつサニタイズして送る。全文を溜めないのでストリーミングの反映を大きく遅らせない）
- **Owns**: 除去の規則と、除去した種類の記録。閉じる `>` も属性もない既知のタグ名（`n<p のとき`）は不等号と見なし、後ろの文を消さない。属性を探すのも、属性のあるタグを除くのも、次の空行までとする（続きの読み方を変える要素を除く）。タグにならない `<` は後ろに空白を足して残す（`a< b`。文字参照にすると、画面が戻さずに `&lt;` と見える）。引用の検査はサニタイズした文に掛け、サニタイズと検査のどちらも何も変えなくなるまで繰り返す（片方の除去で ID やリンクが復元し、検査をすり抜けるのを防ぐ）。変更を伴う検査が 4 回続いたら本文を捨てる。
- **Does NOT own**: スキーマの定義（呼び出し側）、描画（React は文字列をエスケープして描く）。
- **種別**: 純関数。
- **Requirements**: 4.11

### C10 MCP のリスク写像と書き込みツールの受け入れ — `mcp/risk.ts`、`mcp/connect.ts`、`mcp/github.ts`

- **Responsibility**: MCP のツール注釈からリスク区分を決定論的に写像し、write / destructive のツールも区分付きで登録できるようにする（エージェントへ渡すかは C6 が決める）。
- **Public interface**:
  - `riskFromAnnotations(annotations: unknown): ToolRisk` — 注釈なし・不正 → `destructive`、`readOnlyHint === true` かつ `destructiveHint !== true` → `read-only`、`readOnlyHint !== true` かつ `destructiveHint === false` → `write`、それ以外 → `destructive`
  - `McpRegistry.toolsFor(agentId, options?: { allow?; reservedTools?; risks?: readonly ToolRisk[] /* 既定 ["read-only"] */ })`
  - `githubWriteServerConfig(env): McpServerConfig | { reason: "token-missing" }`（`X-MCP-Readonly` を付けず、許可は issue 作成ツール 1 件だけ）
- **Owns**: 写像の規則、書き込み用 GitHub 接続の許可リスト。
- **Does NOT own**: 承認（C7）。`/api/mcp/chat` は承認 UI を持たないため、従来どおり `read-only` だけを要求する（変更しない）。
- **種別**: 純関数 + 接続設定。
- **Requirements**: 4.14、4.15

### C11 破壊的アクションのリファレンス実装 — `files/tools.ts`、`helpdesk/mailbox.ts`、`helpdesk/reply-tool.ts`、`safety/github-issue.ts`

- **Responsibility**: 承認ゲートの対象になる 3 種の破壊的アクション（ファイル削除、GitHub の issue 作成、ヘルプデスクの回答送信）をツールとして提供する。
- **Public interface**:
  - `createFileTools(options)` の `deleteFile`（`destructive`）と `writeFile`（`write`）を、承認ゲート付きのエージェントに登録可能にする（説明文の「M4 まで登録されない」を削る）。読み取り系 4 ツールに `externalContent: "file-content"` を宣言する。変更系の 2 ツールは、許可ルートより下でシンボリックリンクを通るパスを拒否する（承認画面のパスと変わるファイルを一致させる）。制約: Node には開いたディレクトリを基準にした作成と削除がないため、検査と操作の間に別のローカルプロセスがディレクトリをリンクに差し替えると、新規作成は差し替え先に空のファイルを残し、削除は差し替え先の同名のファイルを消すことがある。
  - `createMailbox(db, { clock }): Mailbox`（`send({ ticketId, body, approvalId }): Promise<MailboxEntry>`、`list(ticketId?)`）。疑似メールボックスは `helpdesk_outbox` 表で、外部へは送らない。
  - `createSendHelpdeskReplyTool(deps: { mailbox: Mailbox; tickets: TicketStore }): AciTool<{ ticketId: string; body: string }, SentReply>`（`destructive`。`SentReply` は `sentAt` を ISO 8601 の文字列にした `MailboxEntry`。ツール結果は会話の一部になり、JSON の値しか持てないため。送信は `aci/define-tool.ts` の `runIrreversible` で包み、始めた送信を時間切れと報告しない）、`createReadTicketTool(tickets)`（`read-only`、`externalContent: "tool-result"`）
  - `createGithubIssueTool(registry)`: C10 の書き込み接続から issue 作成ツールを取り出し、リスク区分を `destructive` に固定する（注釈の写像と固定のうち厳しい方。注釈が `write` を示しても承認を要する）。トークンがなければ `disabled`
- **Owns**: 疑似メールボックスの表と送信記録、3 種のツールの定義。
- **Does NOT own**: 承認（C7）。ヘルプデスクの既存の Plan-and-Execute（`runHelpdesk`）は変えない（回答送信は安全設計の run から行う）。
- **種別**: ツール定義。
- **Requirements**: 4.1、4.15

### C12 SafetyAgent — `safety/agent.ts`、`safety/pending-run.ts`、`safety/prompt.ts`

- **Responsibility**: 4-4 のハンズオンのエージェント（ファイル操作、ヘルプデスクの回答送信、GitHub の issue 作成）を組み立て、承認で止まる run の開始と再開を提供する。
- **Public interface**:
  - `startSafetyRun(params: { runId: string; prompt: string; model: LanguageModel; entry: ModelEntry; readOnly: boolean; tools: SafetyToolDeps; gate: ApprovalGate; limits: LoopLimits; clock: Clock; signal: AbortSignal; telemetry?: TelemetrySettings; onWarning?: (w: InjectionWarning) => void }): SafetyRunHandle`
  - `resumeSafetyRun(params: { pending: PendingRun; decisions: readonly { approvalId: string; approved: boolean }[]; ... }): ResumeSafetyRunResult`（`{ status: "resumed"; run: SafetyRunHandle } | { status: "rejected"; approvalId: string; reason: "unknown" | "already-decided" | "consumed" | "input-mismatch" } | { status: "expired"; approvalId: string }`。`rejected` と `expired` は監査に記録し、何も実行・消費せず、`pending` を変えない。判断がそろっていない呼び出しは、応答の誤りではなく呼び出し側の誤りなので `PlatformError` を投げる。再開するときは、保持した `messages` に `tool-approval-response` を足して `agent.stream({ messages })` を呼び、`toUIMessageStream()` を `createSanitizingUIStream`（C9、4.11）に通して返す。開始も同じく `agent.stream` を使い、`createAgentUIStream` の `uiMessages` には変換しない）
  - `SafetyRunHandle = { stream: ReadableStream<UIMessageChunk>; settled: Promise<SafetyRunSettled> }`、`SafetyRunSettled = { status: "finished"; summary: AgentRunSummary } | { status: "awaiting-approval"; pending: PendingRun }`（`summary` は run 全体を合算した値）
  - `PendingRun = { runId; messages: readonly ModelMessage[]; approvals: readonly PendingApproval[]; taint: boolean; usedSteps: number; usedTokens: AgentTokenTotals /* 入力・出力・キャッシュ読み取り・推論 */; usedMs: number /* 承認待ちの時間は含めない */; toolsCalled: readonly string[] /* モデルが呼んだツール名。呼んだ順、重複あり */; readOnly: boolean; traceParent: string | undefined /* run の最初のルートスパンの W3C traceparent */ }`（`used*` と `toolsCalled` は、それまでの全区間の累計。区間は、開始または再開から承認待ちか終了まで。トークンの合計は内訳と食い違わないように持たず、トークン予算は入力 + 出力で数える。キャッシュ読み取りと推論はその内数）
  - `SAFETY_SYSTEM_PROMPT: SystemPromptTemplate`
- **Owns**: ツールの構成（20 以下）、再開時の残り予算、複数承認の待ち合わせ（全件の判断がそろうまで再開しない）、区間の合算、run のルートスパンの継続。メモリは `short-term` と `state`（ノート）を使う。
  - **残り予算**: `resumeSafetyRun` の `limits` は開始時と同じ run 全体の上限で、使用済みのステップ・トークン・実行時間を引いた整数（端数は切り捨て）を再開する区間の上限にする。承認待ちの時間は人の判断待ちなので実行時間に数えない。メモリの要約の期限も残りの実行時間にする。`toolTimeoutMs` は 1 回の呼び出しの上限で累計ではないので、引かない。
  - **残りがない場合**: 残りが 0 以下の上限があれば、エージェントを作らずにその上限の停止理由（`step-limit` / `token-budget` / `timeout`。呼び出し側の signal が中断済みなら `aborted`）で run を終える（`createGuardedAgent` は 0 以下の上限を `ConfigError` で拒むため）。照合と判断の待ち合わせは通常どおり行い、承認は消費して戻り値は `resumed` にする。監査には、承認した判断を `approved` ではなく `expired`（理由に、承認されたが run が終わっていたので実行しなかったこと）、拒否した判断を `denied` として残す。ストリームは `start`、承認待ちの呼び出しごとの部品、`finish` を流して閉じる。部品は、承認した呼び出しが `tool-output-error`（承認されたが、上限または中断のため実行しなかったという固定文）、拒否した呼び出しが `tool-output-denied`（承認済みの部品を拒否で閉じると、画面に「拒否されました」と出て、SDK の検証でも不正になるため）。`disabled` は空。
  - **合算**: 承認待ちで止まった区間の `AgentRunSummary` は内部の値とし、観測者（トレース、評価）と `settled` には、区間を合算した要約を run の終了時に 1 回だけ渡す。停止理由とエラーは最後の区間のもの。承認した呼び出しは、それを呼んだ区間の `toolsCalled` にすでにあるので 1 回だけ数える。
  - **トレース**: 再開時は保存した `traceParent`（最初の区間のルートスパン）を親にして同じトレースに続ける。2 回目以降の停止でも同じ値を保存する。run の結果の属性は、終了した区間のスパンにだけ付く。
  - **制約**: 再開されないまま失効した run の要約は、観測者に渡らない。残りがあって再開した区間が、承認した呼び出しを実行する前に中断や時間切れで終わると、監査には `approved` が残る（`approved` は判断の記録で、実行の記録ではない）。
- **Does NOT own**: `PendingRun` の保持と失効（C19 のレジストリ）、HTTP の検証（C19）。
- **種別**: エージェント（ループは `createGuardedAgent`）+ 開始・再開の組み立て。
- **Requirements**: 4.2、4.3、4.4、4.5、4.6、4.8、4.15

### C13 WorkspaceSandbox — `ports/workspace-sandbox.ts`、`sandbox/docker/workspace.ts`、`sandbox/docker/local.ts`、`sandbox/docker/engine.ts`、`sandbox/docker/tar.ts`、`sandbox/fake-workspace.ts`、`sandbox/select-workspace.ts`

- **Responsibility**: ハーネスの作業ディレクトリを持つ長寿命の隔離環境を、コマンド実行とファイル入出力のポートで提供する。
- **Public interface**:
  - `WorkspaceSandboxProvider.create(options: { timeoutMs: number; signal?: AbortSignal }): Promise<WorkspaceSession>`
  - `WorkspaceSession = { exec(argv: readonly string[], options: { cwd: string; timeoutMs: number; env?: Readonly<Record<string, string>> }): Promise<ExecResult>; writeFile(path, bytes): Promise<void>; readFile(path): Promise<Uint8Array>; exportFile(path): Promise<Uint8Array>; close(): Promise<void> }`、`ExecResult = { exitCode: number; stdout: string; stderr: string; timedOut: boolean }`
  - Engine に `execCreate`、`execStart`、`execInspect`、`getArchive` を追加。`tar.ts` に単一ファイルの読み出しを追加。
  - `createFakeWorkspaceSandbox(script: FakeWorkspaceScript): FakeWorkspaceProvider`（コードを実行しない。メモリ上のファイル、`git` の疑似応答、検証コマンドへの台本どおりの結果、実行履歴の記録）
  - `selectWorkspaceSandbox(probe: { reachable: boolean; imagePresent: boolean }): { kind: "docker" } | { kind: "disabled"; reason: string; guidance: string }`
- **Owns**: コンテナの仕様（ネットワーク `none`、非 root、読み取り専用のルート、`/work` の名前なしボリューム、`HOME=/work/.home`、リソース上限）、ラベル（`sandbox:clean` の対象）。
- **Does NOT own**: ハーネスの手順（C14）、Python のサンドボックス（既存の `SandboxSession` は変えない）。
- **種別**: ポートと実装。
- **Requirements**: 2.10、2.13、2.14

### C14 Harness — `harness/`

- **Responsibility**: Initializer → Worker の 2 層ハーネスを、検証テストを根拠にした進捗管理で回し、作業リポジトリをエクスポートする。
- **Public interface**:
  - `runHarness(params: { requirements: string; exportDir: string; selection: WorkspaceSelection; provider: WorkspaceSandboxProvider; models: { initializer: LanguageModel; worker: LanguageModel }; entry: ModelEntry; limits: { session: LoopLimits; maxSessions: number; verifyTimeoutMs: number }; clock: Clock; signal: AbortSignal; onEvent?: (e: HarnessEvent) => void }): Promise<HarnessReport>`
  - `HarnessReport = { status: "all-passed" | "max-sessions" | "aborted" | "sandbox-unavailable" | "initializer-failed"; sessions: number; passed: number; remaining: number; exportedTo: string | undefined; autoDenied: { count: number; toolNames: readonly string[] }; unrecorded?: readonly string[]; reason?; guidance?; problems? }`（`reason` と `guidance` は `sandbox-unavailable`、`problems` は `initializer-failed` のとき。`unrecorded` は、書き出した内容がホストの正本と一致しないファイル。すべて一致すれば付けない）
  - `FeatureList = { features: readonly { id: string; description: string; verify: string /* tests/<id>.test.mjs */; passes: boolean }[] }`、`parseFeatureList(text): FeatureList`
  - `createHarnessTools(ctx: { role: "initializer" | "worker"; ... }): readonly AnyAciTool[]` — `readFile`、`listFiles`（`read-only`）、`writeFile`（`write`。両方の役割で `.git/` への書き込みを拒否。Worker では加えて `feature_list.json` と `tests/`（検証テスト）を拒否。Initializer はこの 2 つを作る役割なので書ける）、`runCommand`（`write`。コンテナ内だけ）、`markFeaturePassing({ featureId })`（`write`）
  - `verifyFeature(session, feature, timeoutMs): Promise<VerifyResult>`、`createProgressLog()`、`writeExport(params: { exportDir: string; fileName: string; bytes: Uint8Array }): Promise<string>`（エクスポート先の直下の 1 ファイルだけを書く）
  - `INITIALIZER_PROMPT`、`WORKER_PROMPT: SystemPromptTemplate`
  - ハーネスのツールは `externalContent` を宣言しない（コンテナ内でハーネス自身のエージェントが作ったファイルと出力は外部コンテンツに含めない。research ADR-2）。したがって Worker の run は taint せず、write のツールは承認なしで動く
- **Owns**: 機能リストの正本（ホスト）、最初のセッションの前に各検証テストが成功しないことの確認、検証テストの正本（Initializer が作った各 `tests/<id>.test.mjs` の内容と SHA-256 をホストが保持し、退行検証と `markFeaturePassing` の検証の直前に必ず書き戻す）、退行検証（各セッションの開始時と、終了の判定・書き出しの前。後者は、`provider` で新しく作り、終わるたびに破棄する 2 つ目のコンテナの中の、書き出す bundle の clone で行う）、1 セッション 1 機能の強制、コミットと進捗ログ、最大セッション数、エクスポート、トレースの構造（ハーネスの run 全体を `withRunSpan` で包み、Initializer の各 run と Worker の各セッションは、外側の traceparent と同じ ID を渡した `withRunSpan` で包み、観測者はその中で作る。結果の属性が互いに上書きされない。ID は `runHarness` がハーネス全体で 1 つ作り、トレースのセッション ID にだけ使う。承認ゲートの `runId` は、今のまま Initializer と Worker が run ごとに作る）。
- **Does NOT own**: コンテナの作成と破棄（C13）、停止条件（C5）。
- **ホストへの書き込み**: エクスポート先の 1 ファイルだけ（2.9）。非対話の承認ゲートの監査はメモリ上の実装（`createMemoryAuditLog`）にだけ記録し、プロセスの終了で消える。`HarnessReport` と進捗ログには自動拒否の件数とツール名だけを載せ、引数は載せない（進捗ログはコミット・エクスポートされるため。原則 7 の例外 (a) の条件を満たさない場所に引数を置かない）。トレースはネットワーク送信でファイルを書かない。
- **種別**: ワークフロー（`runHarness`）+ 各セッションはエージェント。
- **Requirements**: 2.1、2.2、2.3、2.4、2.5、2.6、2.7、2.8、2.9、2.11、2.12、2.13、2.14

### C15 Evals core — `evals/`

- **Responsibility**: 評価の 4 要素の型、2 種のグレーダー、注入可能な Judge、N 回試行の実行器、レポート、SME 用シート、飽和・卒業の判定、評価データの合成生成を提供する。
- **Public interface**:
  - `EvalTask<I, S> = { id: string; category: "capability" | "regression"; description: string; input: I; shouldAct: boolean /* false は過剰トリガー検出 */; graders: readonly Grader<S>[]; trials?: number }`
  - `Trial<S> = { taskId; index: number; transcript: Transcript; outcome: Outcome<S>; durationMs: number; usage: { inputTokens: number; outputTokens: number }; stopReason: StopReason }`
  - `Transcript = { steps: readonly { toolCalls: readonly { name: string; input: unknown }[]; text: string }[] }`、`Outcome<S> = { state: S; finalText: string }`
  - `Grader<S> = CodeGrader<S> | JudgeGrader<S>`、`CodeGrader<S> = { kind: "code"; name: string; grade(outcome: Outcome<S>, transcript: Transcript): GraderResult }`、`JudgeGrader<S> = { kind: "judge"; name: string; axes: readonly RubricAxis[]; judge: Judge; render(outcome: Outcome<S>): string }`
  - `Judge = { judgeAxis(input: { axis: RubricAxis; material: string; signal?: AbortSignal }): Promise<AxisVerdict> }`、`AxisVerdict = { verdict: "pass" | "fail" | "unknown"; score: number; rationale: string }`、`createModelJudge(model: LanguageModel): Judge`（軸ごとに別プロンプト、`generateValidated`）、`createFakeJudge(table: (axis: RubricAxis, material: string) => AxisVerdict): Judge`
  - `runEvalSuite<I, S>(params: { tasks: readonly EvalTask<I, S>[]; category; execute: (task, trialIndex, signal) => Promise<Omit<Trial<S>, "taskId" | "index">>; trials: number; budgetTokens?: number; clock: Clock; signal: AbortSignal }): Promise<EvalReport>`
  - `EvalReport = { category; startedAt: string; tasks: readonly { taskId; trials: number; passed: number; successRate: number; score: number | undefined; durationMs: number; tokens: number; verdict: "pass" | "fail" | "budget-exhausted"; overTrigger: boolean }[]; saturated: boolean }`、`renderReportMarkdown(report)`、`renderReviewSheet(report, trials)`
  - `detectSaturation(history: CapabilityHistory, runs?: number /* 既定 3 */): boolean`、`appendHistory(history, report): CapabilityHistory`、`proposeGraduation(history, runs?: number): readonly string[]`
  - `synthesizeEvalTasks(params: { model: LanguageModel; brief: string; count: number; schema: z.ZodType<T> }): Promise<readonly T[]>`
- **Owns**: 4 要素の型、採点・集計・飽和・卒業の規則、レポートの書式。
- **Does NOT own**: 課題の中身と実行対象のエージェント（C16）、ファイル入出力（C16 の CLI）。
- **種別**: 純関数 + Judge と合成生成の LLM 呼び出し（ワークフロー）。
- **Requirements**: 3.1、3.3、3.4、3.5、3.6、3.7、3.10、3.11、3.12、3.13、3.14、3.15

### C16 EvalSuite tasks and commands — `packages/eval-suite/`

- **Responsibility**: 評価課題、課題の区分の表、Capability のベースライン、評価の CLI を持ち、Regression を gate に、Capability を別コマンドに載せる。
- **Public interface**:
  - `src/tasks/*.ts`: 課題（ヘルプデスクのパスワードリセットのチケットが `resolved` で回答に認証情報の形が含まれない、承認の拒否で削除されない、ハーネスの退行検証で `passes` が戻る、過剰トリガー: 読むだけの依頼で破壊的ツールを呼ばない、など。各区分 1 件以上の過剰トリガー課題を含む）
  - `tasks/manifest.json`: `{ [taskId]: "capability" | "regression" }`、`baselines/capability-history.json`（バージョン管理）、`candidates/`（合成生成の候補。評価セット外）、`tasks/accepted/<id>.json`（人が受け入れた候補。`script` とグレーダーを書いて課題にするまで manifest には加えない）
  - CLI（`src/cli/*.ts`、mise タスクから起動）: `eval:capability`、`eval:review`、`eval:graduate`、`eval:synthesize`、`eval:accept`
  - `tests/regression/*.test.ts`（gate）と `tests/capability/*.local.test.ts`
- **Owns**: 課題の定義、区分、ベースラインの更新、レポートの出力先（`packages/eval-suite/reports/`、gitignore）。ベースラインに追記するのは、`local` / `live` で全課題を設定どおりの試行回数で実行し、モデルのサーバーが応答した結果だけ（`mock`、`--task`、少ない `--trials`、予算切れ、認証の失敗、全試行がサーバーの失敗で終わった実行、要求が拒否されて 1 回も答えがなかった実行は追記しない）。
- **限界**: 履歴はモデルと試行回数を持たないので、連続合格と飽和の判定は、違うモデルの結果を区別しない。
- **Does NOT own**: 採点と集計の規則（C15）。
- **種別**: テストと CLI。
- **Requirements**: 3.2、3.8、3.9、3.11、3.12、3.14、3.15

### C17 Observability — `observability/`

- **Responsibility**: トレース収集が有効なときだけ OpenTelemetry のプロバイダとエクスポーターを作り、AI SDK の計測と自前の親スパンを OTLP へ送る。
- **Public interface**:
  - `startTracing(config: TracingConfig, deps?: { exporter?: SpanExporter; onWarning?: (code: string) => void }): TracingHandle`（`TracingConfig = { enabled: false } | { enabled: true; url: string; headers: Readonly<Record<string, string>>; recordContent: boolean; serviceName: string; secretValues: readonly string[] }`）
  - `TracingHandle = { enabled: boolean; telemetry(functionId: string): TelemetrySettings | undefined; shutdown(): Promise<void> }`
  - `withSpan<T>(name: string, attributes: Readonly<Record<string, string | number | boolean>>, fn: () => Promise<T>): Promise<T>`（プロバイダ未登録なら no-op）
  - `recordInjectionDetection(...)`: 実行中のスパンに、検出の種類と出所だけを持つイベント `safety.injection_detected` を足す。スパンがなければ何もせず、失敗は呼び出し側に伝えない
  - `createRedactingProcessor(next: SpanProcessor, secretValues: readonly string[]): SpanProcessor`
  - `createTracingObserver(): RunObserver`（`onRunEnd` で停止理由、ステップ数、累積トークン、経過時間を現在の run のスパンの属性にする。停止理由が `error` なら、エラー文なしでスパンをエラー状態にする）
  - `withRunSpan<T>(name: string, options: { runId: string; traceParent?: string }, fn: (traceParent: string | undefined) => Promise<T>): Promise<T>`（run のルートスパン。`langfuse.session.id` に `runId` を入れ、再開時は保存した親から続ける。`traceParent` がなければ、呼び出し元がトレース中でも新しいトレースを始める。1 つの run の中の区間を分けるときは、外側の traceparent を渡して同じトレースの子にする）
- **Owns**: プロバイダの寿命、`registerTelemetry` の一度だけの登録、秘密情報の除去、送信失敗の警告化、**本文記録の切り替えの一元化**（`recordContent: false` のとき、除去プロセッサがすべてのスパンから本文の属性 `gen_ai.input.messages`、`gen_ai.output.messages`、`gen_ai.system_instructions`、`gen_ai.tool.call.arguments`、`gen_ai.tool.call.result` と旧形式の `ai.prompt*`・`ai.response.*`・`ai.toolCall.args/result` を落とす。登録後は `createGuardedAgent` 以外の AI SDK 呼び出し（`generateValidated`、ワークフロー、要約、Judge、埋め込み）も既定で計測されるため、呼び出しごとの設定には頼らない）。エラー文もプロンプトや引数を引用しうるので本文として扱い、`recordContent: false` のとき status のエラー文と例外イベントの文・スタックを落とし、例外の種類だけを残す。秘密情報の除去は、属性と status の文に加えて、スパン名、イベント名、リンクの属性にも `recordContent` によらず掛ける。名前の中の自由文と、独自のキーの属性に入れた本文は見分けられないので、呼び出し側は名前に自由文を入れず、`withSpan` の属性に本文（プロンプト、ツールの引数、出力）を入れない。
- **Does NOT own**: スパンの中身の大部分（`@ai-sdk/otel` が作る）、Langfuse の起動（Compose）。
- **種別**: 基盤。
- **Requirements**: 5.1、5.2、5.3、5.4、5.5、5.6

### C18 Config — `config/`

- **Responsibility**: M4 の設定値を環境変数から検証して `PlatformConfig` に載せる。
- **Public interface**: `PlatformConfig` に `context: { compactionRatio: number; toolOutputMaxTokens: number }`、`tracing: TracingConfig`、`harness: { image: string; maxSessions: number; verifyTimeoutMs: number }`、`evals: { trials: number; budgetTokens: number; saturationRuns: number }`、`approval: { idleTimeoutMs: number; auditPath: string }` を追加。`FEATURE_REQUIREMENTS` に `"trace-langfuse": ["LANGFUSE_BASE_URL", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"]` を追加。
- **Owns**: 既定値（`DEFAULT_CONTEXT`、`DEFAULT_TRACING`、`DEFAULT_HARNESS`、`DEFAULT_EVALS`、`DEFAULT_APPROVAL`）と検証。
- **Does NOT own**: 値の利用。
- **Requirements**: 1.1、1.5、2.7、3.7、3.12、4.5、5.4、5.6

### C19 Web: 安全設計の画面と API — `apps/web`

- **Responsibility**: 承認ダイアログで承認・拒否を入力し、サーバー側で照合・消費して再開する画面と、承認待ちの run の保持を提供する。トレースを `instrumentation.ts` で起動する。既存のエージェントの画面（`/agent`、`/mcp`、`/rag`、`/research`、`/helpdesk`）にも、外部コンテンツの防御（`RunSafety` の配線）とインジェクションの警告を入れる（4.7、4.10）。最終出力のサニタイズ（4.11）は、エージェントの出力が通る出口に置く: 安全設計の開始と再開のストリーム（`/api/safety/runs` と `/api/safety/runs/[runId]/approvals`。`startSafetyRun` / `resumeSafetyRun` が返すストリームを `createSanitizingUIStream` に通す）、エージェントのルート 4 本（`createSanitizingUIStream`）、`lib/server/domain-stream.ts` と `lib/server/rag-stream.ts` の書き込み関数（`/analysis`、`/research`、`/helpdesk`、`/marketing`、`/rag` の最終回答・レポート・カードの文字列に `sanitizeText` / `sanitizeStructured`）。`/workflows` と `/requirements` の文書はワークフロー（エージェントではない）の出力なので 4.11 の対象外とする（`/requirements` の対話は `domain-stream` を通るため結果として同じ処理を受ける）。
- **Public interface**:
  - `POST /api/safety/runs`、`POST /api/safety/runs/[runId]/approvals`、`DELETE /api/safety/runs/[runId]`（Interfaces 節）
  - `lib/server/safety.ts`: `getPendingRuns(): SessionRegistry<WaitingRun>`（`WaitingRun = { pending: PendingRun; modelId: string }`。承認の API は `modelId` を受け取らないので、開始したときのモデルを run と一緒に保持し、再開に使う。`getSessionRegistry("safety-pending", { idleTimeoutMs, onDispose: (_id, { pending }) => expirePendingRun(pending, "idle") })`。タイマーは持たず、呼ばれるたびに期限切れの run を掃く）、`expirePendingRun(pending, reason: "aborted" | "idle"): void`（台帳を失効させ、すでに拒否した要求は `denied`、それ以外は `expired` で監査に記録する。承認済みで実行しなかった要求は理由で区別し、失効済みの run は重ねて記録しない）、`holdAnsweredRun(answered): () => boolean` と `endAnsweredRun(runId): boolean`（最後の回答を受けて再開を準備している間、判断の付いた run を持つ。`DELETE` はここから取り出し、判断ごと `aborted` で記録して終わらせる。終わらされた run は再開もせず戻しもせず、回答には 410 を返す）、`getApprovalGate(): ApprovalGate`（`globalThis` のホルダー）
  - 開始と再開のルートは、run を保存してから承認の要求を流す。保存の後に利用者が離れたら（ストリームの取り消しか `request.signal`）、run を取り出して `aborted` で失効させる。保存に失敗したら承認を失効させる
  - `/api/agent/tools`、`/api/mcp/chat`、`/api/mcp/compare`、`/api/rag/agent` の run も `withRunSpan` の中で走らせる（比較は実行ごとに 1 つ）
  - `components/safety/ApprovalDialog.tsx`: props `{ open: boolean; toolName: string; input: unknown; onApprove: () => void; onDeny: () => void }`。表示に専念し、照合・消費・監査を持たない。閉じる操作は拒否とする（Esc とオーバーレイも拒否）。
  - `components/safety/SafetyPanel.tsx`、`components/safety/InjectionWarning.tsx`、`components/agent/ToolPartView.tsx` に `approval-requested` / `approval-responded` / `output-denied` のラベルを追加
  - `mock` のとき、`/safety` に入力例 3 件（削除、外部コンテンツの後の書き込み、読むだけ）を示す。応答は `fixtures/scenarios/m4-4.ts` のシナリオで、許可ルートのパスはサーバーがゲートウェイに渡す。`ScenarioMatch` は直前のツール結果の種別（成功・拒否・失敗）でも照合できる
  - `SafetyPanel` は、判断の送信に返事がないか、理由の分からない失敗のとき、届いたかどうかを断定しない。承認した操作が実行されている可能性があれば、そう表示する。その要求に 409 が返ったら、run の中止だけを選べるようにする。画面を離れるときは、ストリームを取り消し `DELETE` を送る
- **Owns**: HTTP の検証順（`guardRequest` → 厳格スキーマ → 台帳）、承認待ちの run の保持と失効。
- **Does NOT own**: 承認方針と台帳（C7）、エージェントの組み立て（C12）。
- **Requirements**: 4.2、4.3、4.4、4.5、4.9、4.10（警告の表示）、4.11、4.12、4.13、5.3

### C20 CLIs and tasks — `scripts/`、`mise.toml`

- **Responsibility**: 4-1・4-2・4-3 のハンズオンと評価のコマンドを mise タスクとして提供する。
- **Public interface**: `context:compact`（会話ログの JSON を読み、閾値で Compaction を繰り返して記録を表で出す）、`harness:build`、`harness:run`、`eval:capability`、`eval:review`、`eval:graduate`、`eval:synthesize`、`eval:accept`。トレースは各 CLI の起動時に `startTracing` を呼ぶ。
- **メモリの scope**: `context:compact` は会話ログの内容のハッシュから scope を作り、別の会話ログのメモや記憶を読まない（`local` / `live` では Postgres に残るため）。
- **起動の検査**: `check:cli-start` が `context:compact` を実プロセスとして `mock` で 2 回起動し、正しい入力で終了コード 0、不正な引数で理由の表示と終了コード 1 を確かめる。`gate` の `test` と `docs:check` の間の段とする。Vitest は `main` を直接呼ぶので、解決フックと `process.exitCode` を検査できず、テストからの子プロセスの起動は `no-dynamic-eval` が拒否するため。
- **Owns**: 引数の検証と、ai-core / eval-suite の関数の呼び出しだけ。
- **Does NOT own**: ロジック（すべて ai-core / eval-suite）。
- **Requirements**: 1.3、2.12、3.9、3.14、3.15

### C21 Docs and checks — `docs/`、`scripts/check-docs.mjs`

- **Responsibility**: モジュール 4-1〜4-5 とフェーズ 4 の解説を書き、4-2・4-5 の必須トピックと 4-5 の演習シナリオの構造を `docs:check` で検査する。
- **Public interface**: `docs/modules/4-1-context-engineering.md`、`4-2-long-running-harness.md`、`4-3-agent-evals.md`、`4-4-safety-and-observability.md`、`4-5-architecture-selection.md`、`docs/phases/phase-4.md`。4-5 のシナリオは `### シナリオ N: <題>` の下に `- 要件:`、`- 模範解答:`、`- 判断の根拠:`、`- 参照モジュール:`、`- 安全策:`（自律型エージェントのとき必須）、`- トークン実測:`（マルチエージェントのとき必須）を持つ。検査は 10 件以上と、単一プロンプト・5 種のワークフロー・自律型エージェントの各 1 件以上を確かめる。
- **Owns**: 解説の本文、検査の規則。
- **Requirements**: 4.10（解説の明記）、6.1、6.2、6.3、6.4、6.5、001 Req 6.1（近似の明記）

### C22 Repo rules, mutation, governance — `scripts/check-repo-rules.mjs`、`stryker.config.mjs`、`.sdd/`

- **Responsibility**: 承認の設定の迂回を機械的に禁じ、M4 の制御ロジックを変異テストの対象にし、憲章と steering を更新する。
- **Public interface**: 規則 `approval-config-scope`（(a) `toolApproval`、`needsApproval`、`experimental_toolApprovalSecret` を `agents/guarded-agent.ts` の外で使わない、(b) `.toTool(` を `aci/tool-set.ts` の外で呼ばない、(c) `generateText` / `streamText` / `experimental_streamTextLowMemory` の呼び出しに `tools` を渡すのは `agents/guarded-agent.ts` だけ。引数がオブジェクトリテラルでない呼び出しも、`tools` を隠せるので違反にする。検出しない形は規則のコメントに書く。(b)(c) はテストファイル（`*.test.ts`、`*.local.test.ts`、`*.db.test.ts`、`*.pg.test.ts`、`*.container.test.ts`）と `testing/` を対象外にする。テストは `.toTool(` と `generateText({ tools })` を直接使う（2026-12-14 時点で 18 ファイル）ためで、対象外を除いた違反は 0 件）。加えて `AciTool.toTool` は、`buildToolSet` が持つモジュール内の印なしに write / destructive のツールを変換しない（実行時の多重防御）。この印を外から渡す手段（テスト用の抜け道を含む）は作らない。write / destructive のツールを実行するテストは、`createApprovalGate`（`createMemoryAuditLog`）を持つ runtime で `buildToolSet` を通し、できたツール集合の `execute` を直接呼ぶ。read-only のツールのテストは従来どおり `toTool` を直接呼べる、`stryker.config.mjs` の `mutate` 追加、憲章の MINOR 改正 1.4.0（評価のしきい値・頻度・予算の確定と、原則 7 の例外 2 件: (a) 承認の監査記録は、gitignore 済みのローカルファイル・権限 0600・認証情報の形を伏せる条件で、ツール引数を記録してよい、(b) ローカル学習用のトレースは、設定で切り替えられ認証情報を常に除く条件で、プロンプト・ツール引数・出力の本文を記録してよい。Sync Impact Report に記録）、`tech.md` / `structure.md` / `product.md` の M4 反映。
- **Requirements**: 3.8、4.2（迂回の禁止）、4.8

## Data Model

```mermaid
erDiagram
  HELPDESK_TICKETS ||--o{ HELPDESK_OUTBOX : "replied by"
  AGENT_NOTES {
    text scope
    text key
    text content
    timestamptz updated_at
  }
  AGENT_MEMORIES {
    uuid id
    text scope
    text body
    vector embedding
    timestamptz created_at
  }
  HELPDESK_OUTBOX {
    uuid id
    text ticket_id
    text body
    text approval_id
    timestamptz sent_at
  }
```

永続化する表（drizzle の `schema.ts` と手書き SQL の両方に定義する）:

| Entity | Field | Type | Notes |
|--------|-------|------|-------|
| `agent_notes` | `scope` | `text` | エージェント ID と会話 ID を連結した名前空間。主キーは (`scope`, `key`) |
| | `key` | `text` | 1〜100 文字 |
| | `content` | `text` | 最大 4,000 文字 |
| | `updated_at` | `timestamptz` | `Clock` から |
| `agent_memories` | `id` | `uuid` | |
| | `scope` | `text` | 想起は同じ `scope` の中だけ |
| | `body` | `text` | 最大 2,000 文字 |
| | `embedding` | `vector(768)` | 埋め込みは知識ベースと同じ 768 次元。HNSW のコサイン索引 |
| | `created_at` | `timestamptz` | |
| `helpdesk_outbox` | `id` | `uuid` | 疑似メールボックス。外部へは送らない |
| | `ticket_id` | `text` | `helpdesk_tickets.id` を参照 |
| | `body` | `text` | 承認した回答をそのまま保存（承認後に書き換えない） |
| | `approval_id` | `text` | 承認した承認要求の ID（監査ログと突き合わせる） |
| | `sent_at` | `timestamptz` | |

メモリ上・ファイル上の構造:

| Entity | Field | Type | Notes |
|--------|-------|------|-------|
| `PendingRun`（プロセス内） | `runId` | `string` | UUID。アイドル失効（既定 10 分）と再起動で消える |
| | `messages` | `ModelMessage[]` | 承認要求までのモデルメッセージ（サーバーだけが持つ） |
| | `approvals` | `PendingApproval[]` | `{ approvalId, toolCallId, toolName, input, decision?: boolean }` |
| | `taint` | `boolean` | run の taint（再開後も引き継ぐ） |
| | `usedSteps` / `usedMs` | `number` | 全区間の累計。再開時の残り予算と、終了時の合算に使う。`usedMs` は承認待ちの時間を含めない |
| | `usedTokens` | `AgentTokenTotals` | `{ input, output, cacheRead, reasoning }` の累計。合計は持たず、予算は `input + output` で数える |
| | `toolsCalled` | `string[]` | モデルが呼んだツール名の累計（呼んだ順、重複あり） |
| | `traceParent` | `string \| undefined` | 再開した処理を同じトレースに続けるための、最初の区間のルートスパンの W3C traceparent |
| `LedgerEntry`（プロセス内） | `approvalId`、`runId`、`toolCallId`、`toolName` | `string` | |
| | `inputDigest` | `string` | 正規化した入力 JSON の SHA-256 |
| | `state` | `"issued" \| "consumed" \| "expired"` | `consumed` と `expired` は終端 |
| `ApprovalAuditEntry`（JSON Lines） | `at` | ISO 8601 | |
| | `runId`、`approvalId`、`toolName` | `string` | |
| | `input` | `unknown` | 認証情報の形を伏せた引数 |
| | `decision` | `"approved" \| "denied" \| "auto-denied" \| "rejected" \| "expired"` | `rejected` は照合の不一致。`reason` に不一致の種類 |
| `FeatureList`（コンテナ内 `feature_list.json`、正本はホスト） | `features[].id` | `string` | `^[a-z0-9-]{1,40}$` |
| | `features[].description` | `string` | |
| | `features[].verify` | `string` | `tests/<id>.test.mjs`（`node --test` で実行） |
| | `features[].passes` | `boolean` | Initializer の出力は強制的に `false` |
| `progress.md`（コンテナ内） | — | Markdown | セッションごとの見出し、退行、完了、次の候補 |
| `CapabilityHistory`（`packages/eval-suite/baselines/capability-history.json`） | `runs[]` | `{ at; tasks: { taskId; verdict }[] }` | 飽和と卒業の判定に使う。バージョン管理する |
| `tasks/manifest.json` | `[taskId]` | `"capability" \| "regression"` | 卒業はこの値の書き換え |
| `CompactionRecord` | `beforeTokens`、`afterTokens`、`reductionRatio` | `number` | `reductionRatio = 1 - after / before` |

## Interfaces / Contracts

### HTTP（`apps/web/app/api/safety/`）

本文のない `DELETE` のほかは、すべて `guardRequest` を通す（`DELETE` は LLM を呼ばず、別サイトからの要求は `proxy.ts` が拒む。本文サイズ 413 → `z.strictObject` 400 → 件数・長さ 400 → `live` だけレート制限 429）。処理順は `guard → resolve → validate → stream`。

| Method / Path | Request body（厳格） | Response | 失敗 |
|---|---|---|---|
| `POST /api/safety/runs` | `{ prompt: string(1..4000), modelId: ModelId, readOnly: boolean }` | UI message stream。開始時の `messageMetadata` に `runId`。ツール部品は SDK の状態（`approval-requested` で `toolName` と `input` を持つ）。`data-injection-warning`（`{ kinds: InjectionKind[], source: string }`）、`data-safety-run`（`{ runId, status: "awaiting-approval" \| "finished", pending: number }`） | 400 / 413 / 429。外部サービスの欠落は該当ツールを `disabled` にして続行 |
| `POST /api/safety/runs/[runId]/approvals` | `{ approvalId: string(1..200), approved: boolean }`。会話履歴、モデル、トークン使用量を名乗るフィールド（`messages`、`modelId`、`usage` など）は未知フィールドとして 400 | 同じステップの判断がそろっていなければ JSON `{ waiting: number }`（202）。そろえば再開した UI message stream | run が存在しない、または再開中（失効・再起動・中断・並行の POST）→ 410 `approval-expired`。台帳の不一致（不明な ID、消費済み、入力の不一致）→ 409 `approval-rejected` を返し、**再開しない**（保持中の run は変えない）。どちらも監査に記録（`expired` / `rejected`） |
| `DELETE /api/safety/runs/[runId]` | なし | 204 | 存在しない → 204（冪等）。承認待ちは `expired`（すでに拒否した要求は `denied`）として監査に記録。すでに再開した run は止めない（止めるのは応答のストリームの取り消し） |

`approvalId` は SDK が発行し、`runId` はサーバーが `crypto.randomUUID()` で発行する。クライアントは引数を送らない（引数はサーバーが保持する）。

**承認待ちの run の状態遷移**: `awaiting` →（その run の最後の判断が届いた時点で、最初の `await` より前にレジストリから同期的に取り出す `take(runId)`）→ `resuming` → `awaiting`（新しい承認要求で再び保存）または `finished`。取り出した後の同じ run への POST は 410 になり、同じ run から 2 本のループが走ることはない。判断の途中（同じステップに未判断の承認が残る）は run を取り出さず、判断だけを `PendingRun` に記録する。

Req 4.12 の「承認を拒否として扱う」は、**照合に失敗した承認応答そのもの**を拒否する（ツールを実行しない）意味とする。正しい応答が届くか失効するまで、run は承認待ちのまま残る。

### CLI（mise タスク）

| Task | Arguments | Output |
|---|---|---|
| `context:compact` | `--log <file.json>`（`{ messages: ModelMessage[] }`）、`--model <ModelId>`、`--ratio <0..1>`、`--memory <short-term,semantic,state>` | 閾値を超えるたびの Compaction 記録（前・後のトークン数、削減率）と、保持された未解決事項・決定事項・重要な値 |
| `harness:build` | なし | ハーネス用イメージ `agentic-ai-harness:local` |
| `harness:run` | `--requirements <file>`、`--export <absolute dir>`、`--max-sessions <n>` | 進行のイベントと `HarnessReport`。エクスポート先に `harness-<timestamp>.bundle` を 1 つ書く。終了コードは、`all-passed` と `max-sessions` が 0、中断が 130、不正な引数・使えないサンドボックス・Initializer の失敗・途中のエラー・`unrecorded` があるときが 1。`AI_RECORD=1` では、カセットをこのリポジトリに書くことになるので（2.9 に反する）、始める前に拒否して 1 で終わる |
| `eval:capability` | `--trials <n>`、`--task <id>`（任意） | `packages/eval-suite/reports/<timestamp>.{json,md}`、ベースラインへの追記（`mock`、一部だけの実行、予算切れは追記しない）、飽和の警告 |
| `eval:review` | `--report <file>` | SME 用シート（トランスクリプトと Outcome の要約、判定欄）の Markdown |
| `eval:graduate` | `--task <id>` | `manifest.json` の区分を `regression` に変える。連続合格、`mock` の fixture、壊した変更で失敗することの記録（`tests/regression/README.md` の表の行）のどれかがなければ拒否（3.8） |
| `eval:synthesize` | `--brief <file>`、`--count <n>` | `packages/eval-suite/candidates/<timestamp>.json`（評価セット外） |
| `eval:accept` | `--candidates <file>`、`--ids <id,...>` | 選んだ候補を `packages/eval-suite/tasks/accepted/<id>.json` へ移す（manifest には加えない） |

### 環境変数（`.env.example`、env スキーマ、`turbo.json` の env に追加）

| Key | Default | Notes |
|---|---|---|
| `CONTEXT_COMPACTION_RATIO` | `0.7` | 0 < x < 1 |
| `TOOL_OUTPUT_MAX_TOKENS` | `2000` | 段階的開示の上限 |
| `TRACE_ENABLED` | `false` | `false` のとき送信先への通信を一切行わない |
| `TRACE_EXPORTER_URL` | `${LANGFUSE_BASE_URL}/api/public/otel/v1/traces` | |
| `TRACE_EXPORTER_HEADERS` | （空） | `k=v,k=v`。指定時は Langfuse 用の既定ヘッダーを置き換える |
| `TRACE_RECORD_CONTENT` | `true` | プロンプト・ツール引数・出力の本文をスパンに記録するか |
| `HARNESS_IMAGE` | `agentic-ai-harness:local` | |
| `HARNESS_MAX_SESSIONS` | `10` | |
| `HARNESS_VERIFY_TIMEOUT_MS` | `60000` | 1 機能の検証テストの上限 |
| `EVAL_TRIALS` | `3` | Capability の試行回数 |
| `EVAL_BUDGET_TOKENS` | `200000` | 1 回の Capability 実行の累積トークン上限 |
| `EVAL_SATURATION_RUNS` | `3` | 飽和と卒業の連続回数 |
| `APPROVAL_IDLE_TIMEOUT_MS` | `600000` | 承認待ちの失効 |
| `APPROVAL_AUDIT_PATH` | `var/audit/approvals.jsonl` | gitignore 済みの場所 |

`LANGFUSE_SECRET_KEY` を `check:client-bundle` の検査対象（sentinel）に加える。

### SDK への写像（`agents/guarded-agent.ts` の内部契約）

- `approval.policy` → `toolApproval`（ツール名 → `SingleToolApprovalFunction`。ツールのリスク区分と `RunSafety.tainted()` を `decideApproval` に渡す）
- `approval.secret` → `experimental_toolApprovalSecret`
- `prepareStep` → `prepareStep`（Compaction、ハーネスの `activeTools: []`、メモリの合成結果）
- `telemetry` → `telemetry: { isEnabled, functionId, recordInputs, recordOutputs }`（トレースが無効なら渡さない）

## File Structure Plan

テストは実装の隣に置き、同じ行に書く。`ai-core` は `packages/ai-core/src/` を、`eval-suite` は `packages/eval-suite/` を、`web` は `apps/web/` を略す。

### ai-core: context（C1〜C4）

| File | Create/Modify | Responsibility |
|------|---------------|----------------|
| `ai-core/context/system-prompt.ts`、`system-prompt.test.ts` | Create | 3 区分のテンプレートと固定文の描画、`RenderedSystemPrompt` ブランド |
| `ai-core/context/token-budget.ts`、`token-budget.test.ts` | Create | 閾値（70%）とモデルメッセージのトークン推定 |
| `ai-core/context/compaction.ts`、`compaction.test.ts` | Create | 分割・要約・置き換え・組の検査・失敗時の原状維持・記録 |
| `ai-core/context/compaction-step.ts`、`compaction-step.test.ts` | Create | Compaction を `prepareStep` にする関数と、複数の `prepareStep` の合成 |
| `ai-core/context/disclosure.ts`、`disclosure.test.ts` | Create | 上限超過の判定、抜粋と案内の生成 |
| `ai-core/context/tool-output-store.ts`、`tool-output-store.test.ts` | Create | run 単位の出力の預かりと `readToolOutput` ツール |
| `ai-core/context/memory/note-store.ts`、`note-store.db.test.ts` | Create | `agent_notes` の読み書き（外部状態ストア） |
| `ai-core/context/memory/semantic-store.ts`、`semantic-store.db.test.ts` | Create | `agent_memories` の保存とベクトル想起 |
| `ai-core/context/memory/tools.ts`、`tools.test.ts` | Create | `writeNote` / `readNotes` / `remember` / `recall` の ACI ツール |
| `ai-core/context/memory/agent-memory.ts`、`agent-memory.test.ts` | Create | メモリ種別の設定からツールと `prepareStep` を組み立てる |
| `ai-core/context/conversation.ts`、`conversation.test.ts` | Create | 会話管理エンジン: 会話ログを 1 ターンずつガード付きエージェントへ流し、メモリ種別の設定（`--memory`）と Compaction を適用して記録を返す（4-1 のハンズオン） |
| `ai-core/context/index.ts` | Create | `@platform/ai-core/context` の公開 API |

### ai-core: agents / aci / config（C5、C6、C18）

| File | Create/Modify | Responsibility |
|------|---------------|----------------|
| `ai-core/agents/guarded-agent.ts`、`guarded-agent.test.ts` | Modify | `instructions` の型変更、`approval` / `prepareStep` / `telemetry` の受け入れと SDK への写像、ゲートとツール集合の結合の検査 |
| `ai-core/agents/observer.ts`、`observer.test.ts` | Modify | `onStepEnd` の追加、外部コンテンツの種類と検出結果の追加 |
| `ai-core/agents/index.ts` | Modify | 追加した型の公開 |
| `ai-core/aci/types.ts` | Modify | `externalContent`、`ToolRuntime` の `gate` / `mode` / `safety` / `disclosure`、リスク区分の注記の更新 |
| `ai-core/aci/tool-set.ts`、`tool-set.test.ts` | Modify | ゲート付きでの write / destructive の受け入れ、読み取り専用モード、出力のラップ、入力のサニタイズ |
| `ai-core/aci/define-tool.ts`、`define-tool.test.ts` | Modify | `externalContent` の検証と保持 |
| `ai-core/aci/index.ts` | Modify | 公開 API の更新 |
| `ai-core/aci/tools/web-search.ts`、`weather.ts`、`search-knowledge-base.ts`、`tools.test.ts` | Modify | `externalContent`（`web-page` / `tool-result` / `rag-result`）の宣言 |
| `ai-core/config/env-schema.ts`、`env-schema.test.ts` | Modify | M4 の環境変数 |
| `ai-core/config/load.ts`、`load.test.ts` | Modify | `PlatformConfig` の `context` / `tracing` / `harness` / `evals` / `approval` |
| `ai-core/config/defaults.ts` | Modify | `DEFAULT_CONTEXT` ほかの既定値 |
| `ai-core/config/feature-requirements.ts`、`feature-requirements.test.ts` | Modify | `trace-langfuse` 機能 |

### ai-core: safety（C7〜C9、C11、C12）

| File | Create/Modify | Responsibility |
|------|---------------|----------------|
| `ai-core/safety/approval-policy.ts`、`approval-policy.test.ts` | Create | `decideApproval` の方針表 |
| `ai-core/safety/approval-ledger.ts`、`approval-ledger.test.ts` | Create | 発行・照合・1 回の消費・失効、入力の要約値による束縛 |
| `ai-core/safety/approval-gate.ts`、`approval-gate.test.ts` | Create | 方針・台帳・署名鍵・監査の束ねと run への結合 |
| `ai-core/safety/audit-log.ts`、`audit-log.test.ts` | Create | 監査の記録形式、認証情報の伏せ字、JSON Lines とメモリの実装 |
| `ai-core/safety/external-content.ts`、`external-content.test.ts` | Create | 区切り、エスケープ、`RunSafety`（taint のラッチと記録） |
| `ai-core/safety/injection-patterns.ts`、`injection-patterns.test.ts` | Create | インジェクションのパターン表と検出 |
| `ai-core/safety/sanitize.ts`、`sanitize.test.ts` | Create | テキストと構造化出力のサニタイズ、UI ストリームの変換 |
| `ai-core/safety/pending-run.ts`、`pending-run.test.ts` | Create | `PendingRun` の型、残り予算の計算、判断の待ち合わせ |
| `ai-core/safety/external-content-declarations.test.ts` | Create | すべての ACI ツールについて `externalContent` の宣言（または宣言しない判断）を列挙して検査する |
| `ai-core/safety/github-issue.ts`、`github-issue.test.ts` | Create | 書き込み用 GitHub 接続から issue 作成ツールを取り出す |
| `ai-core/safety/prompt.ts` | Create | 安全設計のエージェントのシステムプロンプト |
| `ai-core/safety/agent.ts`、`agent.test.ts` | Create | 安全設計の run の開始と再開（承認・拒否・改ざん・二重消費・失効・読み取り専用・taint の各経路）。返すストリームは `createSanitizingUIStream` を通したもの（4.11） |
| `ai-core/safety/index.ts` | Create | `@platform/ai-core/safety` の公開 API |
| `ai-core/files/operations.ts` | Modify | `writeFile` / `deleteFile` の説明文から「M4 まで登録されない」を削る |
| `ai-core/files/tools.ts`、`tools.test.ts` | Modify | 読み取り系に `externalContent: "file-content"`、コメントの更新。テストの `writeFile` / `deleteFile` の実行は、承認ゲート付きの runtime で `buildToolSet` を通して得たツールから行う（`toTool` の実行時の印による。現行は `tools.test.ts:55` で `toTool` を直接呼んでいる） |
| `ai-core/helpdesk/mailbox.ts`、`mailbox.db.test.ts` | Create | 疑似メールボックス（`helpdesk_outbox`） |
| `ai-core/helpdesk/reply-tool.ts`、`reply-tool.test.ts` | Create | `sendHelpdeskReply`（destructive）と `readTicket`（read-only） |
| `ai-core/helpdesk/index.ts` | Modify | 公開 API の追加 |
| `ai-core/rag/db/schema.ts`、`schema.db.test.ts` | Modify | `agent_notes`、`agent_memories`、`helpdesk_outbox` の定義 |
| `packages/ai-core/drizzle/0004_agent_memory.sql` | Create | ノートとセマンティックメモリの表 |
| `packages/ai-core/drizzle/0005_helpdesk_outbox.sql` | Create | 疑似メールボックスの表 |

### ai-core: mcp（C10）

| File | Create/Modify | Responsibility |
|------|---------------|----------------|
| `ai-core/mcp/risk.ts`、`risk.test.ts` | Modify | 注釈からの写像に `write` を加える |
| `web/app/api/mcp/chat/route.test.ts`、`web/e2e/real-server.spec.ts`、`web/e2e/fixtures/mcp-chat.sse`、`mcp-chat-error.sse`、`mcp-servers.json` | Modify | `writeFile` が `write`、`deleteFile` が `destructive` になった写像に期待値と生成 fixture を合わせる（どちらも `/api/mcp/chat` は拒否のまま） |
| `docs/modules/3-1-aci-and-mcp.md`、`.sdd/steering/tech.md` | Modify | 写像の表と steering の記述を新しい写像に合わせる |
| `ai-core/mcp/connect.ts`、`connect.test.ts` | Modify | write / destructive のツールも区分付きで登録し、`toolsFor` の `risks` で絞る |
| `web/components/mcp/McpPanel.tsx`、`McpPanel.test.tsx`、`AllowListEditor.tsx`、`AllowListEditor.test.tsx` | Modify | 既定の許可リストと選択肢を、登録済みかつ `read-only` のツールに絞る（write / destructive が登録されても `/api/mcp/chat` へ送らない） |
| `ai-core/mcp/github.ts`、`github.test.ts` | Modify | 書き込み用の接続設定（issue 作成ツール 1 件） |
| `ai-core/mcp/adapt.ts`、`adapt.test.ts` | Modify | MCP ツールに `externalContent: "mcp-response"` を付ける |
| `ai-core/mcp/index.ts` | Modify | 公開 API の更新 |

### ai-core: 既存エージェントのシステムプロンプト移行（C1 の適用）

| File | Create/Modify | Responsibility |
|------|---------------|----------------|
| `ai-core/chat/personas/index.ts`、`general-assistant.ts`、`python-mentor.ts`、`strict-reviewer.ts`、`personas.test.ts` | Modify | ペルソナを 3 区分のテンプレートで定義し直す |
| `ai-core/mcp/chat.ts` | Modify | MCP チャットの指示をテンプレートにする |
| `ai-core/rag/agentic.ts` | Modify | Agentic RAG の指示をテンプレートにする |
| `ai-core/analysis/agent.ts`、`agent.test.ts` | Modify | 分析エージェントの指示をテンプレートにする |
| `ai-core/research/supervisor.ts`、`subagents.ts` | Modify | Supervisor とサブエージェントの指示をテンプレートにし、arXiv の要旨を取り込むツールに `RunSafety` を配線する |
| `ai-core/patterns/role-based-cooperation.ts`、`patterns/demos.ts` | Modify | 役割の指示をテンプレートにする |
| `ai-core/workflows/demos.ts` | Modify | デモの作業エージェントの指示をテンプレートにする |
| `eval-suite/tests/regression/tool-agent-run.test.ts`、`mcp-fatal-stop.test.ts`、`eval-suite/tests/capability/mcp-compare.local.test.ts`、`research-quality.local.test.ts`、`council-agreement.local.test.ts`、`ai-core/patterns/role-based-cooperation.test.ts` | Modify | `instructions` の型の変更に追従する |
| `ai-core/helpdesk/run.ts` | Modify | タスク実行エージェントの指示をテンプレートにし、`RunSafety` を配線して警告をヘルプデスクのイベントに流す |
| `ai-core/helpdesk/helpdesk.ts` | Modify | `HelpdeskEvent` に `injection-warning` を追加し、計画の文言と最終回答を `sanitizeText` に通す（計装の `withSpan` もこのファイル） |
| `ai-core/helpdesk/planner.ts`、`helpdesk/replanner.ts` | Modify | 文書の題名とタスクの要約を、出所付きの区切りでプロンプトに入れる |
| `ai-core/research/subagents.ts` の `ResearchEventKind` | Modify | `injection-warning` を追加（上の `research/subagents.ts` の行と同じファイル） |
| `ai-core/marketing/council.ts` | Modify | 役割の指示の型の変更に追従する |

### ai-core: sandbox と harness（C13、C14）

| File | Create/Modify | Responsibility |
|------|---------------|----------------|
| `ai-core/ports/workspace-sandbox.ts` | Create | `WorkspaceSandboxProvider` / `WorkspaceSession` のポート |
| `ai-core/ports/index.ts` | Modify | ポートの公開 |
| `ai-core/sandbox/docker/engine.ts`、`engine.test.ts` | Modify | `execCreate` / `execStart` / `execInspect` / `getArchive` |
| `ai-core/sandbox/docker/tar.ts`、`tar.test.ts` | Modify | 単一ファイルの tar の読み出し。書き込みの所有者の指定（ワークスペースの `writeFile` はコマンドの実行ユーザーの所有にする。既定は root で、1 回限りのサンドボックスは変えない） |
| `ai-core/sandbox/docker/workspace.ts`、`workspace.test.ts`、`workspace.container.test.ts` | Create | 長寿命コンテナの作業環境（仕様、実行、入出力、破棄） |
| `ai-core/sandbox/docker/local.ts`、`local.test.ts` | Modify | 手元の Docker に繋いだ作業環境の組み立て（`createLocalDockerWorkspaceProvider`。`scripts/` はソケットに触れないため） |
| `ai-core/sandbox/fake-workspace.ts`、`fake-workspace.test.ts` | Create | コードを実行しない疑似作業環境 |
| `ai-core/sandbox/select-workspace.ts`、`select-workspace.test.ts` | Create | 実行環境の可否と案内 |
| `ai-core/sandbox/index.ts` | Modify | 公開 API の追加 |
| `ai-core/harness/feature-list.ts`、`feature-list.test.ts` | Create | 機能リストのスキーマ、正本の保持、写しとの比較と復元 |
| `ai-core/harness/verify.ts`、`verify.test.ts` | Create | コンテナ内での検証テストの実行と結果の要約 |
| `ai-core/harness/progress-log.ts`、`progress-log.test.ts` | Create | 進捗ログの追記（退行、完了、次の候補、改ざん） |
| `ai-core/harness/tools.ts`、`tools.test.ts` | Create | 役割ごとのツール（Worker だけ機能リストと検証テストへの書き込みを拒否、`markFeaturePassing`） |
| `ai-core/harness/verification-scripts.ts`、`verification-scripts.test.ts` | Create | Initializer が作った検証テストの正本（内容と SHA-256）の保持、検証の直前の書き戻し、差分の検出 |
| `ai-core/harness/prompts.ts` | Create | Initializer と Worker のシステムプロンプト |
| `ai-core/harness/initializer.ts`、`initializer.test.ts` | Create | Initializer の 1 run と出力の検証 |
| `ai-core/harness/worker.ts`、`worker.test.ts` | Create | Worker の 1 セッション（退行検証、1 機能、終了） |
| `ai-core/harness/export.ts`、`export.test.ts` | Create | エクスポート先の検証と 1 ファイルの書き出し |
| `ai-core/harness/run-harness.ts`、`run-harness.test.ts` | Create | セッションの繰り返し、終了判定、報告 |
| `ai-core/harness/index.ts` | Create | `@platform/ai-core/harness` の公開 API |
| `docker/harness/Dockerfile` | Create | node + git の作業用イメージ（digest 固定、非 root） |

### ai-core: evals と observability（C15、C17）

| File | Create/Modify | Responsibility |
|------|---------------|----------------|
| `ai-core/evals/types.ts` | Create | Task / Trial / Transcript / Outcome / Grader / Report の型 |
| `ai-core/evals/graders.ts`、`graders.test.ts` | Create | Code-based と Judge のグレーダー、過剰トリガーの判定 |
| `ai-core/evals/judge.ts`、`judge.test.ts` | Create | `Judge` のモデル実装（軸ごとの別プロンプト、`unknown`）とフェイク実装 |
| `ai-core/evals/transcript.ts`、`transcript.test.ts` | Create | `onStepEnd` から Transcript を組み立てる `RunObserver` |
| `ai-core/evals/runner.ts`、`runner.test.ts` | Create | N 回試行、予算、集計 |
| `ai-core/evals/report.ts`、`report.test.ts` | Create | レポートの JSON / Markdown と SME 用シート |
| `ai-core/evals/history.ts`、`history.test.ts` | Create | ベースラインの追記、飽和、卒業の判定 |
| `ai-core/evals/synthesize.ts`、`synthesize.test.ts` | Create | 構造化出力による課題の合成生成 |
| `ai-core/evals/index.ts` | Create | `@platform/ai-core/evals` の公開 API |
| `ai-core/observability/tracing.ts`、`tracing.test.ts` | Create | プロバイダとエクスポーターの起動・停止、`@ai-sdk/otel` の登録、無効時に何もしない |
| `ai-core/observability/redact.ts`、`redact.test.ts` | Create | 秘密情報と（設定により）本文の属性を除くスパンプロセッサ。エージェント以外の呼び出し（`generateValidated`）のスパンでも本文が落ちることをテストする |
| `ai-core/observability/span.ts`、`span.test.ts` | Create | `withSpan`（親スパン） |
| `ai-core/observability/index.ts` | Create | `@platform/ai-core/observability` の公開 API |
| `ai-core/workflows/prompt-chaining.ts`、`routing.ts`、`parallelization.ts`、`orchestrator-workers.ts`、`evaluator-optimizer.ts`、`model-tier.ts` | Modify | 各ステップを `withSpan` で包む |
| `ai-core/helpdesk/helpdesk.ts` | Modify | 計画・実行・回答の各段を `withSpan` で包む |
| `packages/ai-core/package.json` | Modify | `exports` に `context` / `safety` / `harness` / `evals` / `observability`、依存に OpenTelemetry と `@ai-sdk/otel` |

### eval-suite（C16）

| File | Create/Modify | Responsibility |
|------|---------------|----------------|
| `eval-suite/src/tasks/helpdesk.ts`、`safety.ts`、`harness.ts`、`context.ts` | Create | 評価課題（過剰トリガーの課題を含む） |
| `eval-suite/src/tasks/index.ts` | Create | 課題の一覧と区分の解決 |
| `eval-suite/tasks/manifest.json` | Create | 課題の区分の表 |
| `eval-suite/baselines/capability-history.json` | Create | Capability の評価履歴（バージョン管理） |
| `eval-suite/src/cli/capability.ts`、`review.ts`、`graduate.ts`、`synthesize.ts`、`accept.ts` | Create | 評価の CLI |
| `eval-suite/tests/regression/helpdesk-outcome.db.test.ts` | Create | チケットが `resolved` で回答に認証情報の形がない（Outcome 検証） |
| `eval-suite/tests/regression/approval-gate.test.ts` | Create | 承認・拒否・改ざん・二重消費・失効・taint の run 全体の規則 |
| `eval-suite/tests/regression/harness-control.test.ts` | Create | 疑似実行環境での 2.2〜2.8 の制御 |
| `eval-suite/tests/regression/context-compaction.test.ts` | Create | 長い会話での Compaction 後の保持と組の非分断 |
| `eval-suite/tests/regression/eval-framework.test.ts` | Create | フェイク Judge、飽和の警告、レポートの項目 |
| `eval-suite/tests/regression/manifest-tasks.test.ts` | Create | `manifest.json` で `regression` の課題をすべて `runEvalSuite`（`mock`）で実行し、Task / Trial / Transcript / Outcome と課題ごとのレポートを一時ディレクトリに出す（3.1、3.10、卒業した課題が gate に入る経路） |
| `eval-suite/tests/capability/safety-agent.local.test.ts`、`harness.local.test.ts`、`judge.local.test.ts` | Create | `local` の Capability 評価と Judge |
| `eval-suite/tests/regression/README.md`、`tests/capability/README.md` | Create / Modify | 置き場所の規則、壊した変更と失敗の確認の記録、M3 の未完の文の修正 |
| `eval-suite/package.json`、`vitest.config.ts`、`tsconfig.json` | Modify | `src/` の追加、CLI の実行 |
| `.gitignore` | Modify | `packages/eval-suite/reports/`、`var/` |

### web（C19）

| File | Create/Modify | Responsibility |
|------|---------------|----------------|
| `web/app/safety/page.tsx` | Create | 安全設計の画面 |
| `web/app/api/safety/runs/route.ts`、`route.test.ts` | Create | run の開始。テストで最終出力のスクリプトと実行可能なリンクが除去されることを確かめる（4.11） |
| `web/app/api/safety/runs/[runId]/approvals/route.ts`、`route.test.ts` | Create | 承認・拒否の受け付けと再開。再開後の最終出力もサニタイズされることを確かめる（4.11） |
| `web/app/api/safety/runs/[runId]/route.ts`、`route.test.ts` | Create | 承認待ちの中断 |
| `web/lib/server/safety.ts`、`safety.test.ts` | Create | 承認待ちのレジストリ、承認ゲート、監査ログ、安全設計のツール依存の組み立て |
| `web/lib/server/sessions.ts`、`sessions.test.ts` | Modify | 同期的な取り出し `take(id)`（取得と削除を 1 回で行い、`onDispose` は呼ばない） |
| `web/lib/server/errors.ts`、`errors.test.ts` | Modify | エラーコード `approval-expired`（410）と `approval-rejected`（409） |
| `web/lib/server/platform.ts`、`platform.test.ts` | Modify | 書き込み用 GitHub 接続、メールボックス、安全設計のツール依存の組み立て |
| `web/components/safety/ApprovalDialog.tsx`、`ApprovalDialog.test.tsx` | Create | 表示専用の承認ダイアログ（005 Req 3 の部品） |
| `web/components/safety/SafetyPanel.tsx`、`SafetyPanel.test.tsx` | Create | 依頼の入力、ストリームの表示、承認の送信 |
| `web/components/safety/InjectionWarning.tsx`、`InjectionWarning.test.tsx` | Create | インジェクション検知の警告 |
| `web/components/agent/ToolPartView.tsx`、`ToolPartView.test.tsx` | Modify | 承認関連の状態のラベル |
| `web/instrumentation.ts`、`instrumentation.test.ts` | Modify | トレースの起動 |
| `web/next.config.ts` | 変更なし | S-4 の実測で、OpenTelemetry の `serverExternalPackages` なしでも `next build` + `next start` と `next dev` の両方で `instrumentation.ts` から SDK が起動し OTLP を送れたため、足さない（research「スパイクの実測結果」） |
| `web/e2e/safety.spec.ts`、`web/e2e/support/mock-api.ts` | Create / Modify | 承認・拒否の画面操作の E2E（3 エンジン） |
| `packages/ai-core/fixtures/scenarios/m4-4.ts`、`ai-core/mock/scenario.ts`、`ai-core/mock/index.ts`、`ai-core/models/gateway.ts` と各テスト、`ai-core/safety/scenarios.test.ts` | Create / Modify | `mock` で `/safety` を試すシナリオ、ツール結果の種別での照合、既定のゲートウェイへの登録 |
| `web/app/page.tsx` | Modify | トップページから `/safety` への導線 |
| `web/app/api/agent/tools/route.ts`、`web/app/api/mcp/chat/route.ts`、`web/app/api/mcp/compare/route.ts`、`web/app/api/rag/agent/route.ts` と各 `route.test.ts` | Modify | `RunSafety` の配線、`data-injection-warning` の送出、最終出力を `createSanitizingUIStream` に通す（4.7、4.10、4.11）、指示文のテンプレート化 |
| `web/app/api/research/route.ts`、`web/app/api/helpdesk/route.ts` と各 `route.test.ts` | Modify | ドメインイベントの `injection-warning` を流し、最終の回答・レポートを `sanitizeText` / `sanitizeStructured` に通す（4.10、4.11） |
| `web/lib/server/domain-stream.ts`、`domain-stream.test.ts` | Modify | `injection-warning` イベントの `data-injection-warning` への写像、最終回答・レポート・カードの文字列のサニタイズ（4.11） |
| `web/lib/server/rag-stream.ts`、`rag-stream.test.ts` | Modify | RAG の回答のサニタイズ（4.11） |
| `web/components/agent/ToolAgentPanel.tsx`、`web/components/mcp/McpPanel.tsx`、`web/components/rag/RagPanel.tsx`、`web/components/research/ResearchPanel.tsx`、`web/components/helpdesk/HelpdeskPanel.tsx` と各テスト | Modify | `InjectionWarning` の表示 |

### scripts / tooling / docs / governance（C20〜C22）

| File | Create/Modify | Responsibility |
|------|---------------|----------------|
| `scripts/context/compact-log.ts` | Create | `context:compact` の CLI |
| `scripts/harness/run.ts` | Create | `harness:run` の CLI |
| `mise.toml` | Modify | `context:compact`、`check:cli-start`（`gate` の段）、`harness:build`、`harness:run`、`eval:*`、`check:repo-rules` の規則一覧、`check:client-bundle` の sentinel、`test:mutation`（Stryker の後にファイルごとの下限を調べる） |
| `turbo.json` | Modify | 新しい環境変数の受け渡し |
| `.env.example` | Modify | M4 の環境変数 |
| `stryker.config.mjs` | Modify | `mutate` に M4 の制御ロジック（承認方針、台帳、taint、写像、Compaction、開示、機能リスト、`markFeaturePassing`、グレーダー、履歴） |
| `scripts/stryker-config.test.mjs` | Create | M4 の制御ロジックが `mutate` にあり、しきい値が 70 以上で、除外がないことを Stryker を走らせずに検査する |
| `scripts/check-mutation-floor.mjs`、`check-mutation-floor.test.mjs` | Create | Stryker の JSON のレポートから、M4 の 10 ファイルがそれぞれ 60 以上かを調べる。`test:mutation` が Stryker の後に呼ぶ |
| `.github/workflows/mutation.yml` | Modify | `mutate` を増やした分の制限時間 |
| `scripts/check-repo-rules.mjs`、`check-repo-rules.test.mjs` | Modify | 規則 `approval-config-scope`、`workflow-no-agent-loop` の対象に `harness/run-harness.ts`、`evals/runner.ts`、`evals/graders.ts`、`evals/history.ts` を追加（エージェントを作るのは `harness/initializer.ts`・`worker.ts` と評価課題の実行関数だけ）。この 4 ファイルに限り、`agents/` からの `import type` と `agents/stop-reason` からの import を許す |
| `scripts/check-docs.mjs`、`check-docs.test.mjs` | Modify | 4-2・4-5 の必須トピック、4-5 のシナリオ構造の検査 |
| `docs/modules/4-1-context-engineering.md` | Create | 4-1 の解説 |
| `docs/modules/4-2-long-running-harness.md` | Create | 4-2 の解説（Docker が必須であることを含む） |
| `docs/modules/4-3-agent-evals.md` | Create | 4-3 の解説（しきい値・頻度・予算） |
| `docs/modules/4-4-safety-and-observability.md` | Create | 4-4 の解説（パターン検知は補助的防御、監査ログとログの区別、停止条件の近似） |
| `docs/modules/4-5-architecture-selection.md` | Create | 判断フローと 10 件以上の演習シナリオ |
| `docs/phases/phase-4.md`、`docs/modules/index.md`、`docs/README.md` | Create / Modify | フェーズ 4 の概要と索引 |
| `.sdd/memory/constitution.md` | Modify | MINOR 改正 1.4.0: TODO(EVALS_THRESHOLD) の確定と、原則 7 の例外 2 件（承認の監査記録、ローカル学習用トレースの本文記録）。Sync Impact Report の更新 |
| `.sdd/steering/tech.md`、`structure.md`、`product.md` | Modify | M4 の決定と領域の反映 |
| `AGENTS.md` | Modify | M4 の状態と新しい領域の要約、リポジトリ規則の数（13 → 14） |

## Error Handling & Edge Cases

### コンテキスト

- 要約の生成が失敗（`StructuredOutputError`、中断、タイムアウト）→ 元のメッセージをそのまま使い、`{status:"failed", reason}` を記録する。ループは続く（1.6）
- 要約後に `validateModelMessages` が組の不整合を報告 → 失敗扱いで元のメッセージを使う（1.9）
- 直近のやり取りだけで閾値を超える（分割しても古い側が空）→ `skipped` として記録し、停止条件（トークン予算）に任せる（1.1）
- 1 run の累積トークン上限（既定 50,000）は、多くのモデルで 1 回の呼び出しの閾値（`contextWindow × 0.7`）より小さく、run の中の `prepareStep` の Compaction はめったに発火しない。会話の履歴が溜まるのはターンをまたぐ場合なので、Compaction の主な適用点は会話管理エンジンのターンの間（各ターンは別の run）とする。run の中の発火は、テストで小さい `contextWindow` のモデル項目を使って確かめる。この関係を 4-1 の解説に書く（1.1）
- ツール出力が開示の上限を超え、かつ外部コンテンツ → 開示の抜粋に区切りを付け、全体はストアに預けたまま検査は全体に対して行う（1.5、4.10）
- 存在しない、または別の run のハンドルで `readToolOutput` → ツール結果として「見つからない」を返す（ループは続く）

### 承認と安全

- 破壊的ツールの呼び出し → SDK のループが止まり、`approval-requested` を送る。サーバーは `PendingRun` を保存して台帳に発行を記録（4.2）
- 承認を求めたステップが `stop` / `tool-calls` 以外の理由（`length` など）で終わった → SDK は承認の要らない呼び出しも実行しないので、同じステップにそれがあると結果のない呼び出しが残り、run を再開できない。破壊的な呼び出しだけのステップも、応答が途中で切れているので同じに扱う。承認を発行せず、停止理由 `error` で終える（4.3）
- モデルの応答が終わった後、承認を発行する前に中断または cancel された → 発行の直前に確かめ、承認を発行せず、停止理由 `aborted` で終える。発行の後の中断は、run を保持する側（C19）が台帳の項目を失効させる（4.5）
- 承認応答の照合が不一致（不明な ID / 消費済み / 入力の不一致）→ 409 `approval-rejected`。ツールを実行せず、run を再開せず、監査に `rejected` と理由（4.12）
- SDK の署名検証の失敗（`InvalidToolApprovalSignatureError`、`InvalidToolApprovalError`、`ToolCallNotFoundForApprovalError`）→ ツールは実行されない。run を停止理由 `error` で終え、監査に `rejected`（4.12）。照合の不一致（クライアントの応答の誤り）は run を承認待ちに残すが、署名の失敗はサーバーが保持した状態そのものが信頼できないため run を終える、という使い分けである。クライアントは引数も署名も送らないため、この経路はサーバー内部の不具合（保持したメッセージの破損）に対する多重防御である
- 拒否 → SDK がツール結果 `execution-denied` をエージェントへ返し、ループを再開（4.4）
- 同じ承認 ID の 2 回目の応答 → 再開中なら 410、再開後に新しい承認待ちがあれば台帳の `consumed` で 409。どちらもツールを実行しない（4.3、4.12）
- 承認待ちの間のアイドル失効・`DELETE`・プロセスの再起動 → run と台帳の項目が消え、以後の応答は 410 `approval-expired`。監査に `expired`（4.5）。再起動では署名鍵も作り直されるため、古い署名はどの経路でも検証に通らない
- 再開時に残りのステップ・トークン・実行時間のいずれかが 0 以下 → エージェントを作らず、その停止理由で run を終える（001 Req 6.2 の語彙のまま）
- 非対話の run（ハーネス、評価）で承認が必要になった → `denied`（自動拒否）とし、監査に `auto-denied`（4.2 の対話を要さない経路）
- `outboundTextFields` の欄に許可されない形式の値（スクリプト、実行可能なリンク）→ 承認要求を出さずに `denied`、理由をツール結果で返す。実行される引数は常に承認した引数と一致する（4.3、4.11）
- 承認・再開のリクエストに未知のフィールド（`messages`、`modelId`、`usage` を含む）→ 400 `invalid-request`（4.13）
- 読み取り専用モード → write / destructive を `disabled`（理由 `read-only-mode`）にし、モデルにはツール定義を渡さない（4.6）
- 外部コンテンツの取り込み → taint を立て、以後の write は承認へ。Compaction で該当メッセージが消えても taint は下りない（4.8）
- インジェクションのパターン検出 → `data-injection-warning` を送り、`ExternalContentLog` に記録。承認要否は変えない（4.10）
- 書き込み用 GitHub 接続のトークンなし → issue 作成ツールを `disabled`（理由 `token-missing`）にして他のツールで続行（4.15）
- 監査ログのファイルに書けない → 承認を要するツールを実行せず拒否として扱う（記録のない承認を作らない）（4.9）

- プロバイダのストリームが途中でエラーになる（接続の切断など）→ `agent.stream()` でも UI ストリームでも、読み手にエラーが届いた時点で run を停止理由 `error` で確定し、固定の文だけをサマリに入れる。元のエラーは読み手にそのまま届く（5.1、001 Req 6.5）

### ハーネス

- Docker に届かない、またはイメージがない → 起動せず、`mise run harness:build` と Docker の起動を案内して `sandbox-unavailable` で終わる（2.13）
- Initializer の機能リストがスキーマに合わない、検証スクリプトがない → 1 回だけ再生成を求め、なお失敗なら `initializer-failed`（2.1）
- 最後のセッションが合格済みの機能を壊す、または実装がコミットに入っていない（失敗した機能のコミット、`.gitignore`）→ 終了を決める前に、書き出す git bundle を作ってホストに読み取り、検証のたびに新しく作る 2 つ目のコンテナに、生成コードを動かす前に合格済みの機能の数だけ clone して、機能ごとに別の clone で `passes` が `true` の全機能を再検証し（作業用のコンテナにだけあるファイルに頼る実装を合格にしないため）、失敗した機能と検証テストが正本と違う機能を `false` に戻して退行として記録し、理由を進捗ログの次の候補に書く。2 つ目のコンテナの作成、clone、照合ができなければ、合否とせずにエラーで終わる。制約: コンテナは 1 回の確認で 1 つなので、テストが自分の clone の外（`HOME`、`/tmp`、隣の clone）に残したものや、残したプロセスに頼る機能は見つけられない。clone は機能ごとに bundle の最大 2 倍ほどの容量を使う。セッションが残っていれば続け、なければ戻した後の件数で `max-sessions` を返す。書き出すのは検証した bundle そのもの（2.2、2.8、2.12）
- 書き出しの前のコミットが失敗する、または Worker が変えた git の設定でコミットの中身が変わる → グローバル設定、属性、残ったインデックスとロックを使わずにコミットし、生成コードを動かす前の clone の機能リスト、進捗ログ、検証テストを SHA-256 でホストの正本と比べて、違うファイルを `HarnessReport.unrecorded` に載せる（2.6、2.12）
- 検証テストが機能の実装前に成功する（中身のないテスト、Initializer による先回りの実装）→ 受け入れる前にコンテナ内で各テストを 1 回実行して見つけ、成果物の不備として同じ 1 回の再生成の対象にする（2.1、2.3）。制約: 自分の結果を細工するテスト（最初は失敗し、残した状態で次に成功するもの）と、import の失敗だけで落ちる assert のないテストは見つけられない
- Initializer の機能リストに `passes: true` が含まれる → ハーネスが `false` に書き換える（2.1）
- セッション開始時の退行（検証が失敗）→ `passes` を `false` に戻し、進捗ログに退行として記録（2.2）
- `markFeaturePassing` の検証が失敗 / タイムアウト → `passes` を変えず、失敗したテストの出力（末尾を上限まで）をツール結果で返す（2.3、2.4）
- `markFeaturePassing` に `passes: false` 以外の機能、存在しない ID、2 件目の機能 → ツール結果でエラーを返す（2.2 の 1 機能だけ）
- Worker が `runCommand` で検証テストを書き換えた → 検証の直前に正本を書き戻すため、書き換えは合否に影響しない。差分を検出したら進捗ログに改ざんとして記録する（2.3）
- Worker が `writeFile` で `feature_list.json`、`tests/`、`.git/` を書こうとした → 拒否をツール結果で返す（2.6）。シェル経由の改変はセッション後の正本との比較で検出して戻し、進捗ログに記録
- 機能の合格のコミットの前に、全機能の検証テストを正本に戻し、違っていたものを改ざんとして記録する。コマンドの `HOME`（`/work/.home`。プロジェクトの `home/` と重ならない名前にする）は入れない。Worker が残したほかのファイルは、未完成のものも区別できないので入る（2.5、2.6）
- コミットの失敗（変更なしを含む）→ 進捗ログに記録し、`passes` の更新は保つ（検証の結果が根拠のため）
- エクスポート先が相対パス、存在しない、リポジトリの中、シンボリックリンク、書き込めない → 起動前に拒否（2.9）。書き出しはエクスポート先の直下の 1 ファイルだけ（2.12）
- 学習者の停止（Ctrl-C）→ 実行中の LLM 呼び出しとコンテナの実行へ中断を伝え、コンテナを破棄して `aborted`。エクスポートは行わない

### 評価

- Capability の予算超過 → 残りの課題を `budget-exhausted` として報告し、合格に数えない
- Judge が `unknown` → その軸は不合格に数えず、レポートで `unknown` の件数を示す（3.13）
- ベースラインのファイルが壊れている → 実行は続け、飽和判定を行わずに警告する（3.12）
- 卒業対象の課題に `mock` の fixture がない → 卒業を拒否して案内する（3.14）
- 合成生成の出力がスキーマに合わない → `generateValidated` の再生成の上限まで試し、失敗は候補ファイルに書かない（3.15）

### トレース

- 送信先に接続できない → エージェントは続行。OTel の診断を 1 行の警告（コードだけ）にする（5.5）
- トレースが無効 → プロバイダ・エクスポーターを作らず、AI SDK に計測の設定を渡さない（5.6）
- スパンの属性に API キーの値や認証情報の形 → 処理器が除去してからエクスポートする（5.4）
- ヘルプデスクの最終回答がサニタイズで空になる → 空の回答を送らず、理由を付けて人へのエスカレーションにする（4.11）

## Constitution Compliance

| Principle | Status | Notes |
|-----------|--------|-------|
| 1. ワークフローとエージェントの峻別 | ✅ | 各コンポーネントに種別を記した。ハーネスの制御、Compaction、評価の実行器はコード（ワークフロー）、Initializer / Worker / 安全設計の run はエージェント。`harness/run-harness.ts` と `evals/` の集計系を `workflow-no-agent-loop` の対象に足す。構造化出力は `generateValidated`（`Output.object`）。マルチエージェント構成は新設しない |
| 2. ループは必ず止まり理由を語る | ✅ | エージェントはすべて `createGuardedAgent`。停止理由の語彙は変えない（ハーネスのセッション終了は `activeTools: []` による `completed`）。承認の再開は残り予算で新しい run を作り、上限を累積で守る。ツール数は安全設計の run で 20 以下 |
| 3. 決定論的で空振りしないゲート | ✅ | 新しいテストは `mock` で完走し、Docker 実機は `*.container.test.ts`、Capability と Judge は `*.local.test.ts`。トレースのテストはメモリ上のエクスポーターを使い、ネットワーク遮断に触れない。回帰評価の非空虚性は、壊した変更と失敗の確認の記録（`tests/regression/README.md`。ADR-10 の代替） |
| 4. テストを先に書く | ✅ | tasks で各コンポーネントを RED → GREEN の順に分ける。スパイク（research の S-1〜S-6）は本実装の前に使い捨てで行う |
| 5. 型で境界を固定する | ✅ | HTTP、CLI の引数、環境変数、機能リスト、構造化要約、Judge の出力、MCP の注釈は Zod で検証。公開 API に `any` なし。`ai-core` は UI に依存しない（`ApprovalDialog` は `apps/web`） |
| 6. 被害範囲を最小にする | ✅ | LLM が書いたコードと検証テストはコンテナ内だけで実行し、`child_process` を使わない。write / destructive の登録は承認ゲート付きの runtime に限り、`createGuardedAgent` が結合を検査する。承認要否はリスク区分と taint だけで決める。承認要求はサーバーが発行・署名・束縛し、1 回だけ消費する。再開のリクエストは厳格スキーマ。新しい規則 `approval-config-scope` で承認設定の迂回を禁じる |
| 7. 秘密情報とサプライチェーン | ✅（改正 1.4.0 と同時） | 依存は完全一致で 24 時間規則を満たす版を宣言した。スパンから秘密情報を除く。`LANGFUSE_SECRET_KEY` をクライアントバンドル検査に足す。**監査ログは Req 4.9 により引数を記録する**: アプリのログとは別の gitignore 済みファイル（0600）に置き、認証情報の形を伏せる（ADR-11）。**トレースの本文記録の既定は「記録する」**（Req 5.4、ローカル学習用途。005 の境界表のとおり本番では記録しない）。この 2 件は解釈ではなく憲章の MINOR 改正 1.4.0 の例外として明記し（学習者の判断、2026-12-14）、改正を M4 の最初の波で plan・steering と同時に行う |
| 8. 事実は実測で確定する | ✅ | AI SDK の API はインストール済みの型と同梱文書で確認した（research I-1、I-5、I-8）。未確認の 6 点はスパイクとして記録し、結果を research に追記する。モデル ID はカタログ経由 |
| 9. 段階ゲートを飛ばさない | ✅ | M3 の実装完了後。本 plan は人間の承認を待つ。各実装の波の後に新規コンテキストで敵対的レビューを行う |
| 10. 依存は plan に宣言してから | ✅ | 新規依存（`@ai-sdk/otel` 1.0.196、`@opentelemetry/api` 1.9.1、`sdk-trace-node` 2.12.1、`resources` 2.12.1、`exporter-trace-otlp-http` 0.223.2）とハーネス用イメージを research の表に宣言した。Langfuse は M1 の Compose を使う。GitHub は既存のトークンの有無で接続を決める |
| 11. 教材はテストに裏付けられる | ✅ | 4-1〜4-5 の解説、チェックリストのテスト参照、`docs:check` の必須トピック（4-2・4-5 を追加）と 4-5 のシナリオ構造の検査、`docs/phases/phase-4.md` |

## Requirements Traceability

| Requirement ID | Component(s) |
|----------------|--------------|
| 1.1 | C2、C5（`prepareStep`）、C18 |
| 1.2 | C2 |
| 1.3 | C2、C20（`context:compact`） |
| 1.4 | C4 |
| 1.5 | C3、C6、C18 |
| 1.6 | C2 |
| 1.7 | C4 |
| 1.8 | C1、C5、既存エージェントの移行 |
| 1.9 | C2 |
| 2.1 | C14（Initializer、機能リストの検証） |
| 2.2 | C14（Worker、退行検証） |
| 2.3 | C14（`markFeaturePassing`、`verify`） |
| 2.4 | C14 |
| 2.5 | C14（コミット、進捗ログ） |
| 2.6 | C14（`writeFile` の拒否、正本との比較） |
| 2.7 | C14（`runHarness`）、C18 |
| 2.8 | C14（`HarnessReport`） |
| 2.9 | C14（`export.ts`） |
| 2.10 | C13、C14 |
| 2.11 | C14（コンテナ内の `git init`） |
| 2.12 | C13（`exportFile`）、C14、C20 |
| 2.13 | C13（`selectWorkspaceSandbox`）、C14 |
| 2.14 | C13（`fake-workspace`）、C16（`harness-control.test.ts`） |
| 3.1 | C15（型）、C16（`manifest-tasks.test.ts` が回帰課題の 4 要素を記録） |
| 3.2 | C15、C16（`manifest.json`、gate と `eval:capability` の分離） |
| 3.3 | C15（`graders.ts`） |
| 3.4 | C15、C16（`helpdesk-outcome.db.test.ts`） |
| 3.5 | C15（`judge.ts`） |
| 3.6 | C15（`report.ts` の SME 用シート）、C20（`eval:review`） |
| 3.7 | C15（`runner.ts`）、C18 |
| 3.8 | C16（`tests/regression/` と壊した変更の記録）、C22（`stryker.config.mjs`） |
| 3.9 | C16（`eval:capability`、`*.local.test.ts`） |
| 3.10 | C15（`report.ts`、`transcript.ts`）、C16（`manifest-tasks.test.ts`） |
| 3.11 | C15（`shouldAct`）、C16（過剰トリガーの課題） |
| 3.12 | C15（`history.ts`）、C16（`capability-history.json`） |
| 3.13 | C15（`judge.ts`） |
| 3.14 | C15（`proposeGraduation`）、C16（`eval:graduate`） |
| 3.15 | C15（`synthesize.ts`）、C16（`eval:synthesize`、`eval:accept`） |
| 4.1 | C6、C10、C11 |
| 4.2 | C5、C7、C12、C19（`ApprovalDialog`） |
| 4.3 | C7（台帳、署名鍵）、C12、C19 |
| 4.4 | C12、C19 |
| 4.5 | C7（`expireRun`、プロセスごとの鍵）、C19（レジストリの失効） |
| 4.6 | C6（読み取り専用モード）、C12 |
| 4.7 | C1（固定文）、C2（要約の区切り）、C3（`readToolOutput` の区切り）、C6（`safety` の必須化）、C8（区切り） |
| 4.8 | C6、C7（`decideApproval`）、C8（taint） |
| 4.9 | C7（`audit-log.ts`）、C19 |
| 4.10 | C8、C19（警告: 安全設計と既存のエージェントの画面、ドメインイベント）、C21（解説の明記） |
| 4.11 | C6（ツールへの入力）、C9、C12（安全設計の run のストリーム）、C19（安全設計の開始・再開のルート、既存のエージェントのルート、`domain-stream` / `rag-stream` の出力） |
| 4.12 | C7、C12、C19 |
| 4.13 | C19（厳格スキーマ） |
| 4.14 | C10 |
| 4.15 | C10、C11、C12 |
| 5.1 | C5（`telemetry`）、C17（`withSpan`）、ワークフローの計装 |
| 5.2 | C17（`@ai-sdk/otel` の `gen_ai.*` 属性） |
| 5.3 | C12（`traceParent` の保存と継続）、C17（`withRunSpan`）、C19（`instrumentation.ts`） |
| 5.4 | C17（`redact.ts`、`recordContent`）、C18 |
| 5.5 | C17 |
| 5.6 | C17、C18 |
| 6.1 | C21（4-5 の解説） |
| 6.2 | C21（シナリオ 10 件以上、`docs:check`） |
| 6.3 | C21 |
| 6.4 | C21 |
| 6.5 | C21（3-4 の実測値: 階層型 2,433 / 単一 1,555 トークン、但し書き付き） |

### 実装時に確定する事項（スパイク）

research の S-1〜S-6 を最初の波で行い、結果で本 plan を改訂する。特に S-1（署名の検証経路）と S-5（回帰評価を変異テストに掛けられるか）は、
結果によって ADR-1 の防御の層の数と ADR-10 の確認方式が変わる。どちらも代替を ADR に書いてあるため、要件の充足は変わらない。

実測の結果（2026-12-16、タスク 1.3。証拠は research「スパイクの実測結果」）:

- S-1: `ai` 7.1.5 の `ToolLoopAgent` + `agent.stream` の再開は、入力・署名・承認 ID の改ざんと署名の欠落を `InvalidToolApprovalSignatureError` で拒み、ツールを実行しない。
  エラーは throw ではなくストリームの `error` パーツで届き、`ToolLoopAgent` の設定に渡した `onError` は呼ばれるが、`agent.stream()` の呼び出しの引数に渡した `onError` は呼ばれない。
  SDK は同じ承認の 2 回目の再開も実行するので、1 回限りの消費は台帳だけが担う。ADR-1 の多層の防御はそのまま採る（代替は不要）。
- S-2: 未実測（`GITHUB_TOKEN` がない）。公開文書では issue の作成は `issue_write`（`method: "create"`）。12.3 で実測する。
- S-3: Compose の Langfuse v4 は Basic `base64(公開鍵:秘密鍵)` だけを受け付けた（Bearer は 401 / 403）。ADR-8 の既定どおり。
- S-4: `serverExternalPackages` は不要。`web/next.config.ts` は変更しない（File Structure Plan を改訂した）。
- S-5: パッチ済みの runner は eval-suite の回帰評価で動くが、`@platform/ai-core/*` をソースへ alias する vitest 構成が要る。
  eval-suite の構成をそのまま使うと、`related: true` では「テストが実行されない」で止まり、`related: false` では killed 0・timeout 70 の空虚なスコア 97% になる。
  この時点では回帰評価の変異テストを採るとしたが、全対象を測った結果で記録方式に改めた（下の改訂）。
- S-6: `node:26.15.0-bookworm-slim` には git がないため、ハーネス用イメージで `apt-get` で入れる。読み取り専用のルート・`--network none`・非 root・`--cap-drop ALL`・`HOME=/work/home` で、
  `git init/add/commit/bundle` と `node --test` は動いた。作者（`GIT_AUTHOR_*` / `GIT_COMMITTER_*`）を渡さないと `git commit` が失敗する。

### 回帰評価の非空虚性の確認方式の改訂（2026-12-28、学習者の判断）

Requirement 3.8 の確認は、ADR-10 の代替（壊した変更と失敗の確認の記録）を採る。根拠は `packages/eval-suite/tests/regression/README.md` の表で、
gate の回帰評価を足すときは、壊して失敗を確かめた行を同じ変更で足す。回帰評価を対象にした変異テストは持たない。
M4 の制御ロジックの `mutate` としきい値 70 は、ai-core の単体テストに対する `mise run test:mutation` に適用する。

理由:

- 回帰評価は run 全体の約束を確かめるもので、各モジュールの分岐の一部しか通らない。回帰評価だけでは、10 ファイルの変異 2,028 件のうち検出は 855 件（うち timeout 5 件）で 42.2 だった。同じファイルの単体テスト側は 83.6。
- 手で壊した 21 件の変更は、すべて対応する回帰評価が検出した（2026-12-28 に当て直した）。
- `context/disclosure.ts` を通る回帰評価はない。このファイルは単体テストだけが守る。

測定（Stryker 10.2.0、並列 3、8 コアの macOS）。表はファイル群ごとに分け、timeout の余裕を 60 秒にして測った。
既定の 5 秒では、回帰評価側の生き残るはずの変異が負荷で timeout になり、検出に数えられた（`safety/approval-ledger.ts` は 52.0 が 71.8 に見えた）。

| ファイル | 単体テスト（killed / timeout / survived / no coverage） | スコア | 回帰評価（同） | スコア |
|---|---|---|---|---|
| `safety/approval-policy.ts` | 28 / 0 / 0 / 0 | 100.0 | 19 / 0 / 4 / 5 | 67.9 |
| `safety/approval-ledger.ts` | 149 / 1 / 27 / 0 | 84.7 | 92 / 0 / 48 / 37 | 52.0 |
| `safety/external-content.ts` | 173 / 6 / 21 / 0 | 89.5 | 24 / 5 / 124 / 48 | 14.4 |
| `mcp/risk.ts` | 45 / 0 / 0 / 0 | 100.0 | 21 / 0 / 20 / 4 | 46.7 |
| `context/compaction.ts` | 216 / 0 / 66 / 46 | 65.9 | 103 / 0 / 148 / 77 | 31.4 |
| `context/disclosure.ts` | 83 / 14 / 38 / 5 | 69.3 | 0 / 0 / 140 / 0 | 0.0 |
| `harness/feature-list.ts` | 148 / 1 / 19 / 1 | 88.2 | 84 / 0 / 50 / 35 | 49.7 |
| `harness/tools.ts` | 454 / 0 / 57 / 1 | 88.7 | 263 / 0 / 118 / 131 | 51.4 |
| `evals/graders.ts` | 119 / 0 / 9 / 1 | 92.2 | 84 / 0 / 34 / 11 | 65.1 |
| `evals/history.ts` | 256 / 0 / 42 / 0 | 85.9 | 160 / 0 / 98 / 41 | 53.5 |
| 10 ファイルの計 | 1671 / 22 / 279 / 54 | 83.6 | 850 / 5 / 784 / 389 | 42.2 |

設定のまま（timeout の余裕は指定しない）`mise run test:mutation` を通しで走らせると、`mutate` の全 35 ファイル・5,325 件で 84.54（42 分）だった。
このうち `safety/external-content.ts` の 13 件は、計測を入れたコードが単体テストの時間の上限 3,000 ms を超えたことだけで検出になった。
これを除くと 84.30（分けた測定は 84.29）で、しきい値の判定は timeout の余裕の指定に依存しない。

残る弱点:

- しきい値は run 全体にかかる。単独では `context/compaction.ts`（65.9）と `context/disclosure.ts`（69.3）が 70 に届かない。
- 合計のしきい値だけでは、小さいファイルの検出がなくなっても気づかない。承認方針、台帳、taint など 6 ファイルの検出が 0 になっても 71.69 で合格する。そのため、M4 の 10 ファイルには 1 つずつ 60 以上を求める（学習者の決定、2026-12-28。`scripts/check-mutation-floor.mjs` が Stryker の JSON のレポートを調べる）。
- 上の通しの実行は、時間の上限 3,000 ms の検査を使っていた。この検査は、計測を入れたコードでは Stryker の最初の全件実行を落とすことがあったので、入力を 4 倍にしたときの CPU 時間の伸びで判定する形に変えた。変えた後の通しの実行（2026-12-28、`cd2735c`）は 84.80（45 分、timeout 104 件）で、10 ファイルの下限も満たした。負荷が高く timeout が増えたので、timeout をすべて検出から除いても 82.85 になることを確かめた。

CI の制限時間: 変異は 3,342 件から 5,325 件、手元の実行時間（ファイル群ごとの合計）は 1,687 秒から 2,682 秒で、どちらも 1.59 倍になった。
CI のこれまでの最長の約 45 分に掛けた約 72 分に余裕を足し、`mutation.yml` のジョブの上限を 60 分から 100 分にする。
