# 04. CI/CD ハードニング（GitHub Actions）

tj-actions（2025-03）と Trivy（2026-03）の侵害は、どちらも **「タグは書き換えられる」** という前提を突いた攻撃でした。

## ルール

1. **`uses:` はすべて40桁のコミット SHA で固定**し、`# vX.Y.Z` のコメントを併記する。
2. ワークフロー全体の `permissions` は `contents: read` とし、必要なジョブにだけ追加する。
3. **`pull_request_target` は使わない**。どうしても使う場合も、フォークのコードはチェックアウトしない。checkout v7 では既定でブロックされます。
4. `actions/checkout` には `persist-credentials: false` を付ける。
5. 静的監査は **zizmor**、実行時の外向き通信の監視・制限は **StepSecurity harden-runner** で行う。
6. Action の更新は **Dependabot（`cooldown` を設定）** に任せる。Dependabot は SHA とコメントを同時に更新します。
7. GitHub ホストランナーの Node 20 は 2026-09 に廃止されました。node24 対応のメジャーバージョンを使ってください。

## 本リポジトリで固定しているバージョン（2026-10-11 に `git ls-remote` で取得）

| Action | バージョン | コミット SHA |
|---|---|---|
| actions/checkout | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| actions/setup-python | v7.0.0 | `5fda3b95a4ea91299a34e894583c3862153e4b97` |
| actions/setup-node | v7.1.0 | `949feb2413d6458794dcd2491c4babbbce0c15c1` |
| pnpm/action-setup | v6.1.0 | `ea17c68df8912ef543352723c149a84f56e3d413` |
| jdx/mise-action | v5.1.1 | `2d8d4cafcbd33be2ea37d2b6f5ad595363d1f1ca` |
| astral-sh/setup-uv | v10.3.0 | `1c37ad07a6a961277cf70c0d37d6f313000f5884` |
| actions/upload-artifact | v7.0.2 | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |
| zaproxy/action-baseline | v0.15.0 | `de8ad967d3548d44ef623df22cf95c3b0baf8b25` |
| zaproxy/action-api-scan | v0.10.0 | `5158fe4d9d8fcc75ea204db81317cce7f9e5453d` |
| zaproxy/action-full-scan | v0.13.0 | `3c58388149901b9a03b7718852c5ba889646c27c` |
| zizmorcore/zizmor-action | v0.6.4 | `cc914d7f3750a2d13d75c7f184a1060aa0e9d482` |
| step-security/harden-runner | v2.22.1 | `ccd8616d44fd3846e67624a50d5aad6d37bf2d25` |
| gitleaks/gitleaks-action | v3.0.0 | `e0c47f4f8be36e29cdc102c57e68cb5cbf0e8d1e` |
| google/osv-scanner-action | v2.6.0 | `a345acffa64b0eaede81a3d9aae6141214d9c8fc` |
| ossf/scorecard-action | v2.4.4 | `2d1146689b8cda280b9bc96326124645441f03bc` |
| github/codeql-action | v4.38.3 | `24c54180a607b1449ed407dd24f251e4e9147c8d` |

> 注釈付きタグ（annotated tag）は、`git ls-remote` で `^{}` 付きの行を参照し、**タグオブジェクトではなくコミットの SHA** を使ってください。

## SHA の取得と確認の手順

```bash
REPO=actions/checkout TAG=v7.0.1
# タグが指すコミットの SHA（注釈付きタグは ^{} 側を使う）
git ls-remote https://github.com/$REPO "refs/tags/$TAG^{}" "refs/tags/$TAG"
# その SHA がリポジトリのブランチ上にあるかを確認する（Trivy の悪性コミットはどのブランチにも属していなかった）
gh api repos/$REPO/commits/<SHA>/branches-where-head --jq '.[].name'   # または GitHub の画面で確認
```

## ワークフロー

| ファイル | トリガー | 内容 |
|---|---|---|
| [`security-ci.yml`](../../.github/workflows/security-ci.yml) | push / PR | 実装例のテスト（Python・TypeScript）、zizmor。gitleaks は根の `Secret scan` ジョブが履歴全体を調べる |
| [`security-sca.yml`](../../.github/workflows/security-sca.yml) | PR / 毎週 | pip-audit（OSV）、pnpm audit |
| [`security-dast.yml`](../../.github/workflows/security-dast.yml) | 手動実行のみ | Juice Shop をサービスコンテナとして起動し、ZAP Baseline を実行 |
| [`codeql.yml`](../../.github/workflows/codeql.yml)(リポジトリ根の共通ワークフロー) | push / PR / 毎週 | CodeQL（javascript-typescript・python・actions、`build-mode: none`）。public 化により code scanning が使える |

## OpenSSF Scorecard

公開リポジトリなら `ossf/scorecard-action` で継続的に評価できます（結果の公開には public であることが必要です）。本リポジトリは 2026-12-07 に public になったため導入できますが、現時点ではワークフローに含めていません。
