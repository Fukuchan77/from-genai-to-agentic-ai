# AGENTS.md

Working rules for coding agents (Claude Code, Codex, ...) in this repository.

genai-lab-ts is a beginner hands-on lab: a single Next.js app that builds generative AI
skills one stage at a time, from LLM calls up to tool calling with approval. It is the
on-ramp to `from-genai-to-agentic-ai`. Every test must pass deterministically without API
keys or network access.

## Current state (2026-12-06)

Stage 1 (development environment
and gates) is complete. Its PR (#2) was merged into `main` on 2026-11-25, and the required
CI check `verify` is enforced by the `protect-main` ruleset. Verification of newer
runtimes (Node 27 alpha and similar) is not done here: it lives in
[next-agentic-stack](https://github.com/Fukuchan77/next-agentic-stack), the verification repo
(`docs/beta-lane/` there). This repo stays on exact stable pins so the learning path is one clear line.
Stage 1 brings the foundation: the toolchain and dependency pins (`mise.toml`,
`package.json`, `pnpm-lock.yaml`), the git hooks (`lefthook.yml`), the
CI workflows, a placeholder home page (stage 3 replaced it with the chat screen), the model ID
allowlist, the gate scripts in `scripts/`, and tests that check the gates themselves.

Stage 2 (LLM call basics) is complete. Its PR (#10)
was merged into `main` on 2026-11-28 (merge commit `30a0785`). It added `callModel`
(`src/lib/ai/basics.ts`: one `generateText` call with an injected model, five settings, a two-field
usage, and failures normalised to `CallFailedError`), the manual `mise run hello` script
(`scripts/hello.ts`, which needs a local Ollama by default), and mock-model acceptance tests.

Stage 3 (streaming UI) is complete. Its PR (#11) was merged
into `main` on 2026-11-29 (merge commit `f521840`). It adds a
chat screen that shows the reply while it is generated. `POST /api/chat` (`src/app/api/chat/route.ts`)
hands the request and the model (the Ollama model in stage 3; stage 6 chooses it) to `handleChatRequest` (`src/lib/ai/chat.ts`), which checks the
body with `parseChatRequest` (`src/lib/ai/chat-request.ts`: strict Zod, a fixed 400 code for a bad body)
and streams the answer with `streamChat` as a UI message stream. `src/lib/ai/ollama.ts` is the one place
that defines the Ollama address and model. `src/app/page.tsx` is a Server Component that renders
`src/app/chat.tsx`, the one `"use client"` file, which calls `useChat` from `@ai-sdk/react`. Styling is
Tailwind CSS v4 through `@tailwindcss/turbopack`. Stage 3 also adds the tasks `mise run dev` and
`mise run e2e:all` (the CI `verify` job runs the latter), unit tests with mock models, and E2E tests that
mock `/api/chat`.

Stage 4 (structured output) is complete. Its PR (#13) was merged
into `main` on 2026-11-29 (merge commit `86ae5c9`). It adds `extractTask` and `TASK_SCHEMA`
(`src/lib/ai/extract-task.ts`: one `generateText` call with `Output.object({ schema })` that turns a
sentence into a task with a title, a priority, and a due date or `null`; the caller passes the reference
date). A reply that is not a task is reported as `ExtractFailedError` (reason `unparsable` or
`schema-mismatch`, with the names of the fields that did not match and never the reply), an invalid setting
as `ExtractConfigError` before the model is called, and a failed call as stage 2's `CallFailedError`;
`toCallFailedError` is now exported from `src/lib/ai/basics.ts`, so both stages classify a failure by one
rule. `createOllamaModel` in `src/lib/ai/ollama.ts` sets `supportsStructuredOutputs`, so that the JSON
schema reaches Ollama. Stage 4 also adds the manual `mise run extract` script (`scripts/extract-task.ts`,
which needs a local Ollama by default) and the scan test `tests/unit/forbidden-apis.test.ts`, which fails when
`generateObject` or `streamObject` appears in `src/`, `scripts/`, or `tests/`.

Stage 5 (tools and approval) is complete. Its PR (#17) was
merged into `main` on 2026-12-04 (merge commit `70be09c`). It adds `createGuardedAgent` (`src/lib/ai/agent.ts`), the one place that builds an
AI SDK agent. The caller gives only a model, a task store, and optional limits; the module fixes the system
text, the three tools (`listTasks`, `addTask`, `deleteTask`), and the approval rule: `addTask` and `deleteTask`
wait for a decision, and `listTasks` runs at once. No option, request, or tool input changes which tools need
approval. `start(request)` resolves to `AwaitingApproval` (the pending writes with their validated input, and
the `history` to hand back) or to `AgentStopped` (a stop reason from the closed set, the steps, and the usage).
`resume(previous, decisions)` needs exactly one `"approve"` or `"deny"` for each pending approval ID, and
rejects with `AgentConfigError` before the SDK is called when a decision is missing or unknown. A denial reaches
the model with the lab's own fixed reason, never the caller's words. The three limits (`maxSteps`,
`maxTotalTokens`, `timeoutMs`) have defaults and ceilings in `DEFAULT_AGENT_LIMITS` and
`AGENT_LIMIT_CEILINGS`; a limit that is not an integer from 1 to its ceiling is an `AgentConfigError` before the
model is called, and no limit can be switched off. A failed model call is a stopped run with the reason `error`
that keeps only the failure kind, the attempts, and the HTTP status, never the SDK error. `src/lib/ai/task-store.ts`
(`createTaskStore`) is the in-memory task store with sequential IDs (`task-1`, `task-2`, ...); it touches no
file, network, or clock. Stage 5 also adds the manual `mise run agent` script (`scripts/task-agent.ts`, which
needs a local Ollama by default), whose approval loop is `runAgentSession` in `scripts/agent-session.ts`: it asks y/n
before each write (only `y` or `yes` approves, and input that ends at the question denies), denies every pending
call without asking when standard input is not a terminal, resumes at most `MAX_APPROVAL_ROUNDS` times, and
exits 0 only when the run completed. The scan test `tests/unit/agent-scans.test.ts` fails when `new ToolLoopAgent`
appears outside `src/lib/ai/agent.ts`, or `eval(` or `new Function` appears anywhere, in the files under `src/`,
`scripts/`, or `tests/`, as whole words and comments included (the scan test itself and `tests/fixtures/`
excepted). It does not read `docs/`, the specs, or the steering files; `check:model-ids` is a different scan, and
it does read `docs/`.

Stage 6 (provider abstraction) is complete. Its PR (#21) was
merged into `main` on 2026-12-05 (merge commit `11bbf1e`). It adds
`src/lib/ai/model.ts`, the one place that chooses the provider and the model. `selectModel(read)` takes the
values through a reader, validates them with one Zod schema, and builds the model object from allowlisted IDs
only; `selectModelFromEnv()` is the thin entry that reads the process environment. The five variables are
`AI_PROVIDER` (`openai`, `anthropic`, `google`, or `ollama`; empty means `ollama`), `AI_MODEL` (a value from the
allowlist of the chosen provider; empty means the first one), and one API key per cloud provider
(`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`); only the key of the chosen provider is
read. Invalid settings throw `ModelConfigError`, which holds the names of the invalid variables and the accepted
values, never a value that was set, and has no `cause`. Each cloud model object is built with
`create*({ apiKey, baseURL })`, and `PROVIDER_BASE_URLS` fixes where each request goes, so that a base-URL
variable in the environment never decides where a key is sent. The Ollama address stays fixed in `ollama.ts`.
The Web server checks the settings once at start: Next.js calls `register` in `src/instrumentation.ts`, which, in
the Node.js runtime only, loads `src/lib/ai/model-startup.ts` and runs `checkModelEnvAtStartup`; a
`ModelConfigError` becomes one fixed sentence on standard error and exit code 1, before the server takes a
request. Four entries now take their model from `model.ts`: `POST /api/chat` (it calls `selectModelFromEnv()` on
each request and keeps nothing) and the three manual scripts. The scripts share `scripts/model-choice.ts`:
`chooseModel` prints the provider and the model ID before any call (or prints the fixed error message, and the
script ends without a call), and `connectionHelp` picks the help lines for the chosen provider after a failed
call. The tasks `mise run hello`, `extract`, and `agent` start Node with `--env-file-if-exists=.env.local`, so a
value that the shell already sets wins over `.env.local`. `.env.example` lists the five variable names and no
value. Stage 6 adds three dependencies, each pinned to an exact version: `@ai-sdk/openai`, `@ai-sdk/anthropic`,
and `@ai-sdk/google`. `playwright.config.ts` sets all five variables to an empty string in `webServer.env`, so
that the shell and `.env.local` of a learner never reach the E2E server (Next.js keeps a variable that is already
set, even an empty one). The default is unchanged: with nothing set, every entry uses the local Ollama and needs
no API key.

Stage 7 (testing and simple evals) is complete. Its PR
(#23) was merged into `main` on 2026-12-06 (merge commit `35d2055`). It adds a
rule-based eval of `extractTask`. `src/lib/ai/eval-cases.ts` holds the committed eval set (`EVAL_CASES`) and
`parseEvalSet`, which checks its shape and throws `EvalSetError` with case labels and field names only, never a
sentence or a value. `src/lib/ai/eval-score.ts` (`scoreTask`) scores one task by three rules (`priority-match`,
`due-date-match`, `title-words`) and touches no model, clock, network, or file. `src/lib/ai/eval-run.ts`
(`runEval`) checks the set before the first call, runs the cases one at a time through `extractTask`, and stops at
the first failed call with `EvalCallFailedError`, which keeps the case ID, the failure kind, the attempts, and the
HTTP status, never the SDK error. The manual `mise run eval` (`scripts/eval.ts`; `scripts/eval-session.ts` decides
what it prints and its exit code) prints one line per case, the pass rate, and usage, and exits 0 whenever it
reaches the last case, whatever the pass rate; `verify`, the hooks, and CI never run it. Stage 7 also tightens the
gates: `mise run test` measures the branch coverage of `src/lib` with `@vitest/coverage-v8` (its one new
dependency, pinned exactly) and fails below the threshold in `vitest.config.ts`, and `mise run e2e` fails when the
smoke run outlasts the `--global-timeout` in `mise.toml`; constitution 1.2.0 replaced the two TODOs that these
values settle. A unit test that starts a manual script runs it with `runScriptTask` (and another Node child with
`runGuardedNode`) from `tests/unit/helpers/sandbox.ts`, which preloads `child-network-guard.mjs`. The guard writes
its mark when the child tries to connect, not at exit, so a child that is killed after the attempt still fails the
test. The `stop()` of a started command signals the process group only, and `readProcessState` reports a `ps`
that cannot start (as under `sandbox-exec`) as unavailable, so the tests that need it skip with a reason instead of
failing. The stage guide is [docs/stages/7-testing-and-simple-evals.md](docs/stages/7-testing-and-simple-evals.md).

Stage 8 (safety and next steps) is complete. Its PR (#26) was merged into `main` on 2026-12-06 (merge commit
`6b42a2c`), with no new third-party dependency. It adds `src/lib/ai/limits.ts` as the single point of definition for the limit constants (10 at stage 8, 12 since ADR 8-11) and the default chat bucket key (`CHAT_MAX_BODY_BYTES`, `CHAT_MAX_MESSAGES`,
`CHAT_MAX_MESSAGE_CHARS`, `CHAT_MAX_TOTAL_CHARS`, `CHAT_MAX_ID_CHARS`, `CHAT_MAX_OUTPUT_TOKENS`, `CHAT_RATE_LIMIT`, `CHAT_RATE_LIMIT_KEY`,
`EXTRACT_MAX_TEXT_CHARS`, `AGENT_MAX_REQUEST_CHARS`, `DEFAULT_AGENT_LIMITS`, `AGENT_LIMIT_CEILINGS`,
`MAX_APPROVAL_ROUNDS`), along with `LimitConfigError`, the injectable-clock in-memory fixed-window rate limiter
`createRateLimiter`, and the bounded UTF-8 body reader `readBodyWithinLimit`. `handleChatRequest`
(`src/lib/ai/chat.ts`) now enforces `rate limit (429 + Retry-After) → body size (413 / 400 invalid-body) → strict schema + count/length limits (400)`
before calling the model, using the single default bucket key (ignoring untrusted `X-Forwarded-For` / `X-Real-IP`
headers) and logging nothing on rejection; `src/app/api/chat/route.ts` is unchanged. `parseChatRequest`
(`src/lib/ai/chat-request.ts`) adds stages 8–10 (`too-many-messages`, `message-too-long`, `total-text-too-long`).
`extractTask` (`src/lib/ai/extract-task.ts`) enforces `EXTRACT_MAX_TEXT_CHARS`, `createGuardedAgent`
(`src/lib/ai/agent.ts`) enforces non-blank requests and `AGENT_MAX_REQUEST_CHARS`, and `agent.ts` and
`scripts/agent-session.ts` re-export agent/session limits from `limits.ts` so numeric definitions live in one place.
Stage 8 also adds structural prompt-injection boundary tests (`tests/unit/prompt-injection.test.ts`; no keyword
blocklist filter), mocked `413` / `429` E2E tests in `tests/e2e/chat.spec.ts`, the Stage 8 guide
[docs/stages/8-safety-and-next-steps.md](docs/stages/8-safety-and-next-steps.md) with verified
`from-genai-to-agentic-ai` module links for all six out-of-scope domains, the 8-stage roadmap table in `README.md`,
and offline link verification (`tests/unit/graduation-links.test.ts`). The commands below are the tasks that
`mise tasks ls` lists.

Security review 2026-12-10 (unplanned work, after stage 8): an unauthenticated `/api/chat` was reachable from the
network under `next start`, which binds `0.0.0.0` by default. `package.json` `start` and `dev` now pass
`--hostname 127.0.0.1` (ADR 8-10). `streamChat` now passes `CHAT_MAX_OUTPUT_TOKENS` (2,048) to
`streamText`, and `id` / `messageId` are capped at `CHAT_MAX_ID_CHARS` (128) (ADR 8-11); both constants are in
`limits.ts`. The LOW (one global rate-limit bucket) is kept as a recorded choice for a one-learner,
loopback-only lab (ADR 8-12). A browser must open `http://127.0.0.1:3000`, not `localhost`, because
`request.url` follows the bind host and the same-origin check compares `Origin` with it.

## Sources of truth

| Topic | File |
| --- | --- |
| Non-negotiable principles (MUST / MUST NOT) | [.sdd/memory/constitution.md](.sdd/memory/constitution.md) |
| Design decisions (D1–D6 and each stage's ADRs), dependency policy, lessons | [docs/design/](docs/design/) |
| Product, tech, and structure conventions | [.sdd/steering/](.sdd/steering/) |
| Versions | `mise.toml`, `package.json`, `pnpm-lock.yaml` (version numbers in docs are dated reference values only) |

When this file and the constitution disagree, the constitution wins.

## Commands

Run tools through mise first, then `pnpm exec`. Never call bare tools. Git hooks call
mise-managed tools from `PATH`, so mise must be active in the shell.

| Purpose | Command |
| --- | --- |
| Offline gate: lint / format check, typecheck, model IDs, secret scan, unit tests with the branch-coverage threshold, E2E smoke under its time limit | `mise run verify` (`mise run gate` is an alias) |
| Dependency vulnerability scans that need the network: osv-scanner, then `pnpm audit --audit-level=high` | `mise run security` (runs `security:osv`, then `security:audit`) |
| Lint / format check only (Biome, no writes) | `mise run check` |
| Typecheck (`next typegen`, then `tsc --noEmit`) | `mise run typecheck` |
| Hard-coded model ID check | `mise run check:model-ids` |
| Secret scan of the history reachable from `HEAD` (gitleaks, values redacted) | `mise run check:secrets` |
| Unit tests (Vitest) with branch coverage of `src/lib`; fails when no test runs or the coverage is below the threshold in `vitest.config.ts` | `mise run test` |
| E2E smoke tests (Playwright, `@smoke` only); fails when the whole run outlasts the `--global-timeout` in `mise.toml` | `mise run e2e` |
| Production build (`next build`; the CI `verify` job runs it after `e2e:all`, `verify` and the hooks do not) | `mise run build` |
| All E2E specs, `@smoke` included (Playwright; the CI `verify` job runs it, `verify` and the pre-push hook do not) | `mise run e2e:all` |
| Dependency update candidates (writes nothing; exits 1 when there are candidates) | `mise run outdated` |
| Print runtime versions (for records, not pass/fail) | `mise run runtime` |
| First setup after cloning: frozen install, test browser, git hooks | `mise run setup` |
| Single unit test file / test name | `pnpm exec vitest run tests/unit/<subject>.test.ts` / `pnpm exec vitest run -t "<name>"` |
| Call the model chosen by `AI_PROVIDER` / `AI_MODEL` (Ollama by default) once and print the provider, the model ID, the reply, and usage; reads `.env.local` if present (the default needs Ollama, a cloud provider needs its API key; not part of `verify`) | `mise run hello` |
| Ask the model chosen by `AI_PROVIDER` / `AI_MODEL` (Ollama by default) for one task in a fixed sentence and print the task and usage; reads `.env.local` if present (the default needs Ollama, a cloud provider needs its API key; not part of `verify`) | `mise run extract` |
| Score the model chosen by `AI_PROVIDER` / `AI_MODEL` (Ollama by default) on the committed eval set and print one line per case, the pass rate, and usage; the exit code is 0 whenever the run reaches the last case, whatever the pass rate; reads `.env.local` if present (the default needs Ollama, a cloud provider needs its API key; not part of `verify`) | `mise run eval` |
| Let the model chosen by `AI_PROVIDER` / `AI_MODEL` (Ollama by default) work on an in-memory task list, asking y/n before each write in a terminal, and denying every write without asking when standard input is not a terminal; reads `.env.local` if present (the default needs Ollama, a cloud provider needs its API key; not part of `verify`) | `mise run agent` |
| Start the development server at http://127.0.0.1:3000, bound to the loopback address only (the chat route calls the model chosen by `AI_PROVIDER` / `AI_MODEL`, Ollama by default; the server ends at start when the settings are invalid; not part of `verify`) | `mise run dev` |

`mise run verify` runs its steps one after another and stops at the first failure:
`check` → `typecheck` → `check:model-ids` → `check:secrets` → `test` → `e2e`. It must
stay offline, deterministic, and non-empty. Zero executed tests is a failure: never
enable `passWithNoTests`. Unmocked network access fails the test. It also fails when the branch
coverage of `src/lib` is below the threshold (`test`; the one place is `vitest.config.ts`) and when
the E2E smoke run outlasts its time limit (`e2e`; the one place is the `--global-timeout` in
`mise.toml`). Neither value is written in this file.

Checks that need the network are not in `verify`; they live in `mise run security`. Both
sets still run before code lands: the pre-push hook runs `security` together with
`verify`'s unit and E2E smoke tests, and the required CI job runs all of `verify`, then
`security`, then `e2e:all`, so the split removes no check.

`mise run e2e:all` runs every spec under `tests/e2e/`, not only `@smoke`. Only the CI `verify`
job runs it, so `verify` and the pre-push hook stay small. Playwright starts its own server on port
3100 and never reuses the one that `mise run dev` starts on port 3000. That server gets the five model
variables as empty strings, so it starts with Ollama whatever the shell or `.env.local` holds.

### Git hooks (lefthook)

- pre-commit (parallel): `gitleaks git --pre-commit --staged --redact
  --ignore-gitleaks-allow` on the staged changes, Biome on staged files,
  `mise run typecheck`, `mise run check:model-ids`.
- commit-msg: Conventional Commits (`scripts/check-commit-msg.mjs`).
- pre-push (serial, cheapest first, stops at the first failure): `mise run security:osv`,
  `mise run security:audit`, `mise run test`, `mise run e2e`. The two security jobs need
  the network.

`lefthook.yml` sets `assert_lefthook_installed: true`, so a hook that cannot find lefthook
fails instead of passing.

### CI (GitHub Actions)

- `ci.yml`, job `verify` (required): `mise run runtime`, `mise run verify`,
  `mise run security`, `mise run e2e:all`, `mise run build`, then fails if tracked files changed.
- `security-daily.yml`: `mise run security` every day.
- `codeql.yml`: CodeQL for `javascript-typescript` and `actions` (not a required check; ADR 8-13).

CI runs the same mise tasks as the hooks, so a hook skip never removes a check. Skip a
hook only after showing the failure is environmental (it reproduces on the base branch),
and record the skip in the PR body.

## Architecture

One Next.js App Router app. UI and route handlers live in `src/app/`. Server-side AI
logic lives in `src/lib/ai/`, one concept per file. `app` may import `lib`; `lib` never
imports `app`. Gate scripts live in `scripts/`. As of stage 8, `src/` holds:

- `src/app/layout.tsx`, `src/app/page.tsx` (Server Components; the page renders `<Chat />`), and
  `src/app/globals.css` (Tailwind CSS v4).
- `src/app/chat.tsx`: the chat screen, and the only file with `"use client"`. It calls `useChat` and
  imports no server-only module.
- `src/app/api/chat/route.ts`: `POST /api/chat`. It hands the request and `selectModelFromEnv().model` to
  `handleChatRequest` and does nothing else; it reads no environment variable and names no model ID or provider.
- `src/instrumentation.ts`: `register`, which Next.js calls once when a server instance starts. In the Node.js
  runtime only, it loads `model-startup.ts` and runs the startup check. It reads `NEXT_RUNTIME` and no other
  environment variable.
- `src/lib/ai/model-allowlist.ts`, `model.ts` (`selectModel`, `selectModelFromEnv`, `ModelConfigError`,
  `PROVIDER_BASE_URLS`), `model-startup.ts` (`checkModelEnvAtStartup`), `limits.ts` (all 12 limit constants +
  `CHAT_RATE_LIMIT_KEY`, `LimitConfigError`, `createRateLimiter`, `readBodyWithinLimit`), `basics.ts` (`callModel`,
  `toCallFailedError`), `chat.ts` (`streamChat`, `handleChatRequest`), `same-origin.ts` (`checkSameOriginJson`, the 403 / 415 check that `handleChatRequest` runs before the rate limit), `chat-request.ts` (`parseChatRequest`),
  `extract-task.ts` (`extractTask`, `TASK_SCHEMA`), `agent.ts` (`createGuardedAgent`, `STOP_REASONS`,
  `AgentConfigError`), `task-store.ts` (`createTaskStore`), `ollama.ts` (among the files of `src/` and
  `scripts/`, only `model.ts` imports it), and the three eval modules of stage 7: `eval-cases.ts` (`EVAL_CASES`,
  `parseEvalSet`, `EvalSetError`), `eval-score.ts` (`scoreTask`, the three rules), and `eval-run.ts` (`runEval`,
  `EvalCallFailedError`). `eval-run.ts` is the only one that calls a model, through `extractTask`; `eval-cases.ts` imports
  `extract-task.ts` for the priority constants only, and `eval-score.ts` imports types only; neither reads a clock,
  an environment variable, a file, or the network. `limits.ts` imports only `server-only` and touches no model ID,
  environment variable, network, or filesystem.

`scripts/hello.ts`, `scripts/extract-task.ts`, `scripts/task-agent.ts`, and `scripts/eval.ts` get their model from
`selectModelFromEnv` (`scripts/eval-session.ts` holds what `eval.ts` prints and its exit code) and share `scripts/model-choice.ts` (`chooseModel`, `connectionHelp`). They and the chat
route (under `mise run dev`) are the only code that calls a real model, the one that `AI_PROVIDER` and
`AI_MODEL` choose, a cloud provider included; they run by hand and never under `verify`, the hooks, or CI.

Several concepts have exactly one place where they are defined, and a check enforces it.
All five rows are in place:

| Concept | Defined only in | Enforced by | Status |
| --- | --- | --- | --- |
| Model IDs | `src/lib/ai/model-allowlist.ts` | `check:model-ids` (test fixtures excepted) | in place (stage 1) |
| Ollama address and model object (`OLLAMA_BASE_URL`, `OLLAMA_MODEL_ID`, `createOllamaModel`) | `src/lib/ai/ollama.ts` | `tests/unit/chat-contract.test.ts` scan: `createOpenAICompatible(` and `11434` appear in no other file under `src/`, `scripts/`, `tests/` (fixtures excepted) | in place (stage 3) |
| Agent construction | `createGuardedAgent` in `src/lib/ai/agent.ts` | `tests/unit/agent-scans.test.ts` scan: `new ToolLoopAgent` appears in no other file under `src/`, `scripts/`, `tests/`, as a whole word and comments included (the scan test itself and fixtures excepted); `tests/unit/agent-contract.test.ts` checks that `agent.ts` holds exactly one such call, and its `@ts-expect-error` lines, which `mise run typecheck` checks, pin that the options accept only `model`, `store`, and `limits` | in place (stage 5) |
| Provider/model selection (`AI_PROVIDER`, `AI_MODEL`, the three API key variables, `selectModel`, `PROVIDER_BASE_URLS`) | `src/lib/ai/model.ts` | `tests/unit/model-contract.test.ts` scan: `createOpenAI(`, `createAnthropic(`, `createGoogleGenerativeAI(` and the specifiers of `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google` appear in no other file under `src/`, `scripts/`, `tests/`, and none of the five variables is read by name outside `model.ts`; no environment object is reached in `src/` or `scripts/` outside `model.ts`, except `process.env.NEXT_RUNTIME` in `src/instrumentation.ts`; fixtures under `tests/fixtures/` are not scanned. `tests/unit/model-startup.test.ts` startup check: an invalid `AI_PROVIDER` ends `next dev` with a fixed sentence before it takes a request | in place (stage 6) |
| Input limits and rate limiting (all 12 limit constants, `CHAT_RATE_LIMIT_KEY`, `createRateLimiter`, `readBodyWithinLimit`) | `src/lib/ai/limits.ts` | `tests/unit/limits.test.ts`, `tests/unit/chat-limits.test.ts` (429 / 413 / 400 and rejection precedence), and `tests/unit/limits-contract.test.ts` (`server-only`, isolation scans, positive finite integer invariants, and AST scan forbidding duplicate declarations of all 12 constants and the bucket key in `src/` and `scripts/`) | in place (stage 8) |

Tests live in `tests/unit/` (Vitest) and `tests/e2e/` (Playwright). Never put tests next
to the sources. E2E tests import `test` and `expect` from `tests/e2e/fixtures.ts`, whose
network guard fails a test that requests another origin. Shared test code lives in
`tests/unit/setup/` (network guard, zero-test reporter), `tests/unit/helpers/`, and
`tests/fixtures/` (inputs for the gate self-checks). A unit test that starts a manual script runs it with
`runScriptTask` (`tests/unit/helpers/sandbox.ts`), which preloads `tests/unit/helpers/child-network-guard.mjs`
into the child and fails the test when the child tried to connect, because the guard of the test process does not
reach a child. Unit tests that touch AI code use the
`MockLanguageModelV4` of `ai/test`. E2E tests never reach the real chat route or a real model. They
mock `/api/chat` as a UI message stream in one of two ways, both in `tests/e2e/helpers/chat-mock.ts`
(constitution 1.1.1): `routeChat` answers each request at once through `page.route`, and
`installStreamingChat` wraps the page's `fetch` before the page loads, so that a test pushes the reply
piece by piece (`route.fulfill` returns a whole body at once). The network guard in
`tests/e2e/fixtures.ts` also fails a test whose request reaches `/api/chat` on the app's own origin
without a mock.

### Stage layout

The stage number is the spec number. What stays on `main` for a stage:

```
docs/stages/<n>-<slug>.md        read -> run -> modify -> pass the tests
docs/design/                     the stage's decisions (ADR N-M), distilled
src/...                          implementation
tests/...                        acceptance tests, linked from the stage doc
```

The SDD working files of a stage (`specs/<NNN>-<slug>/`: spec, plan, research, tasks, traceability, pdca;
and `.sdd/reviews/`) live only on the stage's branch. Before the stage PR merges, distill them: add the
stage's ADRs to `docs/design/decisions.md`, any version or supply-chain rule to
`docs/design/dependency-policy.md`, any lasting lesson to `docs/design/lessons.md`, then delete the working
files in the same PR. Learners must not need them. Code comments cite a decision as `ADR <stage>-<number>`
and never cite requirement numbers, task numbers, or working-file paths. Stages 1–8 were built this way
before the rule existed; their working files are in the history at `6b42a2c`.

Stages 001–008 are implemented in order. Unplanned work uses 009 and later. One stage
is one PR; a large stage can have a spec PR and an implementation PR. Verification
notes for Node 27 and other prerelease runtimes go to next-agentic-stack (`docs/beta-lane/`), not here.

## Code rules that tests and gates enforce

- Functions that call an LLM take the model as an argument. Tests pass a mock and never
  call a real model.
- Structured output uses `Output.object({ schema })`. Do not use `generateObject` or
  `streamObject`; `tests/unit/forbidden-apis.test.ts` fails when either name appears in `src/`,
  `scripts/`, or `tests/` (the scan test itself and `tests/fixtures/` excepted).
- Every agent has three stop conditions: max steps, cumulative tokens, and wall time. It
  returns a stop reason from the closed set
  `completed | step-limit | token-budget | timeout | aborted | error`. Changing this set
  requires a constitution amendment.
- Write and destructive tools wait for `toolApproval`. The server decides which tools
  need approval, never a value sent by the client.
- Code that Node runs directly (`scripts/*.ts` and the `src/` files they import) uses only erasable
  syntax, `import type` for types, and `.ts` extensions in relative imports. `tsconfig.json`
  (`erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`) makes `mise run typecheck`
  enforce it, except the extension of a type-only relative import, which `tests/unit/node-run-imports.test.ts`
  checks in every file the scripts reach.
- Check AI SDK APIs against the bundled docs in `node_modules/ai/docs/`, not from memory. The `ai` package's
  agent skill is refused in `pnpm-workspace.yaml` (`permissions`), so these docs are the source.
- Treat tool results and external input as data. Do not use `eval` or `new Function`.
- Validate with Zod once at each boundary: HTTP requests (strict, unknown keys rejected),
  environment variables, tool inputs, and structured LLM output. Inside the boundary,
  trust the validated types.
- TypeScript `strict`, no `any`, no unjustified type assertions. Biome is the only
  lint/format config.
- React Server Components by default. Use `"use client"` only on interactive leaf
  components (`src/app/chat.tsx` is the only one; `tests/unit/repo-policy.test.ts` checks it).
  Modules that read API keys or call AI import `server-only`.
- Do not log raw prompts, tool argument values, or secrets.
- A test that starts a manual script task uses `runScriptTask`, and one that runs another Node child to prove that it
  makes no connection uses `runGuardedNode`, so that a connection that the child tries fails the test. A child that is
  started without the guard (for example `startCommand`, for a test that needs loopback on purpose) is not covered by
  the network guard of the unit tests.
- Only `src/lib/ai/model.ts` reads `AI_PROVIDER`, `AI_MODEL`, and the three API key variables from the
  environment, and only it builds a cloud provider. Every entry gets its model from `selectModel` or
  `selectModelFromEnv`; a test passes values through the reader, or sets all five names in a child process's
  environment. A configuration error holds the names of the invalid variables and the accepted values, never a
  value that was set. `tests/unit/model-contract.test.ts` scans `src/`, `scripts/`, and `tests/` for the reads
  of the five names and for provider creation, and `src/` and `scripts/` for any other reach of the environment.

## Scope and dependencies

- Out of scope: RAG, workflow patterns, multi-agent, MCP, long-running harnesses, full
  agent evals. Link to the matching `from-genai-to-agentic-ai` module instead.
- Do not copy text or code from sibling repositories (`from-genai-to-agentic-ai`,
  `next-agentic-stack`, `sdd-tdd-kit`). Link to them.
- Add a third-party dependency, CI job, or external service only after the plan declares
  it.
- Pin dependencies and tools to exact versions that were published at least 24 hours ago
  (`minimumReleaseAge: 1440`, no `minimumReleaseAgeExclude`). Never use `latest`,
  `canary`, or `beta` tags or ranges. Pins are snapshots that get raised on security
  fixes and in the weekly update; do not hard-code version numbers in tests or docs
  checks.
- Raise `ai` and `@ai-sdk/react` in the same update: each `@ai-sdk/react` release depends on one exact
  `ai` version, so raising only one leaves them mismatched (ADR 3-1 in
  [docs/design/decisions.md](docs/design/decisions.md)). The pairing is the output of
  `pnpm view @ai-sdk/react@<version> dependencies.ai`.
- Base claims about library APIs, versions, and model IDs on official docs plus an actual
  install and run, and record the evidence in the stage's working notes (see "Stage layout"). AI SDK 7,
  TypeScript 7.1 beta, and Next.js canary often differ from what older write-ups say.
- Next.js ships its docs for the installed version in `node_modules/next/dist/docs/`. Read
  the relevant guide there before writing Next.js code, and heed its deprecation notices:
  this canary has breaking changes in APIs, conventions, and file structure.
- Raise the Next.js version through the weekly `mise run outdated` and a `build(deps):`
  commit, not through `next upgrade`. `next.config.ts` sets `agentRules: false` and
  `experimental.agentUpgrade: false`, so `next dev` does not rewrite this file.

## Process

- Work follows the sdd-tdd-kit pipeline per stage: `/sdd-init` → `/sdd-spec` →
  `/sdd-plan` → `/sdd-validate-plan` → `/sdd-tasks` → `/sdd-impl` → `/sdd-ship` →
  `/sdd-reflect`. A human approves requirements, design, and tasks; no bulk
  auto-approval.
- Test first: write a failing test, confirm it fails, then implement. A bug fix starts with
  a failing reproduction test. When a test fails unexpectedly, find the root cause instead
  of skipping, retrying, or loosening the assertion.
- After each implementation phase, a reviewer from a different model family does one
  adversarial review. Store one file per round in `.sdd/reviews/` on the stage branch and never
  overwrite past rounds. A review file holds the reviewer's final message and the adjudication, not
  the whole transcript (save Codex output with `codex exec -o`). The reviews are working files:
  they are deleted with the rest before the stage PR merges.
- After a stage PR is merged, the `/sdd-reflect` PR also updates "Current state" in this
  file and the steering (`.sdd/steering/structure.md`) to the merged state, with the PR
  number and merge commit. No separate docs PR follows the merge.
- Version bumps use `build(deps):` or `fix(security):` and cite the advisory ID or release
  note in the body.

## Language

Specs, stage docs, the constitution, and steering are written in Japanese. Code,
identifiers, comments, paths, commit messages, PR titles and bodies, and this file are in
English.
