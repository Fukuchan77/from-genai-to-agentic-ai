# Phase 4 運用・品質編: Agentic AI のハーネス工学と Evals

Phase 4 はマイルストーン 4（M4）で提供します。学習設計は [curriculum の Phase 4](../../specs/curriculum/phase-4.md) にあります。

## フェーズの目標

エージェントを**長く動かし、測り、止める**ための仕組みを作ります。Phase 3 までの部品（ファイル操作やヘルプデスクのツールなど）の上に、新しいエージェントとハーネスを組み立てます。Phase 3 の各エージェントに、承認ゲートや Compaction を後付けするわけではありません。このフェーズを終えると、次のことができます。

- 長い会話や大きなツール出力があっても、モデルに渡す文脈を小さく保てる（4-1）。
- 1 回の会話に収まらない作業を、検証テストを根拠に進め、セッションをまたいで引き継げる（4-2）。
- エージェントの良し悪しを、過程ではなく実行後に残った結果で測り、回帰を品質ゲートで止められる（4-3）。
- 取り消せない操作の前に人の承認を挟み、1 回の実行をトレースで追える（4-4）。
- 新しい要件に、単一プロンプト、ワークフロー、自律型エージェントのどれを採るかを、根拠を示して決められる（4-5）。

## 扱う成熟度の水準

IBM の3段階成熟度モデル（Generative AI / AI Agents / Agentic AI）のうち、Phase 4 は次の水準を扱います。

| 水準 | Phase 4 での扱い |
|---|---|
| Level 1: Generative AI | 前提です。4-5 では、単一プロンプトで足りる要件を見分ける対象として、もう一度扱います |
| Level 2: AI Agents | 前提です。4-3 の評価は Phase 3 のヘルプデスクも課題にし、4-4 のエージェントは Phase 3 のファイル操作とヘルプデスクのツールを使います |
| Level 3: Agentic AI | **Phase 4 の主な水準です。** 4-2 のハーネスは、実装、検証、引き継ぎをセッションをまたいで繰り返します。4-4 のエージェントは、承認ゲートの下で `write` と `destructive` のツールを使い、環境の状態を変えます。7段階の閉ループの各段をどのモジュールで作るかは、[1-0 の対応表](../modules/1-0-intro.md)にあります |

自律の度合いを上げても、制御をモデルに任せきりにはしません。何セッション動かすか、機能が合格したか、承認が要るかを決めるのは、どれもコードです。

## 学習の流れ

| 順 | モジュール | 内容 | 実装の所在 |
|---|---|---|---|
| 1 | [4-1 コンテキストエンジニアリング](../modules/4-1-context-engineering.md) | システムプロンプトの適正高度、Compaction、3 種のメモリ、段階的開示 | `packages/ai-core` の `context`、`mise run context:compact` |
| 2 | [4-2 長時間実行ハーネス](../modules/4-2-long-running-harness.md) | Initializer → Worker、検証に基づく `passes` の更新、コンテナでの隔離と書き出し | `packages/ai-core` の `harness`・`sandbox`、`mise run harness:build`・`harness:run` |
| 3 | [4-3 Agent Evals](../modules/4-3-agent-evals.md) | 評価の 4 要素、グレーダー、Capability と Regression、飽和と卒業、変異テスト | `packages/ai-core` の `evals`、`packages/eval-suite`、`mise run eval:*` |
| 4 | [4-4 安全設計とオブザーバビリティ](../modules/4-4-safety-and-observability.md) | ブラスト半径、承認ゲート、外部コンテンツの扱い、監査ログ、OpenTelemetry のトレース | `packages/ai-core` の `safety`・`observability`、`apps/web` の `/safety` |
| 5 | [4-5 総合演習: アーキテクチャ選定](../modules/4-5-architecture-selection.md) | 判断フローと 14 件の演習シナリオ。解説のみ | なし（1-2〜4-4 の実装を参照） |

Phase 4 で加わる画面は、4-4 の `/safety` だけです。4-1〜4-3 はコマンドとテストで動かします。4-5 はこれまでのモジュールを判断の材料にするので、最後に読みます。

## 必要な環境

どのモジュールにも、`mock` だけで進められる手順があります。それ以外の手順に要るものは次のとおりです。

| モジュール | `mock` 以外の手順に要るもの |
|---|---|
| 4-1 | Ollama か、プロバイダの API キー。セマンティックメモリか外部状態を選ぶときは Docker の Postgres |
| 4-2 | **Docker（必須）** と、`mise run harness:build` で作るイメージ。加えて Ollama か、プロバイダの API キー。E2B だけでは実行できません |
| 4-3 | Ollama か、プロバイダの API キー。Judge を観察する手順には Ollama が必要 |
| 4-4 | Docker の Postgres と、Ollama かプロバイダの API キー。トレースを見るときは Docker の Langfuse、issue の作成を試すときは `GITHUB_TOKEN` |
| 4-5 | なし |

正確な条件は、各解説のハンズオン手順に書いてあります。

## 共通の約束

- 品質ゲート（`mise run gate`）は `mock` で動き、API キー・Docker・ネットワークを必要としません。エージェントの回帰評価も gate に含まれます。緑が保証するのは制御フローと規則の正しさで、**実モデルの能力は保証しません。**
- 実モデルの評価は、`mise run eval:capability`（課題の合否）と `mise run test:local`（Ollama での観察）で、手動で行います。CI には含めません。
- コンテナの実機確認は `mise run test:container` が行います。Docker がなければ理由付きでスキップされ、**スキップは合格に数えません**。
- LLM が生成したコードは、ホストでは実行しません。コンテナがなければ、ハーネスは起動しません。
- 実モデル、Docker、Langfuse を使う手順には、通しでは確かめていないものがあります。範囲は、各解説の「確認できていないこと」に書いてあります。
- 各解説は「本番ではどう作るか」の節で、ハブの手法ページへのリンクを示します（文書は転載しません）。認証・認可、承認待ちの永続化、中断からの再開、複数インスタンスは対象外です。
- 解説の書き方と検査は [docs/README.md](../README.md) にあります。
