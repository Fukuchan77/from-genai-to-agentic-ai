# モジュール一覧

19 モジュールの一覧と、解説の状態です。各フェーズで扱う成熟度の水準は、フェーズの文書に書きます。解説の読み方と書き方は [docs/README.md](../README.md) にあります。

19 モジュールすべての解説を提供しています。状態の「提供済み」は、解説の本文があり、`mise run docs:check` の対象であることを示します。

完成時点のタグは、実装の完成後に付けます。次の表にあっても、まだ付いていないことがあります。手元にあるタグは `git tag -l 'module/*'` で確かめられます。

## Phase 1 基礎編（M1）

扱う成熟度の水準: [phase-1.md](../phases/phase-1.md)

| モジュール | 解説 | 完成時点のタグ | 状態 |
|---|---|---|---|
| 1-0 導入: 生成 AI から Agentic AI へ | [1-0-intro.md](1-0-intro.md) | なし（解説のみ） | 提供済み |
| 1-1 開発環境とモダンスタック基盤 | [1-1-dev-environment.md](1-1-dev-environment.md) | `module/1-1` | 提供済み |
| 1-2 AI SDK v7 Core とツール呼び出し | [1-2-ai-sdk-core-and-tools.md](1-2-ai-sdk-core-and-tools.md) | `module/1-2` | 提供済み |
| 1-3 構造化出力と要約パイプライン | [1-3-structured-output-and-summaries.md](1-3-structured-output-and-summaries.md) | `module/1-3` | 提供済み |

## Phase 2 発展編（M2）

扱う成熟度の水準: [phase-2.md](../phases/phase-2.md)

| モジュール | 解説 | 完成時点のタグ | 状態 |
|---|---|---|---|
| 2-1 TypeScript ネイティブ RAG | [2-1-typescript-native-rag.md](2-1-typescript-native-rag.md) | `module/2-1` | 提供済み |
| 2-2 Advanced RAG | [2-2-advanced-rag.md](2-2-advanced-rag.md) | `module/2-2` | 提供済み |
| 2-3 5大ワークフローパターン | [2-3-workflow-patterns.md](2-3-workflow-patterns.md) | `module/2-3` | 提供済み |
| 2-4 エージェントデザインパターン | [2-4-agent-design-patterns.md](2-4-agent-design-patterns.md) | `module/2-4` | 提供済み |

## Phase 3 現場実践編（M3）

扱う成熟度の水準: [phase-3.md](../phases/phase-3.md)

| モジュール | 解説 | 完成時点のタグ | 状態 |
|---|---|---|---|
| 3-1 ACI と MCP | [3-1-aci-and-mcp.md](3-1-aci-and-mcp.md) | `module/3-1` | 提供済み |
| 3-2 ヘルプデスク・エージェント | [3-2-helpdesk-agent.md](3-2-helpdesk-agent.md) | `module/3-2` | 提供済み |
| 3-3 データ分析エージェント | [3-3-data-analysis-agent.md](3-3-data-analysis-agent.md) | `module/3-3` | 提供済み |
| 3-4 階層型リサーチエージェント | [3-4-hierarchical-research.md](3-4-hierarchical-research.md) | `module/3-4` | 提供済み |
| 3-5 要件定義書生成エージェント | [3-5-requirements-interview.md](3-5-requirements-interview.md) | `module/3-5` | 提供済み |
| 3-6 マーケティング支援エージェント | [3-6-marketing-support.md](3-6-marketing-support.md) | `module/3-6` | 提供済み |

## Phase 4 運用・品質編（M4）

扱う成熟度の水準: [phase-4.md](../phases/phase-4.md)

| モジュール | 解説 | 完成時点のタグ | 状態 |
|---|---|---|---|
| 4-1 コンテキストエンジニアリング | [4-1-context-engineering.md](4-1-context-engineering.md) | `module/4-1` | 提供済み |
| 4-2 長時間実行ハーネス | [4-2-long-running-harness.md](4-2-long-running-harness.md) | `module/4-2` | 提供済み |
| 4-3 Agent Evals | [4-3-agent-evals.md](4-3-agent-evals.md) | `module/4-3` | 提供済み |
| 4-4 安全設計とオブザーバビリティ | [4-4-safety-and-observability.md](4-4-safety-and-observability.md) | `module/4-4` | 提供済み |
| 4-5 総合演習: アーキテクチャ選定 | [4-5-architecture-selection.md](4-5-architecture-selection.md) | なし（解説のみ） | 提供済み |
