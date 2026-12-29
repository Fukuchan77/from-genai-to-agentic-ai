HEAD: 78c261915ba44c04a06d2cea3b2865685b9c1188

## Critique
指摘なし。確認した `ai@7.1.16` の実装では、provider の `ReadableStream` 読み取り失敗時に `onStepError` が await された後で元の例外を使って stream が error になります。`ToolLoopAgent` は constructor の `onStepError` を除去せず `streamText` へ転送します。今回の `finalise` は初回結果を固定し、abort/timeout を error より優先するため、リトライ済みエラー・拒否ツール呼び出し・ツール結果のエラー経路で二重確定しません。`guarded-agent.ts` のテストも直接読み取り・UI stream・途中まで完了したステップ・abort/timeout 優先・observer 一回をカバーしています。

## Verdict
APPROVE

## Adjudication

No findings to adjudicate.

Verdict after adjudication: APPROVE.
