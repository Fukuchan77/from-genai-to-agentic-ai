# 004-harness-evals-safety — Task-graph sanity review (2026-12-14)

- Mode: independent (fresh subagent; read spec.md, plan.md, tasks.md, tasks-generation.md, tasks-parallel-analysis.md directly, and checked the claims against the current code)
- Scope: the six checks in tasks-generation.md "Task-graph sanity review". The mechanical structural checks were not repeated.
- Risk trigger: `/sdd-tasks` Step 4.5. The trigger is addressed: the graph is not yet usable. Eight BLOCKING findings, listed below.

## Critique

### [HIGH] B1 — Gate goes red once tools declare `externalContent`, because existing `buildToolSet` callers get no `runtime.safety`. Two gate tests have no owner after that point.
**Location**: specs/004-harness-evals-safety/tasks.md:279-285 (8.2), :293-299 (8.4), :440-446 (12.2), :468-474 (13.1)
**Issue**: Task 8.2 makes `buildToolSet` throw `ConfigError` when a tool declares `externalContent` and there is no `runtime.safety`. Tasks 8.4, 12.2 and 13.1 add those declarations to tools that existing callers build without `safety`. The callers are wired later (19.2, 20.7) or never.
**Evidence**: 8.2: "`externalContent` を宣言したツールを含むのに `runtime.safety` がなければ `ConfigError` を投げる". The current callers that will throw:
- `packages/ai-core/src/helpdesk/run.ts:116` (`createSearchKnowledgeBaseTool` → `rag-result` in 8.4). Not fixed until 19.2, which depends on 14.4.
- `apps/web/app/api/agent/tools/route.ts:70` (weather, web search), `rag/agent/route.ts:67`, `mcp/chat/route.ts:101` and `mcp/compare/route.ts:70` (MCP tools get `mcp-response` in 12.2; `compare/route.test.ts:115` also uses `createFileTools`, which gets `file-content` in 13.1). Not fixed until 20.7.
- `packages/eval-suite/tests/regression/tool-agent-run.test.ts:73-79` (weather + web search) and `mcp-fatal-stop.test.ts:153-154` (`reg.toolsFor(...)`). These are gate tests, and no task after 3.3 has them in its `_Boundary:_`, so they stay red.
- `tests/capability/mcp-compare.local.test.ts:225` and `research-quality.local.test.ts:176` (after 19.1) also have no owner. They are local-only.

**Confidence**: high
**Fix**: Add a task right after 8.4 and before 12.2/13.1: "existing `buildToolSet` call sites pass a `createRunSafety(...)`". Its boundary: helpdesk/run.ts, the 4 web routes, and the 4 eval-suite tests above (add them to the plan's File Structure Plan). 19.2 and 20.7 then add only the warnings and sanitization. The alternative is to move the `safety`-required `ConfigError` out of 8.2 into a task that depends on 19.x and 20.7.

### [HIGH] B2 — Task 2.1 turns the gate red: `load.test.ts` requires `.env.example` to list exactly `ENV_KEYS`, but `.env.example` belongs to 2.2
**Location**: tasks.md:69-75 (2.1), :76-82 (2.2)
**Issue**: 2.1 adds 14 env keys to the schema/`ENV_KEYS`. `.env.example` is outside 2.1's boundary, so 2.1 cannot finish green.
**Evidence**: `packages/ai-core/src/config/load.test.ts:198`: `expect(envNamesFromExample().sort()).toEqual([...ENV_KEYS].sort());`. 2.1's boundary is `env-schema.ts … feature-requirements.test.ts` only. 2.2's is `.env.example, turbo.json`.
**Confidence**: high
**Fix**: Move `.env.example` into 2.1's boundary and Done when. Keep 2.2 for `turbo.json` only, or merge 2.1 and 2.2.

### [HIGH] B3 — Tasks 3.3, 3.4 and 3.5 need `defineSystemPrompt` from `@platform/ai-core/context`, but that subpath exports nothing until 11.6
**Location**: tasks.md:41-47 (1.2), :97-103 (3.1), :111-131 (3.3–3.5), :412-418 (11.6)
**Issue**: 1.2 creates `context/index.ts` "空の公開 API". 3.1's boundary does not include it, and only 11.6 publishes C1–C4. Consumers outside ai-core may import only `package.json#exports` subpaths, yet 3.3 (eval-suite tests) and 3.4 (web routes) must call `render()` before 3.5 removes the raw `string`.
**Evidence**: 3.4: "`@platform/ai-core/context` のテンプレート … の `render()` を渡し". Inline raw strings with no ai-core-side template exist today: `apps/web/app/api/mcp/compare/route.ts:77-78`, `eval-suite/tests/regression/tool-agent-run.test.ts:89`, `mcp-fatal-stop.test.ts:164`. The ai-core exports list contains no `./context` yet.
**Confidence**: high
**Fix**: Add `ai-core/context/index.ts` to 3.1's boundary. Its Done when becomes: "`@platform/ai-core/context` が `defineSystemPrompt`・`RenderedSystemPrompt`・`EXTERNAL_CONTENT_CLAUSE` を公開する". 11.6 then extends the file.

### [HIGH] B4 — Tasks 13.1 and 13.3 claim behaviour of the SDK approval stop but do not depend on 9.1, directly or transitively
**Location**: tasks.md:468-474 (13.1), :482-488 (13.3)
**Issue**: Both prove "no execution without approval" through a `mock` model run. That needs `createGuardedAgent` to map `policy` to `toolApproval`, which is 9.1. The closure of 13.1 (8.2→8.1/7.4/…; major deps 8.3, 11.1, 12.3) and of 13.3 does not contain 9.1.
**Evidence**: 13.1: "ゲート付きで `deleteFile` を承認なしに呼ぶとファイルが残る（`mock` のモデルで承認要求の停止を確認）". 13.3 Prove: "承認時だけ送る → 拒否でも送る経路を作る（ツールの `execute` を承認前に呼ぶ）".
**Confidence**: high
**Fix**: Add `9.1` to `_Depends:_` of 13.1 and 13.3, and to major 13.

### [HIGH] B5 — Task 19.1 must change `research/tools.ts`, which is in neither the task boundary nor the plan
**Location**: tasks.md:797-803 (19.1); plan.md:559, :565 (File Structure Plan)
**Issue**: The arXiv abstract tool and the hand-written `ExternalContentLog` record it must de-duplicate both live in `research/tools.ts`. 19.1 can touch only supervisor.ts, subagents.ts and subagents.test.ts.
**Evidence**: `packages/ai-core/src/research/tools.ts:133`: `externalContent?.record({ kind: "arxiv-abstract", source: paper.arxivId });`. Tool definitions are at `tools.ts:146` and `:180`. 19.1 Prove: "要旨のツールの `externalContent` の宣言を外す" and "既存の手書きの記録を残したまま `ingest` も記録する".
**Confidence**: high
**Fix**: Add `ai-core/research/tools.ts` and `tools.test.ts` to the plan's File Structure Plan row for research and to 19.1's boundary. This is a one-line plan fix, not a design gap.

### [HIGH] B6 — Generated E2E SSE fixtures must change, but no task or plan entry owns `apps/web/e2e/fixtures/*`
**Location**: tasks.md:867-880 (20.7, 20.8), :895-901 (20.11); plan.md:652
**Issue**: 18 route tests assert "matches the generated SSE fixture", for example `agent/tools`, `mcp/chat`, `rag/agent`, `research` and `helpdesk`. 20.7 and 20.8 change those streams: tool outputs get `<external-content>` wrapping, and `createSanitizingUIStream` re-chunks text deltas by line. The fixture files (`agent-weather.sse`, `mcp-chat.sse`, `rag-agent-*.sse`, `research.sse`, `helpdesk.sse`, …) are outside every boundary. 20.11 also needs new `safety-*.sse` fixtures generated from the 20.3/20.4 route tests: `mock-api.ts` serves only generated fixtures and "never written by hand: `mise run e2e:fixtures`".
**Evidence**: `grep -rl "generated SSE fixture" apps/web/app` lists 18 route tests. `apps/web/e2e/support/mock-api.ts:6-7`.
**Confidence**: medium (re-chunking is certain; whether each fixture actually changes depends on the mock deltas)
**Fix**: Add `web/e2e/fixtures/*.sse|*.json` to the plan's File Structure Plan. Put it in the boundaries of 20.3, 20.4, 20.7, 20.8 and 20.11, with Done when "`mise run e2e:fixtures` で再生成し、差分をコミット". Add a "generated SSE fixture" test for the safety routes in 20.3 and 20.4.

### [HIGH] B7 — Nothing gives `sendHelpdeskReply` the approval ID it must store
**Location**: tasks.md:475-488 (13.2, 13.3); plan.md:205-206 (C11), :159 (ledger API)
**Issue**: `Mailbox.send({ ticketId, body, approvalId })` and `helpdesk_outbox.approval_id` require the approval ID. The tool's input is `{ ticketId, body }`, and the model must not supply it. `AciToolContext` carries only `abortSignal`, `clock` and `toolCallId`. `ApprovalLedger` has no lookup by `toolCallId`, and `createSendHelpdeskReplyTool(deps: { mailbox; tickets })` gets no gate or ledger.
**Evidence**: `packages/ai-core/src/aci/types.ts:39-44`. 13.3: "承認されたときだけ疑似メールボックスへ送り（承認 ID を記録）". Prove: "承認 ID の記録 → `approvalId` に空文字を渡す".
**Confidence**: high
**Fix**: Give one task the delivery path. Either 7.2 adds `ApprovalLedger.findConsumed(runId, toolCallId)` and 8.3 adds `approvalId?` to `AciToolContext` for tools executed after a consumed approval, or 13.3's deps take the gate. State it in that task's Done when and Prove, and make 13.3 depend on it.

### [HIGH] B8 — Task 8.3's wrapping of external-content tool outputs would break the M1 Generative UI cards; the graph does not say whether wrapping is model-only
**Location**: tasks.md:286-292 (8.3); plan.md:146, :170
**Issue**: `RunSafety.ingest` returns "包んだ本文" (a string). If 8.3 wraps the tool's `output`, the UI part's output for `weather` and `webSearch` stops being the structured `{ ok, data }`. `WeatherCard` and `SearchResultsList` then cannot render it, and no task owns those components or the `agent-tools` E2E.
**Evidence**: `apps/web/components/agent/renderers.tsx:29-33` (`weather: WeatherCard, webSearch: SearchResultsList`). `ToolPartView.tsx:59-64` reads `{ ok, data }`. 8.3: "`externalContent` を宣言したツールでは開示後の出力に `RunSafety.ingest` による区切り・検査・taint を…掛け".
**Confidence**: medium
**Fix**: Add to 8.3's Done when: "区切りはモデルへ渡す出力（SDK の `toModelOutput`）にだけ掛け、UI ストリームのツール部品の `output` は構造化のまま". Add the mutation "UI 側の `output` も包む（カードの描画テストが落ちる）". If the UI is meant to receive wrapped text, add the cards to a task boundary instead.

### [MEDIUM] M1 — Some leaf `_Depends:_` omit producers that only the major task lists
**Location**: tasks.md:510-516 (14.1), :867-880 (20.7, 20.8)
**Issue**: If waves are computed from leaf dependencies, these leaves can be scheduled before the code they need exists. 14.1 asserts `invoke_agent → step → chat / execute_tool` spans from a guarded agent run, which needs 9.2's `telemetry` mapping; it depends on 1.2, 1.3 and 2.1 only. 20.7 and 20.8 import `createRunSafety`, `createSanitizingUIStream` and `sanitizeText` through `@platform/ai-core/safety`, which is exported in 15.4; they depend on 3.4, 8.3, 5.2, 12.2 and on 19.1, 19.2, 5.1.
**Evidence**: 14.1 `_Depends:_ 1.2, 1.3, 2.1`. 20.7 `_Depends:_ 3.4, 8.3, 5.2, 12.2`. Majors 14 and 20 list 9.2 and 15.4.
**Confidence**: high
**Fix**: Add `9.2` to 14.1 and `15.4` to 20.7 and 20.8.

### [MEDIUM] M2 — Tasks 2.1 and 14.1 both build the default Langfuse headers, and 2.1 does not depend on the S-3 spike
**Location**: tasks.md:74-75 (2.1), :515-516 (14.1)
**Issue**: 2.1 Prove: "ヘッダーの置き換え → 指定時も既定ヘッダーを残してマージする", which means config builds the defaults. 14.1: "既定ヘッダーは S-3 の結果（Basic か Bearer）と `x-langfuse-ingestion-version: 4`", with the Prove mutation "`x-langfuse-ingestion-version` を落とす". Two owners, and 2.1 cannot know the auth scheme before 1.3.
**Confidence**: medium
**Fix**: Pick one owner. Simplest: 2.1 builds `headers` (default or override) and depends on 1.3; 14.1 only passes `config.headers` to `OTLPTraceExporter` and drops its header mutation.

### [MEDIUM] M3 — Tasks 7.4 and 8.3 both claim computing `inputViolations`; 7.4 comes before `outboundTextFields` exists (8.1)
**Location**: tasks.md:251-257 (7.4), :286-292 (8.3)
**Issue**: 7.4: "`policy(toolName, input)` が…入力の違反を `decideApproval` に渡した結果を返し". 8.3: "`outboundTextFields` に挙げた入力の欄を `inspectText` で調べた結果を承認方針の `inputViolations` に渡して". Plan C6 gives this to tool-set, and 7.4 has no access to `outboundTextFields` (8.1).
**Confidence**: medium
**Fix**: In 7.4, have `policy` take violations from a hook on the bound tool set, such as `tools.inspectInput(name, input)`, and test it with a stub. 8.3 implements the hook. The current 8.3 mutation stays.

### [MEDIUM] M4 — Per-approval consumption conflicts with "on mismatch, keep the run awaiting"
**Location**: tasks.md:237-243 (7.2), :566-572 (15.3), :846-852 (20.4); spec.md Clarifications 2026-12-14 (Req 4.12)
**Issue**: When one step has several approvals and the last decision arrives, 15.3 consumes "台帳の `consume` が一致した判断だけ". Suppose approval A is consumed and approval B mismatches (409). The run goes back to awaiting, but A is now `consumed`, so any retry of A returns 409 forever. The run is stuck until it expires. This contradicts the spec's "正しい応答が届くか失効するまで、run は承認待ちのまま残る".
**Confidence**: medium
**Fix**: Make 15.3 verify every decision first, then consume all or none. For that, 7.2 adds `verify(...)` without side effects, or `consumeAll([...])` with all-or-nothing semantics. Add the mutation "1 件目を消費してから 2 件目の不一致で止める → 再試行が 409 になる".

### [MEDIUM] M5 — The over-trigger grader needs tool risk, but `Transcript` records only name and input
**Location**: tasks.md:727-733 (18.1), :741-747 (18.3); plan.md:264
**Issue**: 18.1: "`shouldAct: false` の課題では Transcript に write / destructive のツール呼び出しが 1 件でもあれば…不合格". `Transcript.steps[].toolCalls` is `{ name, input }`, so the grader cannot know the risk class.
**Confidence**: high
**Fix**: In 18.1 and 18.3, record `risk` per tool call (taken from the `GuardedToolSet` by the transcript observer), or pass a name→risk map to the grader. Amend the plan's `Transcript` type to match.

### [MEDIUM] M6 — Several "export" claims are proven only by later consumers, with no `deferred to` / `(from …)` pair; some named consumers import relatively, so the mutation never fails
**Location**: tasks.md:327 (9.2), :292 (8.3), :418 (11.6), :453 (12.3), :488 (13.3), :530 (14.3), :635 (16.6)
**Issue**: Examples: 12.3 "`index.ts` から `githubWriteServerConfig` を外す（13.4 の型検査が落ちる）", 13.3 "…（15.2 の型検査が落ちる）", 14.3 "…（15.3 の型検査が落ちる）" and 16.6 "…（17 …の型検査が落ちる）". The named consumers (13.4, 15.2, 15.3, 17) are inside ai-core, which also imports file paths directly (`from "../aci/tool-set"` and similar), so removing the index export stays green. 11.6 names eval-suite (21.x), which is not yet written when 11.6 runs.
**Confidence**: medium
**Fix**: For each claim, either write `deferred to <consumer-id>` with a matching `(from …)` in a consumer that imports through the subpath (eval-suite or web), or add a small export test per index (`import * as m from "./index"; expect(Object.keys(m)).toContain(...)`).

### [MEDIUM] M7 — Two of Task 23.2's mutations have no test that detects them
**Location**: tasks.md:1021-1027 (23.2)
**Issue**: "`mutate` から `approval-ledger.ts` を外す（…`mutate` の一覧の検査で確かめる）" and "しきい値を 0 にする（設定の検査で検出する）". No test reads `stryker.config.mjs` today (`scripts/lib/cli.test.mjs` only mentions `.stryker-tmp`), and 23.2's boundary includes no test file.
**Confidence**: high
**Fix**: Add `scripts/stryker-config.test.mjs`, or put a test in an existing `scripts/*.test.mjs`, to the plan's File Structure Plan and 23.2's boundary. It asserts the `mutate` list contains the M4 control files and that `thresholds.break >= 70`. Otherwise rewrite the two claims as `none (…)`.

### [MEDIUM] M8 — Tasks 22.1 and 22.2 state behavioural claims but write `_Prove:_ none`
**Location**: tasks.md:979-992
**Issue**: 22.1: "…を Zod で検証し", plus the table output. 22.2: "使えなければ案内を出して終了コード 1 で終わり", "Ctrl-C を `AbortSignal` に繋ぎ". These are behaviours, not setup. "手元の実行で確かめる" is not a mutation.
**Confidence**: high
**Fix**: Add adjacent tests `scripts/context/compact-log.test.ts` and `scripts/harness/run.test.ts` (in the plan's File Structure Plan) with mutations: "`--ratio` の範囲検証を外す", "`disabled` でも終了コード 0", "SIGINT で abort しない". Alternatively, move argument parsing into ai-core/eval-suite functions that already have tests.

### [MEDIUM] M9 — Tasks too large (more than about 3h): 15.3, 17.5, 14.1, 20.4
**Location**: tasks.md:566-572 (15.3, 13 claims), :678-684 (17.5, 14 claims), :510-516 (14.1, 9 claims across provider, exporter, registration, headers, span tree, failure warning and shutdown), :846-852 (20.4, 10 claims across POST and DELETE)
**Issue**: Each combines several independently testable behaviours, so one RED→GREEN cycle cannot fit in 1-3h.
**Confidence**: medium
**Fix**: Split them:
- 15.3 into (a) approve/deny resume + audit; (b) ledger mismatch, signature failure, expiry; (c) remaining budget, multi-approval wait, merged observer summary, trace continuation.
- 17.5 into (a) role tools and write restrictions; (b) `markFeaturePassing` + commit + progress + the `activeTools` signal.
- 14.1 into (a) enable/disable and registration; (b) span tree and failure handling.
- 20.4 into the approvals POST and the DELETE.

### [LOW] M10 — Task 17.9's "git init を外す（コミットが失敗する）" mutation needs the fake workspace to model repository state, which 16.3 does not promise
**Location**: tasks.md:608-614 (16.3), :712 (17.9)
**Issue**: 16.3's fake answers `init/add/commit/log/bundle create` from a script. Nothing says `commit` fails before `init`, so removing `git init` stays green.
**Confidence**: medium
**Fix**: Add to 16.3's Done when "`git init` 前の `git commit`・`bundle create` は非 0 を返す", with the mutation "init 前でも 0 を返す".

### [LOW] M11 — Task 10.3's taint mutation does not break 10.3's code
**Location**: tasks.md:361-362 (10.3)
**Issue**: "taint は下りない → Compaction の後に `RunSafety` を作り直す". `createCompactionStep` holds no `RunSafety`, so this mutation can only be planted in test wiring. The latch itself is already proven by 4.2.
**Confidence**: medium
**Fix**: Either drop the claim from 10.3, since 4.2 owns it, or prove it at the integration point that has both: 15.2's tainted run with a compaction `prepareStep`.

### [LOW] M12 — The new `helpdesk_outbox` foreign key breaks the existing helpdesk reset once outbox rows exist
**Location**: tasks.md:377-383 (11.1); `packages/ai-core/src/helpdesk/seed.ts:103`, `ticket-store.ts:359`
**Issue**: The reset runs `db.delete(helpdeskTickets)`. With `helpdesk_outbox.ticket_id → helpdesk_tickets.id` and no cascade, `mise run seed:samples --reset` fails after a `/safety` reply has been sent. No task owns seed.ts or ticket-store.ts.
**Confidence**: medium
**Fix**: In 11.1, state `ON DELETE CASCADE`, or delete the outbox in the reset, quoting the rule. Add the mutation "cascade を外す（返信のあるチケットの reset が失敗する）".

### [LOW] M13 — Task 20.4's 202 (partial-decision) path does not map duplicate or unknown approval IDs to 409 + audit
**Location**: tasks.md:557 (15.1), :851 (20.4); plan.md:426, :431
**Issue**: 15.1 rejects an unknown or already-recorded `approvalId` while decisions are still being collected. 20.4 specifies 409 and audit `rejected` only for ledger mismatches. The status and audit entry for a duplicate POST during the 202 phase are unstated.
**Confidence**: low
**Fix**: Add to 20.4's Done when "判断の途中の未知・重複の `approvalId` も 409 `approval-rejected`・監査 `rejected`", with a matching mutation.

### [LOW] M14 — Task 16.5's container test does not say what happens when the harness image is absent
**Location**: tasks.md:622-628 (16.5)
**Issue**: `mise run test:container` does not build `agentic-ai-harness:local`. If the image is missing, the test fails instead of skipping with a reason.
**Confidence**: low
**Fix**: Add "イメージがなければ理由付きでスキップ（`harness:build` を案内）" to 16.5's Done when.

### [LOW] M15 — The plan says auto-deny counts go into `HarnessReport`, but the type and Task 17.9 omit them
**Location**: plan.md:246, :254; tasks.md:706-712 (17.9)
**Issue**: plan.md:254: "`HarnessReport` と進捗ログには自動拒否の件数とツール名だけを載せ". The `HarnessReport` type at :246 has no such field, and 17.9 does not mention it. Only 17.4 (progress log) covers it.
**Confidence**: medium
**Fix**: Either add `autoDenied: { toolName; count }[]` to `HarnessReport` in the plan and to 17.9's Done when and Prove, or remove "HarnessReport と" from plan.md:254.

## Findings list (for the caller)

BLOCKING
1. B1: Tasks 8.2, 8.4, 12.2 and 13.1 make existing `buildToolSet` callers throw `ConfigError`. `eval-suite/tests/regression/tool-agent-run.test.ts` and `mcp-fatal-stop.test.ts` have no owner and stay red; helpdesk/run.ts stays red until 19.2 and the web routes until 20.7.
2. B2: Task 2.1 turns `load.test.ts` (`.env.example` == `ENV_KEYS`) red because `.env.example` belongs to 2.2.
3. B3: Tasks 3.3, 3.4 and 3.5 need `@platform/ai-core/context`, which exports nothing until 11.6.
4. B4: Tasks 13.1 and 13.3 prove the approval stop with a mock agent but do not depend on 9.1.
5. B5: Task 19.1 must edit `research/tools.ts`, which is in neither its boundary nor the plan's File Structure Plan.
6. B6: The generated E2E SSE fixtures (`apps/web/e2e/fixtures/*`) change in 20.7 and 20.8, and 20.11 needs new ones. No task or plan entry owns them.
7. B7: No path delivers `approvalId` to `sendHelpdeskReply` / `Mailbox.send`.
8. B8: Task 8.3's output wrapping is not specified as model-only (`toModelOutput`), so it would break `WeatherCard` and `SearchResultsList`.

MINOR
- M1: Leaf dependencies are missing: 14.1→9.2, 20.7→15.4, 20.8→15.4.
- M2: Tasks 2.1 and 14.1 both own the default Langfuse headers, and 2.1 does not depend on 1.3 (S-3).
- M3: Tasks 7.4 and 8.3 both claim `inputViolations`; 7.4 comes before `outboundTextFields` exists.
- M4: Per-approval consumption leaves a multi-approval run stuck after one mismatch, which contradicts the spec clarification for Req 4.12.
- M5: The over-trigger grader needs tool risk, which `Transcript` does not record.
- M6: Index-export claims have no deferred pairing, and relative imports mean the mutations never fail.
- M7: Two of 23.2's mutations need a stryker-config test that does not exist.
- M8: Tasks 22.1 and 22.2 have behavioural claims with `Prove: none`.
- M9: Tasks 15.3, 17.5, 14.1 and 20.4 are too large.
- M10: Task 17.9's `git init` mutation depends on fake-workspace state that 16.3 does not promise.
- M11: Task 10.3's taint mutation is outside its own code.
- M12: The `helpdesk_outbox` foreign key breaks the existing helpdesk reset (`seed.ts:103`, `ticket-store.ts:359`).
- M13: The 202 path in 20.4 does not map duplicate or unknown IDs to 409 + audit.
- M14: The container test does not skip when the harness image is absent.
- M15: The plan and Task 17.9 disagree on whether `HarnessReport` carries auto-deny counts.

## Verdict
REQUEST_CHANGES

VERDICT: NEEDS_FIXES

## Hallucination Signal
forced: false

---

## Re-review 1 (2026-12-15)

- Scope: only the fixes for B1-B8 and M1-M15, read in the current tasks.md and checked against the code and the installed `ai` 7.1.5. Task IDs below are the new ones.
- Result: 22 of 23 findings resolved, 1 partly resolved (M3). The fixes introduced 2 BLOCKING and 4 MINOR problems. One further MINOR problem predates the fixes.
- Leaving plan.md unedited is sufficient: tasks.md:17-27 lists every extra path and every type supplement with its owning task. N2 needs one more entry there.

### Status of the original findings

| ID | Status | Evidence in the current tasks.md |
|---|---|---|
| B1 | resolved | 8.2 no longer rejects a missing `safety`; 20.13 enables the `ConfigError` after 15.6, 19.1, 19.2 and 20.8, and owns the 4 eval-suite tests plus the ai-core tests that build such sets today. N4 covers tests not yet written. |
| B2 | resolved | `.env.example` is in 2.1's boundary, Done when and Prove. |
| B3 | resolved | 3.1 owns `context/index.ts` and `index.test.ts`, exports C1, and depends on 1.2. |
| B4 | resolved | 13.1, 13.3 and major 13 depend on 9.1. |
| B5 | resolved | 19.1 owns `research/tools.ts` and `tools.test.ts`; declared at line 22. |
| B6 | resolved | The fixtures are in the boundaries of 20.3, 20.4, 20.8 and 20.9. The lists match `apps/web/e2e/fixtures/` for every affected stream. N5 is a follow-up. |
| B7 | resolved | 7.2 `approvalIdOf` -> 7.4 handle -> 8.1 `AciToolContext.approvalId` -> 8.2 fills it -> 13.3 refuses to send without it. 7.2, 7.4, 8.2 and 13.3 each have a mutation. |
| B8 | resolved | 8.3 wraps only `toModelOutput` and keeps `{ ok, data }` in the UI, with a mutation. The installed SDK passes `toolCallId` to `toModelOutput`, so "once per `toolCallId`" is implementable. |
| M1 | resolved | 14.3 depends on 9.2; 20.8 and 20.9 depend on 15.6. |
| M2 | resolved | Only 2.1 builds the headers, and it depends on 1.3. 14.2 passes them through. |
| M3 | partly resolved | Ownership is now clear (7.4 defines the hook, 8.3 implements `inspectInput`), but 9.1 lacks the resulting dependency. See N1. |
| M4 | resolved | 7.2 `consumeAll` is all-or-nothing; 15.4 proves the other approvals are not consumed. |
| M5 | resolved | `risk` is in `StepView` (4.2, 9.2) and `Transcript` (18.1, 18.3). |
| M6 | resolved | `index.test.ts` covers 3.1, 8.3, 9.2, 11.6, 12.3, 13.3, 14.4, 16.6 and 17.10. 15.6 and 18.8 rely on web and eval-suite, which import through the subpath. |
| M7 | resolved | 23.2 owns `scripts/stryker-config.test.mjs`; both mutations now fail a test. |
| M8 | resolved | 22.1 and 22.2 have adjacent tests and mutations. The root vitest config includes `scripts/**/*.test.ts`. |
| M9 | resolved | Split into 14.1-14.3, 15.3-15.5, 17.5-17.6 and 20.4-20.5. |
| M10 | resolved | 16.3 returns non-zero for `commit` and `bundle create` before `init`, with a mutation. |
| M11 | resolved | The claim left 10.3 and is proven in 21.3 (taint survives Compaction). |
| M12 | resolved | 11.1 states `ON DELETE CASCADE`, with a mutation. |
| M13 | resolved | 20.4 maps unknown and duplicate IDs during the 202 phase to 409 + `rejected`, with a mutation. |
| M14 | resolved | 16.5 skips with a reason when Docker or the image is missing. |
| M15 | resolved | 17.10 reports `autoDenied`, with a mutation; declared at line 26. |

The `deferred to` / `from` pairs match (7.4 -> 15.3 and 15.4; 21.2 -> 21.3). I found no wrong renumbered reference in tasks.md or traceability.md.

### New findings

#### N1 [BLOCKING] 9.1 uses `inspectInput`, which only 8.3 provides, but does not depend on 8.3
**Location**: tasks.md:262 (7.4), :290 (8.2), :297 (8.3), :322 (9.1)
**Issue**: 7.4 makes `bind({ tools })` require both `riskOf` and `inspectInput` on the tool set. 8.2 supplies only `riskOf`. 9.1 must bind a real `buildToolSet` result and run it with a mock model, so before 8.3 it fails type checking or at runtime. 9.1 depends on 3.5, 8.2 and 1.3, and 8.3 can land after it.
**Evidence**: 7.4: "結合したツール集合の `riskOf(name)` と `inspectInput(name, input)` から受け取る…実装は 8.2 と 8.3".
**Confidence**: high
**Fix**: Add `8.3` to `_Depends:_` of 9.1 and major 9. This creates no cycle (8.3 depends on 8.2, 6.2, 5.1) and also covers 13.1 and the harness tasks.

#### N2 [BLOCKING] 20.4 must put a run back with its original deadline, but the session registry cannot do that and 20.4 may not change it
**Location**: tasks.md:864 (20.1), :881-886 (20.4)
**Issue**: 20.4 now requires "取り出した後の不一致では、元の期限のままレジストリへ戻す". `create()` always sets `lastActive: clock.now()`, so putting the run back extends its deadline. `sessions.ts` belongs to 20.1, whose Done when only adds `take(id)`. The "original deadline" claim also has no mutation.
**Evidence**: `apps/web/lib/server/sessions.ts`: `entries.set(id, { value, lastActive: clock.now() });`. 20.4's boundary holds only the route, its test and two fixtures.
**Confidence**: high
**Fix**: In 20.1, add a `restore` operation that puts a taken session back with its original `lastActive`, with the mutation "`restore` が現在時刻で登録する（期限が延びる）". Use it in 20.4 and list it with the supplements at lines 25-27.

#### N3 [MINOR] Two claims added by the splits have no mutation
**Location**: tasks.md:584-585 (15.3), :528-529 (14.2)
**Issue**: 15.3 claims the approved tool runs "1 回だけ", and 14.2 claims the exporter uses the configured `url`. Neither has a mutation.
**Confidence**: high
**Fix**: Add "1 回だけ → 再開時にツールを 2 回実行する" to 15.3 and "設定の URL → `url` を渡さない" to 14.2.

#### N4 [MINOR] Tests written before 20.13 may build external-content tool sets without `safety`, outside 20.13's boundary
**Location**: tasks.md:479 (13.1), :493 (13.3), :500 (13.4), :944 (20.13)
**Issue**: These tasks test tools that declare `externalContent` (the file read tools, `readTicket`, and the GitHub tool if it keeps the adapter's `mcp-response`). Nothing tells the implementer to pass `safety`. If a test omits it, 20.13 turns the gate red in `files/tools.test.ts`, `helpdesk/reply-tool.test.ts` or `safety/github-issue.test.ts`, which it does not own.
**Confidence**: medium
**Fix**: Add to 8.2's Done when, or to the conventions: "`externalContent` を宣言したツールを組み立てる新しいテストは、20.13 より前でも `createRunSafety` を渡す".

#### N5 [MINOR] The safety SSE fixtures are compared byte for byte, but contain random values and no task says how to fix them
**Location**: tasks.md:871 (20.2), :878 (20.3), :885 (20.4)
**Issue**: The SDK copies `approvalId` (from `Math.random`) and the HMAC `signature` into the approval chunk. `runId` is a random UUID, and the signing key is random per gate. `verifyOrWriteFixture` requires an exact match, so the test fails on every run unless all of these are fixed. `getApprovalGate()` has no stated way to inject a key.
**Evidence**: `ai` 7.1.5 `dist/index.js`: `const approvalId = generateId();`, and the chunk includes `signature`. The existing precedent pins `crypto.randomUUID` in `requirements/sessions/route.test.ts`.
**Confidence**: high
**Fix**: 20.2 adds a test seam that installs a gate with a fixed `secret`. 20.3 and 20.4 state that the fixture tests pin `crypto.randomUUID`, `Math.random` and the secret.

#### N6 [MINOR] 22.1 requires Zod in `scripts/`, where Zod does not resolve
**Location**: tasks.md:1032 (22.1)
**Issue**: This predates the fixes; I missed it in the first review. The root `package.json` does not declare `zod`, and resolving `zod` or `ai` from `scripts/` gives `MODULE_NOT_FOUND`. The root `package.json` is in no task's boundary.
**Evidence**: `scripts/seed-samples.ts` uses `node:util` `parseArgs` and relative imports of the ai-core sources for this reason.
**Confidence**: high
**Fix**: Have 11.6 export the argument schema from `ai-core/context`, and let 22.1 import it by relative path as `seed-samples.ts` does.

### Verdict (Re-review 1)

REQUEST_CHANGES. N1 and N2 must be fixed. Both are small edits to tasks.md, and neither needs a change to spec.md or plan.md.

VERDICT: NEEDS_FIXES

forced: false

---

## Re-review 2 (2026-12-15)

- Scope: only the N1-N6 fixes (`tasks-fix2.diff`), read in the current tasks.md and checked against the code.
- Result: all six are resolved. No BLOCKING finding remains. The diff leaves 3 MINOR wording gaps.
- I recomputed the waves from the leaf `_Depends:_`: no cycle, no forward reference, and no shared boundary between tasks in the same wave. The existing `(P)` markers still hold.

| ID | Status | Evidence |
|---|---|---|
| N1 | resolved | 9.1 and major 9 depend on 8.3. 9.1 is now in wave 6, after 8.3 in wave 5, so `riskOf` and `inspectInput` both exist. |
| N2 | resolved | 20.1 `take` returns the value with its original `lastActive`, and `restore` keeps it. 20.4 uses `restore`. Both have a mutation for an extended deadline, and the supplement is declared in the conventions. |
| N3 | resolved | 14.2 has a `url` mutation. 15.3 has a mutation that executes the approved call twice. |
| N4 | resolved | The conventions require `createRunSafety` in every test written from 8.2 onward that builds a set with `externalContent` tools, and give the reason. |
| N5 | resolved | 20.2 adds `setApprovalGateForTesting` and proves that production keeps a random key. 20.3 and 20.4 pin the secret, `crypto.randomUUID` and `Math.random`, which the installed SDK uses for `approvalId`. Both prove reproducibility. |
| N6 | resolved | 11.6 owns and exports `compactLogArgsSchema`, with mutations; `zod` is an ai-core dependency. 22.1 uses `parseArgs` and relative imports after the resolve hook, as `scripts/seed-samples.ts` does. |

### New findings

#### R1 [MINOR] 20.1 does not say whether `take` on an expired run calls `onDispose`
**Location**: tasks.md, 20.1 Done when
**Evidence**: `take` is said both to return `undefined` for an expired run and never to call `onDispose`. Today `get` disposes of an expired entry through `onDispose` (`live()` in `apps/web/lib/server/sessions.ts`). If `take` drops an expired run silently, its ledger entry is not expired and no `expired` audit entry is written.
**Confidence**: medium
**Fix**: Add "期限切れの run に対する `take` は、`get` と同じく `onDispose` を 1 回呼んで `undefined` を返す", with the mutation "期限切れを `onDispose` なしで消す".

#### R2 [MINOR] 22.1's new exit-code claim has no mutation
**Location**: tasks.md, 22.1 Done when and Prove
**Evidence**: "不正な引数では理由を出して終了コード 1 で終わり" was added. The only related mutation skips the schema; none breaks the exit code or the message.
**Confidence**: high
**Fix**: Add "終了コード 1 → 不正な引数でも 0 で終わる; 理由の表示 → 理由を出さない".

#### R3 [MINOR] No task states who validates the contents of the `--log` file
**Location**: tasks.md, 11.6 (`compactLogArgsSchema`) and 22.1
**Evidence**: The schema covers the arguments `log`, `model`, `ratio` and `memory`. The file shape `{ messages: ModelMessage[] }` appears only as a note in 22.1, which may not import `zod` or `ai`.
**Confidence**: medium
**Fix**: Have 11.6 also export a schema for the log file, and have 22.1 parse the file with it. Add the mutation "`messages` のないファイルを受け入れる".

### Verdict (Re-review 2)

APPROVE_WITH_NOTES. R1-R3 can be fixed as one-line edits or when the tasks are implemented.

forced: false

VERDICT: PASS
