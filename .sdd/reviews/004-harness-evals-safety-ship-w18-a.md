HEAD: cbe693001f01066e4f547e6de89ce6b4b69513f1 (reviewed code). The branch moved to 6c89ab9 (task 21.2) during the review; the four files of this task are unchanged from 05785d4 in both.

codex unavailable: provider error page (probe on 2026-12-26, as stated in the review brief). This is the fallback review by a Claude subagent, so it is a same-family review.

Target: task 20.2, `git diff 6d13d45..05785d4`. `apps/web/lib/server/safety.ts` and `safety.test.ts` (new), `platform.ts` and `platform.test.ts` (extended).

Risk trigger (existing test file extended; holder of the approval state and signing key): **explained away**.
- `platform.test.ts` only gains imports and two `describe` blocks at the end. No existing test was changed, removed or skipped.
- All four files are inside the boundary. No dependency was added.
- The key is random per gate, stays in one process, and no non-test code installs another gate (answer 2).

## What was run

Probes and mutants ran in a detached worktree at cbe6930, since removed.

- `safety.test.ts` and `platform.test.ts`: 110 of 110 pass.
- `tsc --noEmit` for `apps/web`: exit 0. `biome ci` on the four files: clean.
- Seven probes against the real exports: partial decision then expiry, restore after the deadline, unwritable log with three runs, no further request, failing GitHub connection with a token, start / park / mismatch / restore / resume with a real file deletion, and cancel.
- A mock approvals route, typechecked against the exports.
- 21 mutants, including every one the task's `_Prove:_` line names. 18 fail tests, 3 survive (table below).
- Not run: `mise run gate`, `next build`, E2E, a real GitHub connection, a real Ollama summary.

| Mutant | Failing tests |
|---|---|
| No `onDispose` / no audit on expiry / no ledger expiry / no sweep | 3 / 5 / 5 / 2 |
| New gate per call / gate in a module variable / fixed key / test gate ignored | 8 / 10 / 1 / 2 |
| Default idle timeout / reason always `idle` / audit path from the working directory | 3 / 1 / 1 |
| Dial without a token / configure in `mock` | 2 / 1 |
| Write registry on the read key / with the read configuration / rejected creation kept | 1 / 2 / 1 |
| Mailbox without the clock / summarizer on the `chat` purpose | 1 / 1 |
| Read registry also gets the write configuration | **0** (LOW 6) |
| Ticket store without the clock | **0** (equivalent here: the agent only gets `get`) |
| `connectRegistry` catches the error under a name | **0** (invalid mutant: it did not attach the cause, so nothing changed) |

## Answers

1. **Expiry.**
   - An approval cannot be used after the idle deadline through the registry: `take` and `get` check the deadline themselves.
   - A run is not expired while its last decision is processed. `take` removes it, and a sweep during that time found nothing and wrote nothing. `restore` keeps the original deadline.
   - With no further call, the safety half of 4.5 holds, because the tool cannot run. The record half does not: a day later the audit log was empty and the ledger entry was still `issued` (LOW 4).
2. **One gate, one key.**
   - Yes. Creation is synchronous and the gate is kept under `Symbol.for` on `globalThis`. A module reload returns the same gate. Separate Next.js bundles share `globalThis` in one process; that part is by reading, as no `next build` was run.
   - No key is passed, so each gate uses its own 32 random bytes. `setApprovalGateForTesting` is exported from a production module, as the task requires and like the other seams. No non-test file calls it, and no rule forbids it.
3. **Failed audit write.**
   - The ledger is expired first and all three runs were swept. Nothing was thrown.
   - It is hardly visible: no console output and no return value. The gate then denies new approvals until one write succeeds. The lost `expired` entries are never written (LOW 3).
4. **GitHub token.**
   - With a transport that failed with the token in its message, the token was not in the status, the tool's message, the console, `JSON.stringify` or a deep `inspect` of the registry. The preparation error has a fixed text and no cause. The registry does hold the token in a private field, which it needs for the connection.
   - Without a token, or in `mock`, no server is configured, so nothing is dialled. The hermetic test with the real connector confirms it.
   - The write registry is separate: its own key and its own configuration. The three `/api/mcp/*` routes use only `getMcpRegistry`, whose configuration allows five read-only tools and sends `X-MCP-Readonly`. `toolsFor` also returns only `read-only` tools by default.
5. **Claimed deviations.** None contradicts spec.md.
   - Audit path from the repository root: consistent with the plan ("gitignore 済みの場所"), since `.gitignore` has `var/` at the root.
   - `structured` model for the summarizer: the plan does not name a model, and `context:compact` uses the same purpose.
   - Failed connection kept until restart: the plan covers only the missing token (LOW 5).
   - No telemetry: the plan's file table still lists trace settings for `platform.ts` (LOW 7).
6. **Later routes.**
   - Partial decisions work with a synchronous `take`, `recordDecision` and `restore`, and the deadline stays. Restore after a mismatch works, and so does cancel with `take` and `expirePendingRun(…, "aborted")`. `dispose` would record a cancel as `idle`, so 20.5 should not use it.
   - Two things do not work yet: the approvals route cannot tell which model the run uses (MEDIUM 2), and a decision given before an expiry is lost (MEDIUM 1).

## Critique

### [MEDIUM] 1. A decision the learner already gave is lost when the run expires
**Location**: apps/web/lib/server/safety.ts:53-64
**Issue**: `expirePendingRun` ignores `PendingApproval.decision`, so a denial or approval recorded while another request of the step was open is logged only as `expired`.
**Evidence**: 4.9: "承認・拒否の判断を、日時、ツール名、引数、判断結果とともに監査ログとして記録する". The code destructures only `{ approvalId, toolName, input }` and always writes `decision: "expired"`. `endWithoutRunning` in `safety/agent.ts` handles the same situation by keeping `denied` and explaining an approved call that did not run. The approvals route is not to write decisions itself, because `resumeSafetyRun` records them.
**Confidence**: high on the behavior; it becomes reachable with task 20.4
**Proof**: Two requests parked, the first denied through `take` / `recordDecision` / `restore`, then 5,001 ms with a 5,000 ms timeout. The log holds two `expired` / `idle` entries and no denial.
**Fix**: Code. Record a decided denial as `denied`, and a decided approval as `expired` with a reason that says it was approved but not run. No later task has `safety.ts` in its boundary, so do it before 20.4.

### [MEDIUM] 2. The kept run does not say which model it uses, so the approvals route cannot resume it on the same one
**Location**: apps/web/lib/server/safety.ts:72 (`SessionRegistry<PendingRun>`); packages/ai-core/src/safety/pending-run.ts:22
**Issue**: `resumeSafetyRun` needs `model` and `entry`, but neither `PendingRun` nor the registry holds the model ID, and the approval request must refuse one.
**Evidence**: Start body: `{ prompt, modelId, readOnly }`. Approval body: `modelId` is an unknown field, 400 (4.13). `PendingRun` has ten fields, none of them the model. `tasks.md` and `do.md` do not mention the gap. The code follows the plan's signature, so this is a gap in the plan, not a deviation by the worker.
**Confidence**: high
**Proof**: The mock approvals route fails to typecheck: `TS2339: Property 'modelId' does not exist on type 'PendingRun'`. In the probe the kept run's JSON does not contain the model ID. Resuming on the default model would silently change the learner's choice. Storing `{ ...pending, modelId }` does compile, but reading it back needs a cast.
**Fix**: Who changes is undecided; it needs a plan decision before 20.3. Either the registry value becomes `{ pending, modelId }` in `safety.ts`, or `PendingRun` gains `modelId`.

### [LOW] 3. A failed audit write during expiry is reported nowhere, and the entry is lost
**Location**: apps/web/lib/server/safety.ts:58-62
**Issue**: The `catch` is empty, and the comment "the gate remembers that its log is failing" holds only until the next successful write.
**Evidence**: `record` in `approval-gate.ts` sets `auditFailing = false` on any success.
**Confidence**: high
**Proof**: Audit directory at mode 0500, three runs expired: 0 console calls, all three ledger entries `expired`. After the mode was restored, the first new request was denied, the second was offered for approval, and the log held only that denial. The three `expired` entries never appeared.
**Fix**: Write one fixed `console.error` line without the tool name, input or path, and correct the comment. Retrying is not needed.

### [LOW] 4. An abandoned run is neither recorded nor released until someone calls `getPendingRuns()` again
**Location**: apps/web/lib/server/safety.ts:66-81
**Issue**: Without a timer, the `expired` entry is missing for as long as no safety request arrives, and for good if the process ends first. When it is written, `at` is the time of the sweep, not of the expiry.
**Evidence**: Done-when: "アイドル失効で…監査に `expired` が残り". The function's comment states the lazy sweep openly.
**Confidence**: high on the behavior, medium that it matters: nothing can be approved, and the app has one local learner
**Proof**: 24 hours on the clock without a call: the audit log is empty, and a direct `ledger.consume` still returns `ok: true`. Routes go through the registry, which refuses.
**Fix**: Accept it and state the limit in the module 4-4 document, or add one unref'd timer per parked run.

### [LOW] 5. One failed GitHub connection disables the issue tool until the server restarts
**Location**: apps/web/lib/server/platform.ts:709-721
**Issue**: `connectMcpServers` resolves with an `unavailable` status instead of rejecting, so the retry in `getGithubWriteRegistry` never applies to a timeout, a refused token or a later disconnect.
**Evidence**: Only `created.catch` clears the holder. The learner reads "接続の状態を確認してください", which does not mention a restart. The read-only registry behaves the same way.
**Confidence**: high
**Proof**: Two calls with a failing transport: one dial, the same registry, `server-unavailable` both times.
**Fix**: Drop the cached registry when its GitHub server is `unavailable`, or say in the message or the docs that a restart is needed.

### [LOW] 6. No test fails when the write configuration is added to the read-only registry
**Location**: apps/web/lib/server/platform.test.ts, "GitHub write connection"
**Issue**: The separation is tested from the write side only.
**Evidence**: The mutant that passes `[...mcpServerConfigs(platform), ...githubWriteMcpConfigs(platform)]` in `createMcpRegistry` leaves all 110 tests green. By reading, the real connector would refuse it for the duplicate server ID, and `toolsFor` would still hand out read-only tools, so this is a test gap and not a hole.
**Confidence**: high
**Fix**: With a token set, assert that `createMcpRegistry` connects with exactly `mcpServerConfigs(platform)`.

### [LOW] 7. `expirePendingRun` writes duplicates when the documented hand-over is followed, and two plan lines are out of date
**Location**: apps/web/lib/server/safety.ts:53; specs/004-harness-evals-safety/plan.md:335, 672; pdca/do.md:740
**Issue**: `do.md` tells 20.4 to expire the run when `restore` returns `false`, but for a run past its deadline `restore` has already done that, so each request is logged twice.
**Evidence**: `expireRun` returns the number of entries it expired, and the function ignores it. Separately, plan line 335 shows an `onDispose` without the audit, and line 672 lists trace settings in `platform.ts`, which no task's Done-when asks for.
**Confidence**: high
**Proof**: `restore` after the deadline returned `false`; the documented call then left two `expired` entries for one approval, one `idle` and one `aborted`.
**Fix**: Skip the audit when `expireRun` returns 0, or correct the hand-over note. Update the two plan lines with the records.

## Verdict
APPROVE_WITH_NOTES

No requirement is violated in a path that exists today. MEDIUM 1 and MEDIUM 2 should be settled before tasks 20.3 and 20.4 start, because `safety.ts` is outside their boundaries.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1: a given decision is lost at expiry | fixed, `93b28cb` | Failing test first; two mutants fail it. |
| MEDIUM 2: the waiting run does not know its model | fixed, `93b28cb` | By reading: `PendingRun` has no model. The user chose the registry value `{ pending, modelId }`. |
| LOW 7: duplicate entries, stale plan lines | fixed, `93b28cb` and the plan | Failing test first. |
| LOW 3 to 6 | stand; follow-up | Not reproduced again. The comment of LOW 3 was corrected. |

Verdict after adjudication: APPROVE_WITH_NOTES.
