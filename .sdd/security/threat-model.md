Base: 185f9e563ef45b585900c231a6793472582ead7f

# Threat Model

Built from scratch on 2026-12-10 (no earlier threat model existed).

## 1. System Overview

A curriculum repository whose runnable part is a single-process Next.js 16.4.6 app that a learner
runs on their own machine with `mise run dev` (`next dev`), backed by a pure-TypeScript agent
library.

| Component | Path | Role |
|-----------|------|------|
| Web app (Route Handlers, pages) | `apps/web/app/`, `apps/web/components/` | 23 HTTP handlers under `/api/*`, UI pages |
| Server libraries | `apps/web/lib/server/` | Request guard (`guard.ts`), multipart upload (`upload.ts`), platform assembly and guarded HTTP fetcher (`platform.ts`), in-memory sessions (`sessions.ts`) |
| Agent library | `packages/ai-core/src/` | Model gateway, agents, ACI tools, summarize, RAG (PGlite / Postgres), MCP client + own file server, file tools, sandbox (Docker / E2B / mock), domain agents |
| Sandbox image | `docker/sandbox/Dockerfile` | Container for LLM-generated analysis code (`NetworkMode: none`, read-only rootfs, `CapDrop: ALL`, `no-new-privileges`, memory / PID limits; `packages/ai-core/src/sandbox/docker/provider.ts:60-80`) |
| Eval suite | `packages/eval-suite/` | Tests only |

The app has **no authentication or authorization layer** and no `middleware.ts` / `proxy.ts`.
`apps/web/package.json:8` runs `next dev --turbopack` without `-H`, so the dev server listens on
all interfaces (`server.listen(port, undefined)` in Next's `start-server.js`). Next's built-in dev
cross-site block (`block-cross-site-dev.js` `isInternalEndpoint`) covers only `/_next` and
`/__nextjs` paths, not `/api/*`.

## 2. Deployment Intent

Intent: PRODUCTION

Fail-safe call. Criteria failed: (1) STANDARD assets exist (provider API keys, `GITHUB_TOKEN`,
workspace files); (2) the app serves an HTTP API; (4) components live under `app/` and `lib/`;
(5) real untrusted input (HTTP bodies, fetched web pages, uploaded CSVs, LLM output) crosses into
privileged logic. In practice the app is a single-learner local tool, which the Critic stage
should weigh as exposure (internal / local), not as SAMPLE_OR_TEST.

## 3. Trust Boundaries

| # | Boundary | Location |
|---|----------|----------|
| B1 | HTTP request bodies to JSON POST handlers (chat, agent tools, summarize, workflows, RAG, MCP, helpdesk, marketing, research, requirements) | `apps/web/lib/server/guard.ts:139-169` (shared guard), e.g. `apps/web/app/api/chat/route.ts:48`, `apps/web/app/api/rag/ingest/route.ts:40`, `apps/web/app/api/mcp/chat/route.ts:73` |
| B2 | Multipart CSV upload to the analysis agent | `apps/web/lib/server/upload.ts:48-137`, `apps/web/app/api/analysis/route.ts:47` |
| B3 | Path / query params (`[id]`, `status`) on GET / DELETE handlers | `apps/web/app/api/helpdesk/tickets/route.ts:14`, `.../tickets/[id]/route.ts:13`, `.../requirements/sessions/[id]/*`, `.../analysis/sessions/[id]/route.ts:13` |
| B4 | Outbound fetch of learner-supplied article URLs (SSRF surface) | `packages/ai-core/src/summarize/source.ts:181-204`, `packages/ai-core/src/summarize/url-guard.ts:108-134`, connect-time DNS check `apps/web/lib/server/platform.ts:157-180,266-317` |
| B5 | Fetched web content, YouTube transcripts, arXiv results, RAG documents, MCP tool results → LLM context (prompt injection) | `packages/ai-core/src/summarize/source.ts:128-145`, `packages/ai-core/src/research/arxiv/client.ts:163`, `packages/ai-core/src/rag/ingest/loader.ts` |
| B6 | LLM tool calls → file system (file tools, MCP file server) | `packages/ai-core/src/files/path.ts:57-82`, `packages/ai-core/src/files/operations.ts:310-640`, risk gate `apps/web/app/api/mcp/chat/route.ts:49-71` |
| B7 | LLM-generated code → sandbox | `packages/ai-core/src/analysis/agent.ts:167-168`, `packages/ai-core/src/sandbox/file-name.ts:10-24`, `packages/ai-core/src/sandbox/docker/provider.ts:60-80` |
| B8 | LLM / tool output → browser rendering (links) | `apps/web/components/research/ReportView.tsx:160-185`, `apps/web/components/research/AgentInspector.tsx:65`, `apps/web/components/agent/cards/SearchResultsList.tsx:46` |
| B9 | Environment / config (`.env.local`, `MCP_FS_ROOT`, model IDs) | `packages/ai-core/src/config/`, `apps/web/lib/server/platform.ts:590-604` |

## 4. Threat Actors & Vectors

| Actor | Reaches | Notes |
|-------|---------|-------|
| Malicious web page visited by the learner (cross-site request, DNS rebinding) | B1, B2, B3 | Browsers send CORS-simple POSTs (`text/plain`, `multipart/form-data`) to `localhost:3000` without preflight; the guard does not check `Content-Type`, `Origin` or `Host`. DNS rebinding can also read responses |
| Host on the same LAN | B1–B3 | Dev server binds to all interfaces; no auth |
| Author of fetched / ingested content (prompt injection) | B5 → B6, B7, B8 | Agents get read-only tools only; write / destructive tools are refused until an approval gate exists |
| Malicious local user / repository content | B6, B9 | Can already read the same files; low marginal value |
| Compromised dependency (supply chain) | All | Handled by `dependency-security-refresh` and `.sdd/security/reviewed-decisions.md`; out of scope here |

## 5. High-Risk Assets

| Asset | Tag |
|-------|-----|
| Provider API keys, `GITHUB_TOKEN`, Tavily / Cohere / E2B keys in `.env.local` (spend and access to private GitHub repos) | STANDARD |
| Files under `workspace/` and `knowledge/` (the learner's own material) | STANDARD |
| Paid API quota in `live` mode (cost) | STANDARD |
| Host OS integrity vs. LLM-generated code (sandbox escape) | STANDARD |
| Knowledge base contents (PGlite / Postgres) — rebuildable from files | LOW_CRITICALITY |
| Helpdesk tickets, requirements sessions (sample / in-memory data) | LOW_CRITICALITY |
| Availability of the local dev server | LOW_CRITICALITY |
