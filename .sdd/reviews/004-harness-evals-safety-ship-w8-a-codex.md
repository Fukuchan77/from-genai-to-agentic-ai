HEAD: 5da5f3b9d22c592209f0269650890aefd1c218a6

## Critique
### [MEDIUM] `onRecord` が会話履歴・送信済みの要約メッセージを破壊できる
**Location**: packages/ai-core/src/context/compaction-step.ts:90
**Issue**: `onRecord` には浅い配列コピーしか隔離されず、コールバックがメッセージ要素やその `content` を変更すると、失敗時の元履歴と compaction 後にモデルへ渡す履歴の両方を変更できます。
**Evidence**: `compact([...messages])` は外側の配列だけをコピーし、`const result = outcome.status === "compacted" ? { messages: [...outcome.messages] } : undefined;` も同様に要素を共有したまま `report(onRecord, outcome)` を呼びます（`packages/ai-core/src/context/compaction-step.ts:90-94`）。したがって `onRecord` が `outcome.messages.at(-1).content` を書き換えると、`result.messages` と元の `messages` の同じオブジェクトが書き換わります。これは要約失敗時に「元の会話履歴を変更せずに保持」する要件（`specs/004-harness-evals-safety/spec.md:69`）および「直近のメッセージで置き換える」要件（`specs/004-harness-evals-safety/spec.md:64`）に反します。既存テストは配列長だけを変更しており、ネストしたメッセージの共有を検査していません（`packages/ai-core/src/context/compaction-step.test.ts:301-308`）。
**Confidence**: high
**Proof**: `onRecord` で `outcome.messages.at(-1)!.content = "corrupted"` と変更するテストを追加し、要約成功時の `result.messages` と、要約器が失敗した場合の入力 `messages` の末尾が元の本文のままであることを検証してください。現状では双方が `"corrupted"` になります。
**Fix**: `onRecord` には、実行に使うメッセージと共有しない深いスナップショットを渡してください。少なくとも、結果・入力履歴と共有されるメッセージ要素および `content` を複製した記録用 outcome を作り、コールバックから実行用履歴へ到達できないようにしてください。

### [MEDIUM] 外部コンテンツ宣言の網羅テストは CommonJS 経由の生 AI SDK ツールを見逃す
**Location**: packages/ai-core/src/safety/external-content-declarations.test.ts:304
**Issue**: `require("ai")` で取り出した `tool` / `dynamicTool` は走査対象にならないため、宣言表にも `buildToolSet` の安全関門にも通らない生ツールを、テストが緑のまま追加できます。
**Evidence**: AI SDK の生ビルダー検査は `ImportDeclaration`、`Export*Declaration`、`ImportExpression` の場合だけ実行されます（`packages/ai-core/src/safety/external-content-declarations.test.ts:304-323`）。そのため `const { tool } = require("ai"); tool({ ... })` は `defineAciTool` の呼び出し数にも `unfollowed` にも現れません。これは task 25.1 の「表にないツールが見つかったら失敗」と「AI SDK の `tool` の直接の利用は失敗」という完了条件・実装注記（`specs/004-harness-evals-safety/tasks.md:1228-1229`, `specs/004-harness-evals-safety/tasks.md:1240`）を満たしません。また、プロジェクト規則はツールを `defineAciTool` で定義することを要求しています（`AGENTS.md:54`）。この抜け道で追加されたツールは、外部コンテンツの区切り・taint・承認経路を持たないまま実装され得ます。憲章も全ツールへのリスク区分とサーバー側承認を要求しています（`.sdd/memory/constitution.md:133-138`）。
**Confidence**: high
**Proof**: `does not accept code that ...` の表に `["loads a raw AI SDK tool through CommonJS", 'const { tool } = require("ai"); tool({});']` を追加し、`scanSources(...)` が `unfollowed` を返すことを要求してください。現状では空配列となり、テストは失敗します。
**Fix**: `require("ai")` および `require("@ai-sdk/...")` の静的呼び出しも検出し、名前空間・分割代入を含めて失敗させてください。`createRequire` などの別名経由も扱えないなら、このテストの対象ディレクトリでは非 ESM の AI SDK 読み込みを明示的に禁止し、その禁止を AST テストで検証してください。

## Verdict
REQUEST_CHANGES

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: `onRecord` can change the messages | stands, lowered to LOW | Reproduced: replacing `content` of a reported message changes both the messages sent and the input. The outcome is typed `readonly` and only the platform's own code supplies the callback, so it takes a cast. Follow-up. |
| MEDIUM: the scan misses `require("ai")` | stands, lowered to LOW | True of the scan. `ai-core` is an ES module package and has no `require(` in its non-test source, so the pattern does not occur today. Follow-up. |

Verdict after adjudication: APPROVE_WITH_NOTES.
