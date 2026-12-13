# 設計の背景（読まなくてもよい）

このフォルダは、ラボを作るときに決めたことと、その理由をまとめたものである。段の解説（[docs/stages/](../stages/)）を
進めるのに読む必要はない。「なぜこう書いてあるのか」が気になったときに開く。

| ファイル | 中身 |
| --- | --- |
| [decisions.md](decisions.md) | 全体の方針と、段ごとの設計判断（何を選び、何を選ばなかったか） |
| [dependency-policy.md](dependency-policy.md) | 版の固定、供給網の防御、TypeScript の扱い、先行版の検証の置き場、モデル ID の確認記録 |
| [lessons.md](lessons.md) | 作る途中で分かった、テストとゲートの書き方の教訓 |

コードのコメントにある `ADR 6-7` のような印は、[decisions.md](decisions.md) の「段 6」の「ADR-7」を指す。

## 元の記録

開発中は、段ごとの仕様・計画・作業ログ・レビューの記録を `specs/` と `.sdd/` に置いていた。学習者が迷わないよう、
要点をこのフォルダに移して元のファイルは消した。元のファイルは Git の履歴に残っている。全 8 段が揃った時点の
コミット `6b42a2c` で読める。

```bash
git show 6b42a2c:specs/006-provider-abstraction/research.md
git ls-tree -r --name-only 6b42a2c -- specs .sdd
```
