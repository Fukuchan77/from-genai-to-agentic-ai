HEAD: 0ca08ec028aef34e6e9549649197b0a9b6f3d351

## Critique
### [MEDIUM] 置換済みプロバイダーの保留バッチが無効化後にも送信される
**Location**: packages/ai-core/src/observability/tracing.ts:77
**Issue**: enabled→enabled の置換で先行プロバイダーの gate が追跡対象から外れるため、そのハンドルを無効化後に shutdown するとトレース収集先へ送信され得ます。
**Evidence**: Req 5.6 は「`WHILE トレース収集が無効な状態、THE プラットフォーム SHALL トレース収集先への通信を一切行わない。`」と定めています。ですが、置換時は `if (activeProvider !== undefined) disableGlobals();`（77行目）が `closeActiveExport` を `undefined` にし（112行目）、次の provider の gate のみを `closeActiveExport` に登録します（81〜83行目）。その後の無効化は `closeActiveExport?.()`（56行目）だけなので、置換前 provider の exporter gate は開いたままです。
**Confidence**: high
**Proof**: `first = startTracing(enabledConfig(), { exporter: firstExporter })` の後に span を終了してバッファし、`second = startTracing(enabledConfig(), { exporter: secondExporter })`、`startTracing({ enabled: false })`、`await first.shutdown()` の順に実行する回帰テストを追加する。現状では `firstExporter` が buffered span を受け取るため、`expect(firstSpans).toHaveLength(0)` が失敗する。
**Fix**: 有効な provider ごとの export gate を shutdown まで追跡し、disabled start 時に現行 provider だけでなく未 shutdown の全 provider の gate を閉じる。各ハンドルの `shutdown()` は従来どおり対応する provider を解放し、enabled→enabled の通常の置換時には gate を閉じない。

## Verdict
REQUEST_CHANGES## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: a provider replaced by an enabled start keeps its gate open after a disabled start | stands, fixed | The proof test (`discards spans buffered by an earlier replaced provider when tracing is disabled`) failed on the round-0 fix: the first exporter received the buffered span. `tracing.ts` now keeps every gate not yet shut down in `openExportGates` and a disabled start closes them all; the test passes. |

Verdict after adjudication: REQUEST_CHANGES (fixed; re-reviewed in `004-harness-evals-safety-ship-w4-tracing-fix-r2-codex.md`).
