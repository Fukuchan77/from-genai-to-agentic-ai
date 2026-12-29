HEAD: 0b17c4f3212019551a5ca2c8080f9b009c0079f5

## Critique

### [MEDIUM] Runner の出力可能な task ID・件数がレポート／履歴スキーマの上限と一致していない
**Location**: packages/ai-core/src/evals/runner.ts:89-100  
**Issue**: `runEvalSuite` は任意形式・任意件数の `EvalTask.id` を受け入れるため、正常に完了した runner のレポートを新設の `parseReportFile` や Capability 履歴へ渡せない場合があります。  
**Evidence**: runner は重複だけを検査しています: `if (seen.has(task.id)) ...`; 一方でレポートは `taskId: taskIdSchema` と `tasks: listOf(taskReportSchema, MAX_MANIFEST_TASKS)` を要求します（`packages/ai-core/src/evals/schemas.ts:281,330`）。また、履歴は 1 run あたり最大 100 task に制限されています（`packages/ai-core/src/evals/history.ts:13,60-61`）。これは「システム境界を越えるデータは Zod スキーマで検証する」という規則にも反する不整合です（`.sdd/memory/constitution.md:120-121`）。  
**Confidence**: high  
**Proof**: `id: "Bad_ID"` の Capability task、または 1,001 件の Regression task を `runEvalSuite` に渡して完了させ、得た report を `{ report, trials: [] }` として `parseReportFile(JSON.stringify(...))` に渡す回帰テストを追加する。前者は ID、後者は task 数で現在失敗します。  
**Fix**: task ID と task 数の制限を共有定数・共有検証器へ移し、`runEvalSuite` の入力時に category ごとの上限（Capability は履歴の 100、全 report は 1,000）と `taskIdSchema` 相当の制約を強制する。これにより runner、report、history、manifest の契約を同一にする。  

### [MEDIUM] Runner が report schema では保存不能な Trial を「有効」として採点できる
**Location**: packages/ai-core/src/evals/runner.ts:126-145  
**Issue**: `execute` が返す Trial の runtime 検証が浅く、`finalText`、各 Transcript step、tool call の形を検証しないため、Code-based grader が合格にしても後続の report-file parser がその Trial を拒否します。  
**Evidence**: `isValidTrialResult` は `isRecord(raw.outcome)` と `Array.isArray(raw.transcript.steps)` までしか確認しません。一方、保存済み Trial は `outcome.finalText: z.string()`、各 step の `text: z.string()`、tool call の `name` と `risk` を必須とします（`packages/ai-core/src/evals/schemas.ts:303-324`）。Task / Trial / Transcript / Outcome を記録する要件（`specs/004-harness-evals-safety/spec.md:101`）および境界データの Zod 検証規則（`.sdd/memory/constitution.md:120-121`）に対し、生成側と読取側の契約が一致していません。  
**Confidence**: high  
**Proof**: Code grader が `outcome.state.done` だけを見る task を用意し、`execute` から `finalText: 1` または `transcript.steps: [{ toolCalls: [], text: 1 }]` を返すテストを追加する。runner は現在その trial を有効として採点できますが、同じ Trial を含む JSON は `parseReportFile` で拒否されます。  
**Fix**: runner 用の TrialResult Zod schema を導入し、`execute` の戻り値を完全に検証してから採点する。ファイル用 schema と共通の Trial 構造を再利用し、未記録を許す `input`／`state` だけは明示的に optional とする。  

### [MEDIUM] 読み込む report の Task と Trial の整合性を検証していない
**Location**: packages/ai-core/src/evals/schemas.ts:279-335  
**Issue**: `parseReportFile` は task 集計と Trial 記録を別々に形だけ検証するため、Trial が一件もないのに `pass` と記された completed report、別 task に属する Trial、重複した Trial index、`passed > trials` を受理します。  
**Evidence**: `reportFileSchema` は `tasks: listOf(taskReportSchema, ...)` と `trials: listOf(trialSchema, ...)` を独立して受理するだけです。さらに `renderReviewSheet` は task ID で Trial を filter し、存在しなければ `"No trials recorded."` を表示します（`packages/ai-core/src/evals/report.ts:123-129`）。これは SME 用出力に Transcript と Outcome の要約を含める要件（`specs/004-harness-evals-safety/spec.md:106`）を、改ざん済みの入力で満たさない状態です。外部ファイルの検証を求める規則（`.sdd/memory/constitution.md:120-121`）にも不十分です。  
**Confidence**: high  
**Proof**: 現在の `runOnce()` の JSON から `trials` を `[]` に置き換えたまま、report task を `{ trials: 1, passed: 1, successRate: 1, verdict: "pass" }` として `parseReportFile` に渡すテストを追加する。現在は受理され、SME sheet には `Automatic verdict: pass` と `No trials recorded.` が併記されます。  
**Fix**: top-level report-file schema に cross-record refinement を追加し、report task ID の一意性、Trial の task 所属、`(taskId, index)` の一意性と連続性、`passed <= trials`、`successRate === passed / trials`、failure index の範囲・一意性を検証する。予算切れで Trial が 0 件となる正当なケースは、`budget-exhausted` と整合する場合だけ許可する。  

## Verdict
REQUEST_CHANGES

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: the runner accepts task ids and counts that the report schema refuses | stands, lowered to LOW | Reproduced with a temporary test: `Bad_ID` passes in the runner and `parseReportFile` refuses the report. Task ids are written in this repository and have to match the manifest, whose schema has the same id rule. `runner.ts` is outside the task's boundary. Handed over to 21.2. |
| MEDIUM: the runner grades a trial whose shape the report schema refuses | stands, lowered to LOW | Reproduced: `finalText: 1` is graded `pass`. It takes an `execute` that breaks its own type; the only ones are written in this repository. Follow-up. |
| MEDIUM: the report's task totals and its trials are not checked against each other | stands, lowered to LOW | Reproduced: a report with `trials: []` is accepted, and the sheet says `Automatic verdict: pass` and `No trials recorded.`. The sheet shows the gap to its reader and decides nothing by itself. Handed over to 21.7, which writes the file. |

Verdict after adjudication: APPROVE_WITH_NOTES.
