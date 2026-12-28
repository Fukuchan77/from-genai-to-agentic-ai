# Act Phase — harness-evals-safety（Milestone 4）

## Check Phase Summary

128 タスクがすべて完了し、gate と E2E（506 件）はローカルでも CI でも緑である。一方、PR #169 は未マージで、CodeQL が high 8 件で失敗し、第 12〜26 波の 45 タスクは別系統のモデルの審査を受けていない。詳細は `check.md`。

## Outcome

Partial。実装は計画を満たした。マージの前に、審査の借り、CodeQL の判断、main の取り込みの後の検証が残っている。

## Success Pattern OR Mistake Record

### Success Pattern

- **Problem**: 審査の指摘の修正が、新しい欠陥を持ち込む。
- **Solution**: 修正の差分だけを再審査し、修正を戻す変異でテストを確かめる。
- **Evidence**: 第 1・13・19・20 波の再審査が、修正による新しい欠陥を見つけた。
- Saved to: `.sdd/patterns/review-the-fix-diff.md`

### Mistake Record

- **What happened**: 別系統の審査が止まったまま 15 波を出荷した。PR を最後に 1 本だけ作り、CodeQL の失敗を完了後に知った。
- **Root cause**: 代わりの審査役を使い続ける上限と、復旧後にやり直す手順がなかった。PR でしか走らない検査を、途中で走らせなかった。
- **Impact**: 420 コミットの PR のマージ直前に、審査と警告の判断が集中した。
- **Prevention**: 2 波で人に聞く、未審査の範囲を積む、最初の波で draft PR を作る。
- Saved to: `.sdd/mistakes/harness-evals-safety-2026-12-28.md`

## Learnings → Rules Mapping

規則とスキルへの反映はまだ行っていない。どれを入れるかは学習者が決める。

| Learning | Candidate rule / steering update |
|---|---|
| 代わりの審査役が既定になった | `~/.agents/AGENTS.md` の Cross-Agent Review に「2 波続けて使えなければ人に聞く。未審査のコミット範囲を記録する」 |
| PR でしか走らない検査がある | `/sdd-autopilot` か `/sdd-ship` に「最初の波で draft PR、波ごとに CI を読む」 |
| 修正が欠陥を持ち込む | `~/.agents/AGENTS.md` に再審査の規則が既にある。「再審査の後の修正は、未審査と記録する」を足す |
| 検証する物と渡す物が違うと、合格が意味を持たない（書き出し、承認の引数、リンク） | `.sdd/steering/tech.md` に「検証は、最終的に渡す成果物そのものに行う」 |
| 検証テストは、実装の前に失敗することを確かめる。LLM が書いたテストでも同じ | ハーネスには反映済み。憲章 原則 3・4 と一致 |
| 外部コンテンツかどうかを、印の有無で決めない | 会話ログには反映済み。`tech.md` の外部コンテンツの節に一文を足す案 |
| 固定の時間の上限は負荷で落ちる | `test-strategy` スキルに「計算量は CPU 時間の伸びで判定する」 |

## 前回（M3）の改善項目の結果

| M3 の項目 | M4 での結果 |
|---|---|
| 審査を ship の前に回す | 実現した。出荷の判定に審査を含め、5 回の NO-GO を出した |
| HIGH を直した波は再審査する | 実現した。LOW の修正には、再審査を受けていないものが残る |
| 走らないテストを完了にしない | skipped と未実測を波ごとに記録した。実環境の確認の多くは残った |

## Process Improvements

- 出荷の判定に「未審査の累計（波とタスクの数）」の行を足し、例外が続いていることを見えるようにする。
- traceability.md の Gaps は履歴ではなく、今の結論だけを書く。

## Next Actions

マージの前:

1. エージェント: 正規表現を走査に替えた修正（`4b07274`）で、CodeQL の 2 件が消えたかを確かめ、PR 本文を直す。
2. 学習者: CodeQL の残り 6 件の扱いを決める。推奨は、テストの 2 件を理由を付けて却下し、`providers.ts` と `citations.ts` の 4 件は到達の可否を先に調べる。
3. エージェント: Codex が復旧したら、第 12〜26 波を領域に分けて審査する。順序は、承認と再開（`safety/`、`/api/safety`）、ハーネスの run と書き出し、サニタイズ、評価。
4. エージェント: main の取り込みの後の `test:mutation`（PR のラベル `run-mutation` でも走る）、`test:container`、`test:db`。

学習者の判断:

5. モデルの出力をサニタイズしていない 5 つの経路を、直すか対象外と明記するか。
6. 憲章の対応ブラウザに Firefox を残すか。
7. 上の「Learnings → Rules Mapping」のどれを反映するか。

マージの後:

8. 学習者: `module/4-1`〜`module/4-4` のタグを付ける。
9. 学習者: `GITHUB_TOKEN` での issue 作成と、時間とトークンの上限を上げた実モデルのハーネスの実測。
10. エージェント: LOW のフォローアップ（tasks.md の Implementation Notes）を整理し、残すものを issue かプロジェクトの文書へ移す。その後に `/sdd-archive 004-harness-evals-safety`。
