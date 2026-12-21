HEAD: 0c5653630c2cb6e2f4526d90524d9add51a35cd5

## Critique
### [HIGH] 承認ゲート要件と `toTool` 実行印を任意のプロセス内コードが偽造できる (prior: partially resolved)
**Location**: packages/ai-core/src/aci/define-tool.ts:43
**Issue**: write/destructive ツールは実際の承認ゲートも `buildToolSet` も経ずに実行可能で、8.2 が要求する安全関門を満たしていません。
**Evidence**: タスク 8.2 は「`AciTool.toTool` は `buildToolSet` のモジュール内の印なしに write / destructive のツールを変換せず」「**印を外から渡す手段はない**」と定めています（`specs/004-harness-evals-safety/tasks.md:323`）。しかし実装は `Symbol.for("@platform/ai-core/aci/built-runtimes")` で取得できる `globalThis` 上の `WeakSet` を印にし（`define-tool.ts:43-51, 53-72`）、`builtRuntimes.has(runtime)` だけで変換を許可します（`define-tool.ts:380-388`）。任意の同一プロセス内コードは `globalThis[Symbol.for(...)]` からその `WeakSet` を取得して `runtime` を `add` できます。加えて、ゲートの検証は `typeof runtime.gate.approvalIdOf === "function"` だけです（`define-tool.ts:269-279`）し、関門も `runtime.gate === undefined` だけを判定しています（`tool-set.ts:63-70`）。従って `{ approvalIdOf: () => undefined }` という偽オブジェクトでも write ツールを登録・実行できます。なお、`mcp/connect.test.ts` は現在の 8.2 `_Boundary:_` に明記されているため（`tasks.md:319`）、承認済みの境界拡張として境界違反ではありません。
**Confidence**: high
**Proof**: `define-tool.test.ts` に、`Reflect.get(globalThis, Symbol.for("@platform/ai-core/aci/built-runtimes")) as WeakSet<object>` へ runtime を `add` してから write ツールの `toTool(runtime)` が成功することを示す回帰テストを追加する。別途、`buildToolSet([writeTool], {}, { clock, toolTimeoutMs: 100, gate: { approvalIdOf: () => undefined } })` の `execute` が承認なしで成功することをテストする。
**Fix**: `globalThis` と `Symbol.for` を安全能力の保管先に使わず、外部から取得・追加できないモジュール私有の能力に置き換える。さらに `ApprovalGateHandle` を構造的な `approvalIdOf` 関数ではなく、C7 が発行したものだけを検証できる名目的・実行時ブランド付きハンドルにし、`buildToolSet` がその真正性を必ず検査する。

### [MEDIUM] tracing を有効化した後に無効化してもエクスポートが止まらない
**Location**: packages/ai-core/src/observability/tracing.ts:48
**Issue**: 既に有効なプロバイダーがあるプロセスで `startTracing({ enabled: false })` を呼ぶと、グローバル tracer/context が無効化されず、その後のスパンが既存エクスポーターへ送られ続けます。
**Evidence**: `startTracing` は無効設定で直ちに `return DISABLED_HANDLE` します（`tracing.ts:48-50`）が、既存の `activeProvider`、`trace`、`context` を停止するのは有効ハンドルの `shutdown()` か、次の有効な開始時だけです（`tracing.ts:62-66, 82-95`）。これは「トレース収集が無効な状態、THE プラットフォーム SHALL トレース収集先への通信を一切行わない」という Req 5.6（`spec.md:150`）に反します。テストも「enabled start の後」をうたっていますが、実際には fresh module で無効設定しか開始していません（`tracing.test.ts:228-234`）。
**Confidence**: high
**Proof**: 記録用 exporter で `startTracing(enabledConfig(), { exporter })` を呼び、shutdown 前に `startTracing({ enabled: false })` を呼ぶ。その後 `trace.getTracer("probe").startSpan("after-disabled").end()` を実行して最初の handle を shutdown すると、現実装では `after-disabled` が exporter に届く。
**Fix**: 無効設定への遷移時に既存 provider のグローバル登録を直ちに解除し、保留済みのバッチが無効化後に送信されないよう provider/processor の停止方針を明示する。上記の enabled → disabled 回帰テストを追加して、無効化後の span が記録・送信されないことを固定する。

## Verdict
REQUEST_CHANGES
## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| HIGH: the `toTool` mark and the gate handle can be forged by code in the same process | escalated, then accepted as design by the user | `define-tool.ts` keeps the mark in a `globalThis` WeakSet like the existing `definedTools`, and its comment says code already in the process is trusted. A module-private mark would break sharing between bundle copies of `ai-core`. The user chose to keep the design (2026-12-19). The task text "印を外から渡す手段はない" holds for callers of the public API, not for code that reads `globalThis`. |
| MEDIUM: `startTracing({ enabled: false })` after an enabled start keeps exporting | stands, resolved (2026-12-21) | `tracing.ts` returned `DISABLED_HANDLE` before touching `activeProvider`. Fixed: a disabled start now detaches the globals and closes the export gate of every provider not yet shut down, so buffered spans are discarded; three regression tests in `tracing.test.ts`. Fix re-reviewed in `004-harness-evals-safety-ship-w4-tracing-fix-codex.md` (round 1, one MEDIUM fixed) and `004-harness-evals-safety-ship-w4-tracing-fix-r2-codex.md` (APPROVE). |

Verdict after adjudication: APPROVE_WITH_NOTES.
