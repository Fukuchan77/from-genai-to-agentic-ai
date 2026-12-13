# 06. AI・エージェントのセキュリティ

IPA の10大脅威 2026 では、「AIの利用をめぐるサイバーリスク」が組織編3位に初めて入りました。LLM 単体のリスクに加えて、**ツールを実行するエージェント**に特有のリスクを押さえる必要があります。

## OWASP Top 10 for LLM Applications 2025

| ID | リスク | 主な対策 |
|---|---|---|
| LLM01 | Prompt Injection（直接・間接） | 外部コンテンツを「データ」として隔離する、ツールの権限を分離する、出力を検証する |
| LLM02 | Sensitive Information Disclosure | 入力前のマスキング、出力の DLP |
| LLM03 | Supply Chain | モデルやプラグインの来歴を確認する |
| LLM04 | Data and Model Poisoning | 学習データ・RAG データの出所を管理する |
| LLM05 | Improper Output Handling | 出力を信頼しない（SQL・HTML・シェルへ渡す前にエスケープ・検証） |
| LLM06 | Excessive Agency | 最小権限、破壊的な操作には人の承認を挟む |
| LLM07 | System Prompt Leakage | システムプロンプトに秘密情報を入れない |
| LLM08 | Vector and Embedding Weaknesses | ベクトル DB にもテナント分離とアクセス制御をかける |
| LLM09 | Misinformation | 根拠の提示、人によるレビュー |
| LLM10 | Unbounded Consumption | トークン数・回数・コストの上限 |

## OWASP Top 10 for Agentic Applications 2026（2025-12 公開）

中心となる原則は **Least Agency（最小エージェンシー）**、つまりエージェントに必要以上の自律性と権限を与えないことです。

| ID | リスク | 設計上の対策 |
|---|---|---|
| ASI01 | Agent Goal Hijack | 指示とデータの分離、目標の逸脱を検知する |
| ASI02 | Tool Misuse and Exploitation | ツールごとの許可リスト、パラメータのスキーマ検証 |
| ASI03 | Identity and Privilege Abuse | エージェント専用の ID、ユーザー権限を丸ごと委譲しない |
| ASI04 | Agentic Supply Chain Vulnerabilities | MCP サーバー・プラグインの来歴確認、バージョン固定 |
| ASI05 | Unexpected Code Execution（RCE） | サンドボックス、ネットワーク遮断 |
| ASI06 | Memory and Context Poisoning | 長期メモリへの書き込みを検証し、出所を記録する |
| ASI07 | Insecure Inter-Agent Communication | エージェント間の相互認証（mTLS など）、メッセージ署名 |
| ASI08 | Cascading Failures | サーキットブレーカー、レート制限 |
| ASI09 | Human-Agent Trust Exploitation | 承認画面に根拠と影響範囲を明示する |
| ASI10 | Rogue Agents | キルスイッチ、振る舞いの監視 |

> 2026-06 に v2.01 へ更新されたとの二次情報があります。引用する際は genai.owasp.org の最新版を確認してください。

## Microsoft Agent Governance Toolkit（実在を確認済み）

- リポジトリ：https://github.com/microsoft/agent-governance-toolkit （ドキュメント：https://microsoft.github.io/agent-governance-toolkit/ ）
- 2026-04-02 に Microsoft Open Source Blog で発表され、リリースは v4.0.0 まで出ています。
- 機能：ポリシーの強制（fail-closed）、ゼロトラスト ID（DID / SPIFFE / mTLS）、実行サンドボックス、キルスイッチ、改ざんを検知できる監査ログ、MCP ゲートウェイ、SRE 向け機能（SLO、サーキットブレーカー）
- SDK：Python、TypeScript、.NET、Rust、Go
- **導入時の注意**
  - 構成要素の一部（Agent OS）は Public Preview です。旧 `agent-os-kernel` は非推奨になっています。
  - 「OWASP Agentic Top 10 を 10/10 カバー」はベンダーの自己申告です。
  - ライセンスは **MIT** です（2026-10-11 に LICENSE ファイルで確認）。
  - 似た名前の偽パッケージに注意し、README に明記された配布元だけを使ってください。

## ガードレールの全体像

```text
[ユーザー入力] ─> 入力ガードレール（Prompt Shields 等）
       │
       ▼
[LLM / エージェント] ── 外部コンテンツは「データ」としてタグ付けし、指示として扱わない
       │ ツール呼び出しの要求
       ▼
[ポリシーの強制（fail-closed）]
   ├─ エージェント専用 ID と最小権限（Entra Agent ID など）
   ├─ ツールの許可リストとパラメータのスキーマ検証
   ├─ 破壊的な操作は人の承認（Human-in-the-Loop）
   └─ レートとコストの上限、キルスイッチ
       │
       ▼
[監査ログ（改ざん検知付き）] ── 入力・ツール名・引数・結果・承認者を記録
```

> 旧版にあった「思考過程（Chain-of-Thought）を保存する」は、機密情報を含むおそれがあり、モデルによっては取得できません。**入力・ツール呼び出し・結果・承認の記録**を中心にしてください。

## 評価・レッドチーミングのツール

PyRIT（Microsoft。リポジトリは `Azure/PyRIT` から `microsoft/PyRIT` に移転）、garak（NVIDIA）、promptfoo（OWASP の LLM・Agentic 向けプラグインあり）、NeMo Guardrails、Meta の LlamaFirewall と Prompt Guard。
各ツールの最新版とライセンスは、それぞれの公式で確認してください（[references.md](references.md)）。

出典: https://genai.owasp.org/ ／ https://opensource.microsoft.com/blog/2026/04/02/introducing-the-agent-governance-toolkit-open-source-runtime-security-for-ai-agents/
