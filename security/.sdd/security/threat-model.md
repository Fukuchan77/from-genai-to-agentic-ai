Base: 1a5750af7c67ddd9b3a61570e3f7a523db48ab26

# Threat Model — secure-dev-roadmap

> 注記: 本文中の `.github/...` は統合前の旧リポジトリのパスです。今のパスは [`security/README.md`](../../README.md) の冒頭の表を見てください。この記録は当時のまま残しています。

Built from scratch on 2026-12-10 (no previous threat model existed).

## 1. System Overview

A public learning repository (Japanese) for enterprise security: a roadmap,
reference implementations, configuration templates, and detection rules.
Readers copy the examples and templates into their own systems, so a flaw in a
template spreads beyond this repository.

| Component | Path | What it is |
|-----------|------|------------|
| Python authz library | `examples/python-api/secure_api/authz.py` | Framework-free BOLA/BOPLA/BFLA/NoSQLi/paging helpers |
| FastAPI example app | `examples/python-api/secure_api/fastapi_app.py` | HTTP API built on authz.py; served by `mise run dev:py` on 127.0.0.1:8888 |
| TypeScript authz library | `examples/ts-api/src/authz.ts` | Port of authz.py with no runtime dependencies (no HTTP server) |
| Tests | `examples/*/tests`, `examples/ts-api/test` | Unit tests |
| Nginx gateway template | `config/nginx/api.conf` | Internet-facing reverse proxy template meant for production use |
| ZAP config | `config/zap/` | DAST rules and Automation Framework plan (active scan on 127.0.0.1) |
| pnpm template | `config/pnpm/pnpm-workspace.yaml` | Supply-chain hardening template |
| Detection | `detection/queries/*.sql`, `detection/sigma/*.yml` | Log-hunting SQL and Sigma rules |
| Lab | `labs/docker-compose.yml`, `labs/crapi/README.md` | Intentionally vulnerable apps (Juice Shop, crAPI) on localhost |
| CI | `.github/workflows/{ci,codeql,sca,dast}.yml`, `.github/dependabot.yml` | GitHub Actions on a public repository |
| Task runner | `mise.toml` | Local and CI tasks (setup, lint, test, audit, dev server) |
| Docs | `docs/**` | Learning material with copy-paste snippets |

## 2. Deployment Intent

Intent: PRODUCTION

Fail-safe default. Criteria 2 and 4 fail: `labs/docker-compose.yml` is a
deployment descriptor and `config/nginx/api.conf` is a production gateway
template. `.github/`, `config/`, `detection/`, `labs/` and `mise.toml` sit
outside the sample directories. Criterion 1 also fails because the CI
workflows on a public repository handle a `GITHUB_TOKEN` (STANDARD asset
below). Findings under `examples/` and `labs/` are still judged per location
in Stage 4, with the fact that readers copy them taken into account.

## 3. Trust Boundaries

| # | Boundary | Location |
|---|----------|----------|
| B1 | HTTP `Authorization` header → principal lookup | `examples/python-api/secure_api/fastapi_app.py:45-51` |
| B2 | HTTP path params (`doc_id`, `user_id`), query (`limit`, `offset`), JSON body (`ProfileUpdate`, `RoleChange`) → handlers | `examples/python-api/secure_api/fastapi_app.py:67-100` |
| B3 | Caller-supplied mappings into the library API (`apply_profile_update`, `reject_operator_injection`, `clamp_limit`, `requires_role`) | `examples/python-api/secure_api/authz.py:97-171`; `examples/ts-api/src/authz.ts:49-112` |
| B4 | Internet client → nginx (Host, Authorization, X-Forwarded-For, URI) → upstream | `config/nginx/api.conf:7-86` |
| B5 | Pull request content (including forks) → GitHub Actions jobs that run repository code and tools | `.github/workflows/ci.yml:5-8`, `.github/workflows/sca.yml:5-15`, `.github/workflows/codeql.yml:5-11` |
| B6 | Third-party code: Actions, container images, npm/PyPI packages, the crAPI archive | `.github/workflows/*.yml` `uses:`; `labs/docker-compose.yml:10,17`; `labs/crapi/README.md:9-12`; lockfiles |
| B7 | Local filesystem shared with other users (temporary files written by tasks) | `mise.toml:127-130` |
| B8 | Untrusted log data → detection queries and rules (evasion, not execution) | `detection/**` |

## 4. Threat Actors & Vectors

| Actor | Vector | Boundaries |
|-------|--------|------------|
| Unauthenticated network attacker | Reaches a deployment built from the nginx template and the example API | B1, B2, B4 |
| Authenticated tenant user (low privilege) | BOLA/BFLA/mass assignment against the example API | B1, B2, B3 |
| Tenant admin | Acting across tenant boundaries | B2, B3 |
| Fork PR author | Code and config in PRs executed by CI | B5 |
| Compromised upstream (supply chain) | Malicious Action, image, package, or archive | B6 |
| Malicious local user on a shared host | Symlink or race on predictable temporary paths | B7 |
| Attacker evading detection | Crafting requests that the queries/rules miss | B8 |
| Reader who copies templates | Inherits any flaw into production | all templates (B3, B4, B8) |

## 5. High-Risk Assets

| Asset | Tag | Notes |
|-------|-----|-------|
| `GITHUB_TOKEN` in CI (contents: read; security-events: write in CodeQL; pull-requests: read in gitleaks) | STANDARD | Fork PRs receive a read-only token |
| Integrity of `main` and of the CI gate (`ci-status`) | STANDARD | Branch protection relies on the aggregate job |
| Downstream systems built from `config/nginx/api.conf` and the authz examples | STANDARD | Template flaws spread to readers' production |
| Example API data (demo documents, demo bearer tokens) | LOW_CRITICALITY | In-memory mock data, bound to 127.0.0.1 |
| Developer workstation files (writable by the developer) | STANDARD | Reachable only through B7 |
| Lab containers (Juice Shop, crAPI) | LOW_CRITICALITY | Vulnerable on purpose; localhost only |
| Accuracy of the detection rules | LOW_CRITICALITY | Blind spots reduce detection, no direct loss |
