# 依存とツールの版の方針

版の正本は `mise.toml`、`package.json`、`pnpm-lock.yaml` である。この文書の版番号は、確認した日の
参考値にすぎない。

## 版の固定

- 依存とツールは **exact** で固定する（`^` や `~` を使わない）。`pnpm-workspace.yaml` の `savePrefix: ""` で、`pnpm add` も
  exact で書く。`latest`・`canary`・`beta` などのタグや範囲は書かない。
- 固定した版は「ずっと使う版」ではなく「現時点の採用版」である。脆弱性の修正と週 1 回の更新で上げていく。だから、テストや
  解説の検査に版番号を書かない。合否は「その時点の版で `mise run verify` が通るか」で決める。
- 版を上げるコミットは `build(deps):` か `fix(security):` にし、本文に advisory の ID かリリースノートを書く。
- Next.js は `next upgrade` でなく、`mise run outdated` で候補を見て上げる。
- `ai` と `@ai-sdk/react` は同じ更新で上げる。`@ai-sdk/react` の各版は `ai` の 1 つの版に exact に依存する。組み合わせは
  `pnpm view @ai-sdk/react@<version> dependencies.ai` で分かる。

## 公開から 24 時間のゲート

公開されたばかりの版は、乗っ取られたパッケージの可能性が残る。公開から 24 時間以上たった版だけを使う。

- `pnpm-workspace.yaml` の `minimumReleaseAge: 1440`（分）と `minimumReleaseAgeStrict: true`。条件を満たす版がなければ、
  黙って別の版に落ちず、解決自体が失敗する。`minimumReleaseAgeExclude` は足さない（プレリリースの next や typescript も
  例外にしない。全体の方針 D3）。
- Dependabot の version updates には 1 日の `cooldown` を付けた。security updates には cooldown が効かないので、修正版の
  公開から 24 時間たってからマージする。
- mise が入れるツール（Node、pnpm、lefthook、gitleaks、osv-scanner）と GitHub Actions も、24 時間以上たった版を選ぶ。
  Actions はコミットの SHA で固定し、タグをコメントに書く。

## install スクリプト

- `strictDepBuilds: true`。`allowBuilds` に載っていない依存が install スクリプトを持つと、install が失敗する。
- スクリプトを持つ依存は、許すか拒むかを理由のコメントつきで `allowBuilds` に並べる。今は `sharp` だけで、拒んでいる
  （`next/image` の最適化を使わないため）。
- `ai` が同梱する agent skill は承認しない（`permissions`）。理由は [decisions.md](decisions.md) の段 2 の ADR-9。

## 脆弱性の検査

- `mise run security` は osv-scanner と `pnpm audit --audit-level=high` を順に走らせる。どちらもネットワークが要るので、
  オフラインの `verify` には入れない。pre-push、CI の必須ジョブ、毎日の `security-daily.yml` が走らせる。
- `pnpm audit` に `--ignore-registry-errors` は付けない。registry に届かないことを「問題なし」と扱わないため。
- `codeql.yml` が CodeQL で TypeScript のコードとワークフローを解析する（push、PR、毎週）。必須チェックではなく、結果は
  code scanning で見る。理由は [decisions.md](decisions.md) の ADR-13。
- `pnpm outdated` は更新の候補があると終了コード 1 になる。これは故障ではなく「候補がある」という答えである。

## TypeScript

TypeScript は 7.1 の beta を使っている。7.1 の RC か stable が公開されて 24 時間たったら切り替える。npm の `next` タグの
夜間ビルド（`7.1.0-dev.YYYYMMDD.N`）は使わない。Dependabot は `.github/dependabot.yml` の `ignore` でこの範囲を飛ばす。

## 先行版（Node 27 alpha など）の扱い

このリポジトリは Node 26 LTS と stable の版だけを使う（TypeScript 7.1 の prerelease は 7.1.0 stable までの例外）。
Node 27 alpha のような先行版の検証は、検証用リポジトリ
[next-agentic-stack](https://github.com/Fukuchan77/next-agentic-stack) の beta レーン（`docs/beta-lane/`）が担う。
当初ここにあった Node 27 レーン（2026-11-23 の初回記録を含む）は、2026-12-11 にそちらへ移した。

## モデル ID

モデル ID は [src/lib/ai/model-allowlist.ts](../../src/lib/ai/model-allowlist.ts) にだけ書く（`mise run check:model-ids` が
ほかの場所を拒否する）。この文書にも ID は書かない。

登録する ID は、記憶や他人の記事でなく、各プロバイダの公式のモデル一覧で確かめる。2026-11-23 に次のページで確認した。

| プロバイダ | 確認したページ | 選び方 |
| --- | --- | --- |
| Anthropic | https://platform.claude.com/docs/en/about-claude/models/overview | 「Latest models」の表にある現行モデルをすべて |
| OpenAI | https://developers.openai.com/api/docs/models | 検証に使う、小さく安い現行モデルを 1 つ |
| Google | https://ai.google.dev/gemini-api/docs/models | `Stable` の、小さく安いモデルを 1 つ |
| Ollama | https://ollama.com/library（allowlist のモデルのページとタグの一覧） | ノート PC で動く 3B のモデル |

モデルは退役するので、ID を足したり替えたりするときは、同じように公式のページで確かめる。
