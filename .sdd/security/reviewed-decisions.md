# Security Decision Ledger

Earlier triage outcomes for scanner findings and escalated dependency updates, so a periodic
`dependency-security-refresh` run does not re-triage them from scratch. A row only skips
re-investigation; it never suppresses an advisory in a scanner. Re-triage a row when its
`Recheck when` condition occurs, the resolved version or location changes, the advisory changes,
or the basis of the verdict moves.

| ID (aliases) | Package / file | Affected range or location | Decision | Evidence | Decided (who, date) | Recheck when |
|--------------|----------------|----------------------------|----------|----------|---------------------|--------------|
| GHSA-ghv9-86vm-4v8m (CVE-2026-137199) | cross-spawn (via @ai-sdk/mcp, execa) | >=7.0.0 <7.1.0; resolved 7.0.6 | FIXED | Lockfile refreshed to 7.1.2 within parents' `^7.0.6`; `pnpm why cross-spawn -r` shows one copy (7.1.2); `pnpm audit` and osv-scanner clean | dependency-security-refresh, 2026-12-01 | Advisory reappears (regression) |
| Dependabot #95 (no advisory) | unpdf | 1.9.1 → 2.2.3 (major); `packages/ai-core/src/rag/ingest/pdf.ts` | DEFERRED | Major bump of the PDF ingest library; handle in its own PR with the ingest tests reviewed | maintainer, 2026-12-01 | An advisory affects unpdf 1.x, or 30 days |
| Dependabot #94 (no advisory) | @electric-sql/pglite-pgvector | 0.0.16 → 0.1.1 (0.x minor, breaking); `packages/ai-core/src/rag/db/client.ts` | DEFERRED | Check PGlite compatibility with `*.db.test.ts` and `test:db` in its own PR | maintainer, 2026-12-01 | An advisory affects 0.0.x, or 30 days |
| semgrep pnpm-minimum-release-age, dependabot-missing-cooldown | `pnpm-workspace.yaml:6`, `.github/dependabot.yml:10,40,48` | 24h release age / 1-day cooldown (NFR-11) vs. suggested 7 days | DEFERRED | Settings exist; the 24h value is the project policy (NFR-11). Raising it is a spec change | maintainer, 2026-12-01 | NFR-11 is revised |
| semgrep pnpm-trust-policy, pnpm-block-exotic-sub-dependencies | `pnpm-workspace.yaml:1` | `trustPolicy` and `blockExoticSubdeps` not set | DEFERRED | Supply-chain hardening proposal; policy change, proposed as a follow-up | maintainer, 2026-12-01 | Follow-up proposal is decided |
| semgrep detect-non-literal-regexp | `packages/ai-core/src/aci/description-check.ts:191` | `mentionsName` | REJECTED | `name` is regex-escaped before `new RegExp`; the pattern has no nested quantifier | maintainer, 2026-12-01 | Code at this location changes |
| semgrep detect-non-literal-regexp | `packages/ai-core/src/helpdesk/credentials.ts:25` | `labelled` | REJECTED | Built only from module constants with bounded quantifiers (`{min,max}`, `\s{0,3}`); no caller-supplied pattern | maintainer, 2026-12-01 | Code at this location changes |
| semgrep detect-non-literal-regexp | `packages/ai-core/src/rag/ingest/markdown.ts:139` | closing-fence pattern | REJECTED | Fence char comes from `FENCE_OPEN` (backtick or tilde) and is escaped; length is a number; pattern is linear | maintainer, 2026-12-01 | Code at this location changes |
| semgrep detect-replaceall-sanitization | `packages/ai-core/src/rag/eval/judge.ts:90,104` | `escapeData` | REJECTED | Delimits data inside an LLM Judge prompt; the output is never rendered as HTML | maintainer, 2026-12-01 | Output starts being rendered as HTML |
| semgrep detect-non-literal-regexp, react-insecure-request, unknown-value-with-script-tag | Test files only (`*.test.ts(x)`, `e2e/`, `scripts/*.test.mjs`, `tooling/vitest/setup-hermetic.test.ts`) | test fixtures | REJECTED | Test code that is not shipped; the hermetic setup blocks network access, so the `http://` URLs are never fetched | maintainer, 2026-12-01 | A flagged pattern moves into non-test code |
| trivy DS-0026 | `docker/sandbox/Dockerfile` | no `HEALTHCHECK` | ACCEPTED_RISK | Short-lived, no-network sandbox container started per run; health is decided by the run's exit status | maintainer, 2026-12-01 | Image becomes a long-running service |
