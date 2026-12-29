HEAD: f80f3fcc799c554a2e6cd848f09cacb653b23909 (reviewed code). The branch moved to 1b4e951 (task 14.8) during the review; that change touches only `observability/` and `safety/external-content.ts`, which were not re-probed.

codex unavailable: provider error page (probe on 2026-12-26, as stated in the review brief). This is the fallback review by a Claude subagent, so it is a same-family review.

Target: tasks 20.3, 20.13 and 20.10, each `git diff 08b9a7e fleet/004-harness-evals-safety/<id>`. All three are ancestors of the reviewed commit.

Risk trigger (approval state and a new HTTP route; existing tests modified): **confirmed in one point, otherwise explained away**.
- Approval state: one gap, MEDIUM 1. No approval was leaked, and none ran without an answer.
- Modified tests (20.13): one test was removed, because it asserted the behaviour the task forbids (an external-content tool built without a safety). The others only gained a safety. `github-issue.test.ts` went from `toThrow()` to `toThrow(/runtime\.gate/)`, which is stricter.
- Boundary: `safety/github-issue.ts` and its test are outside the written boundary of 20.13; the user approved both. Every other changed file is inside its boundary.
- No dependency was added.

## What was run

Probes and mutants ran in a detached worktree at f80f3fc, since removed.

- `route.test.ts` (20.3): run in full only with the mutants below. The three single-kill mutants each failed a different test and passed the other 30, so every test was seen passing. On the unchanged code I ran only its fixture test.
- `tool-set`, `github-issue`, `mcp/connect` and `aci/tools` tests (20.13): 263 of 263 pass.
- The component tests of the five panels, with three probes of mine: 475 of 475 pass.
- The SSE fixture, written twice.
- 12 route probes, 3 issue-tool probes, 3 panel probes.
- Four mutants of `route.ts`, all killed:

| Mutant | Failing tests |
|---|---|
| Drop `signal.aborted` before the save | 1 |
| Drop `cancelled` before the save | 1 |
| Send approval requests at once | 5 |
| Do not cancel the run's stream | 1 |

Not run: `mise run gate`, typecheck, Biome, `next build`, a web server, E2E, a real provider, a real GitHub connection, the worker's own `_Prove:_` mutants other than those above.

## Answers to the questions

**1. Can an approval be lost, leaked or left valid?** Left valid: yes, in two cases. Leaked or lost: not found.
- **Abort or cancel at 60 different moments** (30 by signal, 30 by cancel). Before the save, the result was always no waiting run and no usable approval. After the save, the run and its approval always stayed.
- **Client disconnects just after the save**: the approval stays valid, and nothing is audited until it expires. See MEDIUM 1.
- **A save that throws**: the worker's statement is right. The ledger entry stays `issued`, a matching `consume` returns `{ok:true}`, and the audit log is empty. The approval ID is not in the stream and no run is registered, so no route can use it. See LOW 2.
- **Three concurrent runs**: separate run and approval IDs, three waiting runs. An approval used under another run's ID was refused as `unknown`.

**2. Validation, errors, fixture.** No defect in the order or in secrecy.
- With `live` and a limit of 1: 413 for an oversized body that is not JSON, 400 for an unknown field, 415 for the wrong type, then 200. Over the limit, 400 and 413 still come before 429, and the rejected requests had used no quota. An own `__proto__` key gives 400. In `mock`, three requests in a row passed with the same limit.
- A provider error and a failing `resolve`, both holding a fake key, reached neither the stream, the response, the console nor stderr.
- The stream does carry the SDK's HMAC `signature` of each request. It is not the key, and the server ignores anything a client sends back, so this is not a finding.
- The fixture is made by the shared `verifyOrWriteFixture`. I ran the command behind `mise run e2e:fixtures`, narrowed to this route, twice: same SHA-1 both times and no Git difference.

**3. `AI_RUN_MODE=mock` in the real app.** There is no scenario for the safety agent, so the route errors.
- I called the handler on a platform built from `AI_RUN_MODE=mock` with its own scenarios. Five safety prompts (reply, delete in Japanese and English, list files, create an issue) each gave 200 with `start`, `error`, `data-safety-run: finished`. Only `こんにちは` answered, through the 1-2 chat scenario.
- The gateway's list ends at `M3_6_SCENARIOS`. No task in tasks.md names a safety scenario. See LOW 3.
- **20.7** can be finished with component tests. It needs `runId` from the start metadata, the state from `data-safety-run`, and an answer to LOW 4. It must not expect `finish` or a useful message after an error.
- **20.12** needs no scenario: it uses only the generated fixtures, intercepted in `mock-api.ts`. It does need 20.4's two fixtures to carry the same run ID, approval ID and tool call ID as `safety-awaiting.sse`.

**4. Is any production caller left without a safety?** No. The issue tool's result is delimited and taints the run.
- I read all 15 production calls of `buildToolSet`. Those without a safety (`supervisor`, `analysis/agent`, `patterns/demos`, `marketing/council`, `harness/initializer`, `harness/worker`) hold only tools listed as not declaring external content. Nothing outside `buildToolSet` calls `toTool`.
- Run with a tool made by `adaptMcpTool`, whose reply held an injection and a forged closing tag, approved and resumed:
  - the model received one `<external-content kind="mcp-response" source="createGithubIssue">` block, with the forged tag escaped;
  - one warning came, with `instruction-override` and `delimiter-escape`;
  - the next `writeFile` stopped for approval with `taint: true`, and the file was not written. In a control run without the issue call, the same `writeFile` ran at once.
- When the server answered `isError`, the run was not tainted. That is correct: `adapt.ts` passes on none of an untrusted server's error text.

**5. Can a genuinely new warning stay hidden?** Within one answer, yes; across turns, only if the replay from the history is lost, and I found no way to reach that.

| Case | Warnings shown per answer |
|---|---|
| Two different bad pages from one tool in one answer | 1 |
| Turn 1: one. Turn 2: replay and two new | 1, 1 |
| Turn 2 without the replay, one new | 1, **0** |
| Turn 1: two. Turn 2 without the replay, two new | 1, **0** |
| Turn 2 with a subset of the kinds | 1, 1 |

- Rows 3 and 4 were built at the component level. By reading, `/agent` and `/mcp` take the whole history in again on each request, and a tool that is no longer registered can add no new result either. I did not run those two routes for this.
- Row 1 is reachable; see LOW 5.
- Malformed parts: missing data, wrong types and empty kinds are dropped, a bad source shows as 不明, and markup in the kind or the source stays text. Nothing crashed.
- Accessibility: each warning has `role="alert"`. In the RAG, research and help-desk panels it sits outside the busy region. In `/agent` and `/mcp` it sits inside `role="log"`, which is never marked busy. No screen reader was used.

## Critique

### [MEDIUM] 1. An approval stays valid when the client disconnects after the save but before it is delivered
**Location**: `apps/web/app/api/safety/runs/route.ts`, `cancel()` in `toResponseStream`
**Issue**: `cancel()` stops the run but does not expire a run that was already saved, so an approval the learner never saw stays usable for up to `APPROVAL_IDLE_TIMEOUT_MS` (10 minutes by default).
**Evidence**: Requirement 4.5 has the request expire when the session is cut off while waiting. plan.md line 727: 「発行の後の中断は、run を保持する側（C19）が台帳の項目を失効させる（4.5）」. The code checks `signal.aborted || cancelled` only before the save.
**Confidence**: high on the behaviour; medium on the severity. It still takes the approval ID and an explicit yes, and the idle limit ends it.
**Proof**: ran. The reader took only the `start` chunk, waited for the save and cancelled. One run was still waiting and the audit log was empty. Approving it with `resumeSafetyRun` then sent the reply. Aborting `request.signal` instead gave the same waiting run. In a third run the approval was still there at 599 s, and `expired` was written only when the registry was next used after 600 s.
**Fix**: remember that the run was saved; on a cancel or an abort before the stream has been delivered, `take` it from the registry and call `expirePendingRun(pending, "aborted")`. A cancel does not reach the source once the stream is fully read, so a normal end is not affected. Add a test for a cancel after the save.

### [LOW] 2. A failed save leaves the ledger entry issued and unrecorded
**Location**: `apps/web/app/api/safety/runs/route.ts`, the `getPendingRuns().create(...)` call
**Issue**: when the save throws, the approval is neither expired nor audited.
**Evidence**: ran, see answer 1.
**Confidence**: high on the behaviour; low on the impact. It takes a repeated UUID or a configuration that became invalid after start-up, and no route can reach the entry.
**Proof**: a registry already holding the run ID; the ledger then accepted a matching answer.
**Fix**: catch around the save, call `expirePendingRun(pending, "aborted")`, and rethrow.

### [LOW] 3. The safety API cannot be tried in `mock`, and no task covers it
**Location**: `packages/ai-core/src/models/gateway.ts` (scenario list); tasks.md 20.7 and 20.12
**Issue**: every safety prompt I tried ends in an error in `mock`, so `/safety` will show only failures there.
**Evidence**: ran, see answer 3. Task 20.3 does not ask for a scenario, so this is a gap in the plan and not a defect of the task.
**Confidence**: high
**Proof**: five prompts through the handler.
**Fix**: a decision for the user. Either add a scenario (the files `fixtures/scenarios/` and `gateway.ts` are in no open task's boundary), or state in the module document that `/safety` needs `local` or `live`. A help-desk reply suits a scenario best: file tools need an absolute path, and the issue tool needs a token.

### [LOW] 4. A failed run reaches the client as "unexpected", without its own message
**Location**: `apps/web/app/api/safety/runs/route.ts`, where `error` chunks are passed on unchanged
**Issue**: the agent's error text is plain Japanese, and the web client accepts only JSON with a known code, so the learner sees the generic sentence. The route's own save error is JSON, so one route sends two formats.
**Evidence**: `parseStreamErrorText("エージェントの実行中にエラーが発生しました。")` returned `{"code":"unexpected", …}`. `agent/tools` and `mcp/chat` map the same text to `provider-unavailable`. pdca/do.md line 76 warns of this for 20.4 and 20.7.
**Confidence**: high
**Proof**: ran both halves: the stream's error chunk and the parser.
**Fix**: map `error` chunks in `forward` with `toStreamErrorText(new PlatformError("provider-unavailable", errorText))`, as the other routes do.

### [LOW] 5. Two suspicious results of one tool in one answer show as one warning
**Location**: `apps/web/components/agent/ToolAgentPanel.tsx`, `tallyInjectionReports` and `distinctInjectionWarnings`
**Issue**: the source is the tool's name, so two different bad pages look identical and are merged, and the number is not shown.
**Evidence**: Requirement 4.10 asks for a warning on detection. The learner is warned about that tool in that answer, so the requirement is met in substance; what is lost is that there were two.
**Confidence**: high on the behaviour; medium on whether it matters
**Proof**: ran. Two tickets with different text gave two identical `data-injection-warning` parts from the safety route, and the panel's functions reduce such a pair to one. This also applies to `/rag`, where two bad documents both read `searchKnowledgeBase`.
**Fix**: show the count when it is above one (`tallyInjectionReports` already has it). Naming the page or file would need a change in `tool-set.ts`, outside this task.

### [LOW] 6. No test covers the issue tool's result from the server to the model
**Location**: `packages/ai-core/src/safety/github-issue.test.ts`, `packages/ai-core/src/safety/agent.test.ts`
**Issue**: the comment in `github-issue.ts` says the run's own safety delimits the result and marks the run, but the tests check only the outer declaration. The fake inner tool in `agent.test.ts` declares no external content.
**Evidence**: `github-issue.test.ts` line 220 is its only mention of external content besides the import. The behaviour is correct today (answer 4).
**Confidence**: high on the gap; low on the risk, since `tool-set.test.ts` covers the general rule
**Proof**: a search of both files.
**Fix**: one test like the probe in answer 4: approve an issue whose reply holds an injection, then expect the block and an approval for the next write.

## Verdict

REQUEST_CHANGES, for 20.3 only: MEDIUM 1 departs from the plan's error handling and is a small fix inside the route. LOW 2 and LOW 4 are in the same file and are best fixed with it, before 20.4 and 20.7 build on the stream. 20.13 and 20.10 can ship as they are (APPROVE_WITH_NOTES).

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1: an approval stays valid after a cut-off | fixed, `33ed13b` | Failing test first; mutants fail it. |
| LOW 2: a failed save leaves the entry issued | fixed, `33ed13b` | Failing test first. |
| LOW 4: a failed run reads as unexpected | fixed, `33ed13b` | Failing test first. |
| LOW 3: no `mock` scenario for the safety API | open; put to the user at the checkpoint | By reading: the gateway's list has none. |
| LOW 5, LOW 6 | stand; follow-up | Not reproduced again. |

Verdict after adjudication: APPROVE_WITH_NOTES.
