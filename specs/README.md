# specs/ の読み方

`specs/curriculum/` は日本語カリキュラム本体で、spec の記録ではない。それ以外は 1 つの変更ごとの仕様と作業記録で、
**現行の設計の正本ではない**。現行の判断は [`.sdd/steering/`](../.sdd/steering/tech.md)、規範は
[`.sdd/memory/constitution.md`](../.sdd/memory/constitution.md)、解説は [`docs/`](../docs/README.md) にある。

完了した spec は [`archive/`](./archive/) に移してあり、各ディレクトリの `ARCHIVED.md` が現行の情報の置き場を示す。
コード・設定・文書は archive の spec を参照しない(憲章 1.2.0)。

| spec | 状態 | 主題 |
| --- | --- | --- |
| `archive/001-agentic-ai-platform` | アーカイブ済み | M1: 基盤、チャット、エージェント、構造化要約 |
| `archive/002-rag-and-workflows` | アーカイブ済み | M2: RAG とワークフロー |
| `archive/003-domain-agents` | アーカイブ済み | M3: ドメインエージェント |
| [`004-harness-evals-safety`](./004-harness-evals-safety/spec.md) | 実装済み（アーカイブ前） | M4: ハーネス、評価、安全設計 |
| [`005-hub-alignment`](./005-hub-alignment/spec.md) | 未実装（要件まで承認済み） | 統合ハブとの役割分担 |
| `archive/006-e2e-chromium-webkit` | アーカイブ済み | E2E を Chromium と WebKit に |
| `archive/007-genai-lab-import` | アーカイブ済み | genai-lab-ts の取り込み |
| `archive/008-secure-dev-import` | アーカイブ済み | secure-dev-roadmap の取り込み |

完了したら必要な情報を文書に書き、spec を `archive/` へ移して `ARCHIVED.md` を置く。
