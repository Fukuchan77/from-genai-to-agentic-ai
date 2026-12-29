HEAD: 4288d2ffca6f4c233c26806323721d33af7a3c70

## Critique
### [HIGH] 最終セッションで既合格の機能を壊しても、全件合格として終了できる
**Location**: packages/ai-core/src/harness/worker.ts:297  
**Issue**: Worker が未完了機能を `markFeaturePassing` する前に既合格機能の実装を壊すと、セッション開始時の検証以後は既合格機能を再検証しないため、将来の制御側が全 `passes: true` を見て誤って完了・エクスポートできます。  
**Evidence**: Req 2.2 は Worker セッション開始時に合格済み機能を検証して退行を `false` に戻すことを要求し（`specs/004-harness-evals-safety/spec.md:81`）、C14 はハーネスが「退行検証」と「エクスポート」を所有すると定めています（`specs/004-harness-evals-safety/plan.md:260`）。しかし実装は開始時だけ `resetRegressions(params)` を呼び（`worker.ts:292-295`）、Worker 実行後は canonical な feature list / tests を戻すだけで（`worker.ts:302-305`）、既合格機能の検証をしません。`writeFile` は通常の実装ファイルを制限せず、Worker は既合格機能を壊せます。これは「制御ロジックを壊した変更で落ちる非空虚なテスト」を求める憲章（`.sdd/memory/constitution.md:97-98`）および実行全体の不変条件を検証する規約（`.sdd/steering/tech.md:163-164`）にも反します。なお、`git grep -n 'runWorkerSession' HEAD` では現時点で `worker.ts` と `worker.test.ts` 以外の呼び出しはなく、task 17.10 の controller は未実装です。そのため現在は未露出ですが、task 17.10 が定義する「全項目が true なら all-passed」で直ちに顕在化します。  
**Confidence**: high  
**Proof**: `add: true, sub: false` の workspace で、Worker に `src/add` を壊す `writeFile` と `markFeaturePassing({ featureId: "sub" })` を実行させ、`sub` の検証は成功・`add` の検証はその後失敗するようにした回帰テストを追加してください。完了後に `passes` が両方 `true` のままではなく、`add` が `false` へ戻り退行として progress log に残ることを要求します。現状では post-run の `add` 検証がないため失敗します。  
**Fix**: `all-passed` を返す／エクスポートする前に、全 `passes: true` 機能を canonical tests で再検証し、失敗を `false` と退行ログへ反映してください。最小変更なら、Worker が最後の未完了機能を合格にした後に `resetRegressions` 相当を実行し、退行があれば完了状態にしないようにします。task 17.10 側にも、この最終検証を省略できない統合テストを置いてください。

## Verdict
REQUEST_CHANGES

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| HIGH: a feature broken in the last session is still reported as passing | mechanism stands; escalated, decided by the learner (2026-12-23) | Confirmed by reading: `resetRegressions` runs only before the agent. The session does what requirement 2.2 asks, and nothing calls it yet; the wrong `all-passed` would come from the control loop of task 17.10. Decision: 17.10 verifies every passing feature again before it ends and exports, resets what fails and goes on. Written into plan.md (C14, error handling) and into 17.10 (done-when and prove). |

Verdict after adjudication: APPROVE_WITH_NOTES (nothing to change in 17.8).
