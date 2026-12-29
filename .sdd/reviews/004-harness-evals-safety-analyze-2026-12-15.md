# 004-harness-evals-safety — 成果物の整合性分析（/sdd-analyze）と修正（/sdd-remediate）

- 日付: 2026-12-15
- 対象: spec.md、plan.md、tasks.md、traceability.md、憲章 1.2.0
- 閾値: medium
- 実施者: tasks.md を書いたセッション自身（独立したレビューではない）。修正後の tasks.md は、別のレビュー担当による確認を受けていない

## 結果

| 回 | CRITICAL | HIGH | MEDIUM | LOW |
|---|---|---|---|---|
| 分析（修正前） | 0 | 2 | 6 | 4 |
| 再分析（修正後） | 0 | 0 | 0 | 0 |

要件の網羅: 64/64（100%）。要件に結び付かないタスク: 0。憲章の MUST 違反: 0。

## 指摘と修正

| ID | 重大度 | 内容 | 根拠 | 修正 | 修正後 |
|---|---|---|---|---|---|
| H-1 | HIGH | ハーネスの検証は 60 秒まで許すが、`markFeaturePassing` はツールなので既定 15 秒で打ち切られる。ツール側の設定では延ばせない | `aci/define-tool.ts` の `effectiveToolTimeoutMs`（`Math.min`）、`config/defaults.ts` の `toolTimeoutMs: 15_000` | 17.6 でハーネス用の runtime の上限を検証の上限より長くし、時間切れの後の `passes` 更新を禁止。17.8 が使う | 解消 |
| H-2 | HIGH | 監査ログとトレースの伏せ字が `detectCredentialShapes` を前提にしているが、この関数は種類だけを返し、値も位置も返さない | `helpdesk/credentials.ts`（"returns the kinds found, never the values"） | 7.3 に `redactCredentialShapes` を追加。14.1 は 7.3 に依存して使う | 解消 |
| M-1 | MEDIUM | `/api/mcp/compare` をストリームのルートとして扱っていたが、計測値だけの JSON を返す | `app/api/mcp/compare/route.ts` の `Response.json` | 20.8 は JSON の `injectionWarnings` で警告を返し、20.10 が表示する | 解消 |
| M-2 | MEDIUM | `zod` を持つのは `ai-core` だけなのに、web の API、評価の CLI、`harness:run` のスキーマを作るタスクがない | 各 `package.json`、`node_modules` に `zod` がない | 15.6、18.8、17.10 がスキーマを定義し、20.3、20.4、21.7、22.2 が使う | 解消 |
| M-3 | MEDIUM | `eval:capability --task` の部分実行もベースラインに入り、1 課題だけの 3 回の合格で飽和になりうる（3.12 は全タスクが条件） | tasks 21.7、18.6 | 21.7 で部分実行は追記も飽和判定もしない | 解消 |
| M-4 | MEDIUM | 会話管理エンジンで `state` / `semantic` を選ぶと write のツールが入るが、承認ゲートと DB の用意が書かれていない | tasks 11.4、11.6、22.1 | 11.6 にゲートの結合、22.1 に DB の接続を追加 | 解消 |
| M-5 | MEDIUM | 18.5 が表示する `unknown` の件数と過剰トリガーの印を集計するタスクがなく、`saturated` を決める場所も不明 | tasks 18.4、18.5、plan の `EvalReport` | 18.4 が集計し、`saturated` は 21.7 が決める | 解消 |
| M-6 | MEDIUM | 11.6 のスキーマの説明文が崩れていた（直前の R3 の修正で混入） | tasks 11.6 | 文を修正 | 解消 |
| L-1 | LOW | 大タスク 2、3、9 の `_Depends:_` に、サブタスクの外部依存が抜けていた | 機械検査 | 追記 | 解消 |
| L-2 | LOW | 規約の例外一覧に 23.2 の `plan.md` がなかった | tasks 冒頭 | 追記 | 解消 |
| L-3 | LOW | `HARNESS_IMAGE` を変えても `harness:build` は固定名で作る。16.5 はイメージ名の受け取り方を書いていない | tasks 16.4、16.5、22.2 | 16.4 が `HARNESS_IMAGE` の名前で作り、16.5 がイメージ名を受け取り、22.2 が同じ名前を渡す | 解消 |
| L-4 | LOW | 憲章が参照する `tests/repo/no-spec-references.test.ts` は存在せず、実体は `scripts/no-spec-references.test.mjs`（M4 より前からの誤り） | `git ls-files` | タスク 1.1（憲章の改正 1.3.0）の完了条件に追加 | 解消（憲章の本文は 1.1 の実装で直る） |

## plan.md との差

plan.md は承認済みのため変更していない。H-1、H-2、M-1、M-2、M-5 の補足は tasks.md 冒頭の規約に一覧がある。

## 検査

- 構造検査: `majors=25 subs=112 requirements=64 covered=64 missing=[]`、`problems: 0`
- 大タスクの境界と依存がサブタスクを覆うか: 不一致 0
- `traceability.md`: 64 行
- コードの変更はないため `mise run gate` は実行していない
