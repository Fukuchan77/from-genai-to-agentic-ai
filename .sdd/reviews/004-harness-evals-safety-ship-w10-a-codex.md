HEAD: 0b17c4f3212019551a5ca2c8080f9b009c0079f5

## Critique
### [MEDIUM] `onRecord` と `signal` が承認済みのファクトリー契約に宣言されていない
**Location**: packages/ai-core/src/context/memory/agent-memory.ts:45
**Issue**: 後続の会話管理 run が依存する `onRecord` と `signal` を公開 `AgentMemoryDeps` に追加している一方、C4 の承認済みインターフェースには両方がなく、設計契約と実装が乖離しています。
**Evidence**: 実装は `readonly onRecord?: CompactionStepOptions["onRecord"]` と `readonly signal?: AbortSignal` を受け取り、`createCompactionStep` へ渡しています。一方、plan の C4 は `createAgentMemory(... deps: { db?; embedding?; summarizer?; entry; clock })` のみを定義しています（`specs/004-harness-evals-safety/plan.md:122`）。これは C2 の Compaction 記録・中断の契約を C4 経由で利用可能にする公開 API 変更であり、型で境界を固定する原則にも反します（`.sdd/memory/constitution.md:116-125`）。
**Confidence**: high
**Proof**: `AgentMemoryDeps` を plan.md:122 の依存だけで再定義した型チェック用テストを作成し、現在の `createAgentMemory` 呼び出し側が `onRecord` または `signal` を渡すと契約上表現できないことを確認する。
**Fix**: `onRecord` と `signal` の目的・失敗時の扱い・run の中断シグナルとの結合責任を C4 の `createAgentMemory` の `deps` 契約へ明記し、この変更を許すよう task 11.5 の Boundary を更新する。計画変更を行わない場合は、これらの公開依存を追加せず既存契約に収める。

## Verdict
REQUEST_CHANGES

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: `onRecord` and `signal` are not in the plan's `createAgentMemory` contract | stands, lowered to LOW; the plan text is the learner's decision | Confirmed by reading: both are optional and are passed unchanged to `createCompactionStep`, which already has them. Nothing the plan names is changed or removed. Without them the callers of 11.6 and 15.2 could not receive the compaction records or cancel the summarizer. Decided by the learner (2026-12-23): the two fields are now in C4 of plan.md. |

Verdict after adjudication: APPROVE_WITH_NOTES.
