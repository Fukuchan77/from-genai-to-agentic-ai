# 007-genai-lab-import — genai-lab-ts を `labs/genai-lab-ts` に統合する

ハブの [ADR-0014](https://github.com/Fukuchan77/vaz-agentic-ai-next) と spec `017`(段階 C1)の実装記録。ハブのパスは他リポジトリのため、リンクにせずコードスパンで書く:
`docs/adr/0014-repository-structure.md`、`specs/017-repository-structure/`。

## 背景

`genai-lab-ts`(初学者向けの 8 段ハンズオン、本リポジトリの前段)は、学習区分で版・クールダウン・ツールのピンが本リポジトリと同じ
(Node 26.15.0、pnpm 12.29.0、24 時間)で、文書参照が最も濃い(本リポジトリへ 23 回)。このため独立リポジトリを廃し、本リポジトリの `labs/` に置く。

## Requirements

- **R1 (履歴の保持)**: `git subtree add` を squash なしで使い、`genai-lab-ts` の全履歴を `labs/genai-lab-ts` に取り込む。コミット SHA と gitleaks の指紋を保つため、squash と rebase は使わない。
- **R2 (独立したルート)**: `labs/genai-lab-ts` は、自分の `pnpm-workspace.yaml`・`pnpm-lock.yaml`・`mise.toml`・`biome.json`・`tsconfig.json` を持つ独立した pnpm ルートのまま。ルートのワークスペース(`apps/*`、`packages/*`)には入れない。ルートの `biome.json` は `labs` を対象外にする。理由: `strictDepBuilds`、`savePrefix`、`permissions.ai.skills` などの pnpm 設定はワークスペース全体の設定で、混ぜるとどちらかの方針が変わる。
- **R3 (CI の移設)**: GitHub は根の `.github/` だけを読むため、ラボの `ci.yml` と `security-daily.yml` を `.github/workflows/lab-ci.yml` と `lab-security-daily.yml` に移す。手順はそのまま、`defaults.run.working-directory` と `jdx/mise-action` の `working_directory` で `labs/genai-lab-ts` を指す。`lab-ci.yml` は `labs/genai-lab-ts/**` か自身が変わったときだけ動くので、必須チェックにはしない(動かなかった必須チェックは報告されず、PR が止まる)。ラボの `codeql.yml` は、ルートの CodeQL がリポジトリ全体を見るため移さない。
- **R4 (Dependabot)**: ルートの `.github/dependabot.yml` に、`/labs/genai-lab-ts` の npm エントリ(週 1 回、クールダウン 1 日、npm を 1 PR にまとめる、TypeScript の `-dev` ビルドを除外)を足す。ラボのワークフローはルートの github-actions エントリが見る。
- **R5 (ラボのテストの追従)**: ラボの `tests/unit/` は「このプロジェクトが git リポジトリの根にある」ことを前提にしていた(`.github/`、`lefthook.yml`、`lefthook dump`)。`tests/unit/helpers/sandbox.ts` に置き場所の解決(`GIT_ROOT`、`workflowFiles()`、`automationFiles()`、`lefthookDump()`、`DEPENDABOT_DIRECTORY`)を足し、各テストはそれを使う。単独のチェックアウトでは従来と同じ場所を読むので、挙動は変わらない。
- **R6 (フック)**: ラボの lefthook はラボの中に残す(テストの対象で、学習内容でもある)。リポジトリのフックは `.githooks/` で、ラボのファイルが staged のときだけ、`pre-commit` がラボの Biome とモデル ID 検査を、`commit-msg` がラボの Conventional Commits 検査(`labs/genai-lab-ts/scripts/check-commit-msg.mjs`)を足す。ラボで `lefthook install` は使わない(`core.hooksPath` が `.githooks` のため)。
- **R7 (文書)**: `README.md` の「関連リポジトリとの役割分担」と `labs/README.md` に、新しい場所を書く。

## Non-Functional Requirements

- **NFR-1**: ルートの `mise run gate`、`check:repo-rules`、`check:model-ids`、`docs:check` が緑のまま(`labs/` はこれらの走査対象外で、`actions-pinned` は新しいワークフロー 2 本を数える)。
- **NFR-2**: ラボのテストは、移設の前後で同じ件数が通る(サンドボックスの外の CI で確認する)。

## Out of Scope / Future Work

- ラボの文書(`labs/genai-lab-ts/docs/`、`README.md`、`AGENTS.md`)の、本リポジトリへの相互リンクの相対化。
- (完了)ラボの `commit-msg` フックは `.githooks/commit-msg` に移した(ラボのファイルが staged のときだけ効く。リポジトリ全体の規則にはしていない)。
- 旧 `genai-lab-ts` リポジトリの archive(README で本リポジトリへ誘導する PR を先に入れる)。
- `secure-dev-roadmap` の統合(spec `017` の段階 C2)。

## Verification

- ルート: `pnpm exec biome ci .`、`node scripts/check-repo-rules.mjs`、`node scripts/check-model-ids.mjs`、`node scripts/check-docs.mjs`、`pnpm exec vitest run`。
- ラボ(`labs/genai-lab-ts` で): `pnpm exec vitest run`。クラウドのサンドボックスでは Playwright のブラウザと mise の一部の検査が動かず、単独のチェックアウトでも同じ 9 件が落ちる。移設前後で落ちるテストの一覧は同じ。
- `gitleaks git`(全履歴): 検出なし。
