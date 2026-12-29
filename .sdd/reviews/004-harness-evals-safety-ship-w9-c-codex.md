HEAD: 4288d2ffca6f4c233c26806323721d33af7a3c70

## Critique
### [MEDIUM] Transcript のネストしたツール入力を読取側が改ざんできる
**Location**: packages/ai-core/src/evals/transcript.ts:35-39
**Issue**: `result()` が返す Transcript は外側しか freeze されないため、呼び出し側がネストした `input` を変更すると、後続の grader や SME 出力が改ざん後の実行記録を読む。
**Evidence**: `Object.freeze({ name, input: copyInput(input), risk })` は `input` 自体を freeze せず、テストは `"is frozen, so one reader cannot change what the next one sees"` としている一方で `input` の変更可能性を検証していない。C15 は Evals core が「評価の 4 要素の型…レポート」を所有すると定め、Transcript は Trial の記録である。`specs/004-harness-evals-safety/plan.md:268-279`
**Confidence**: high
**Proof**: `onStepEnd(stepWith({ nested: { value: "original" } }))` 後に run を終了し、最初の `observer.result().transcript.steps[0].toolCalls[0].input` の `nested.value` を変更してから再度 `observer.result()` を読むテストを追加する。現在は 2 回目の結果が変更後の値になり、記録が不変でないことを示す。
**Fix**: `copyInput` が返すクローンを JSON 相当の配列・プレーンオブジェクトまで再帰的に freeze するか、変更可能な非 JSON 値を `UNCOPYABLE_INPUT` に正規化し、ネストした入力の改ざんが後続の `result()` に影響しない回帰テストを追加する。

### [LOW] 自動拒否されたツール呼び出しの Transcript 忠実性が未確認
**Location**: packages/ai-core/src/evals/transcript.test.ts:200-248
**Issue**: 「承認待ちで実行されない」呼び出しは検証しているが、実際に policy が `denied` を返す非対話 run の呼び出しが Transcript に残ることは検証していない。
**Evidence**: 対象テストは `interactive: true` を渡しており、`"records a destructive call that is held for approval and never runs"` を確認するだけである。一方、実際の拒否分岐は `return input.interactive ? "user-approval" : { type: "denied", ... }` である。`packages/ai-core/src/evals/transcript.test.ts:228-247`、`packages/ai-core/src/safety/approval-policy.ts:30-36`
**Confidence**: high
**Proof**: 同じ destructive tool を `interactive: false` で実行し、実行関数が呼ばれず、Transcript に `{ name, input, risk: "destructive" }` が残ることを検証する。このケースが通れば、拒否 run に対する Transcript の忠実性を確認できる。
**Fix**: 非対話 policy による `denied` ケースを Transcript の統合テストへ追加し、拒否された呼び出しも過剰トリガー判定用に記録されることを明示的に固定する。

## Verdict
REQUEST_CHANGES

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: a reader can change a nested tool input of the transcript | stands, lowered to LOW | Reproduced with a temporary test: the second `result()` shows the changed value. The input is typed `unknown`, so it takes a cast; the shipped graders and report read only the names and risk classes. The copy does isolate the record from the run. Follow-up. |
| LOW: a denied call in a non-interactive run is not tested | behavior confirmed; test gap stands, LOW | A temporary test with `interactive: false` showed the denied calls in the transcript with input and risk, and the tool never ran. Follow-up. |

Verdict after adjudication: APPROVE_WITH_NOTES.
