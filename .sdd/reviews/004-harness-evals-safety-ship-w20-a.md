HEAD: f7067e8

codex unavailable: its provider returns HTTP 525 (as stated in the review brief; not probed again here). This is the fallback review by a Claude subagent, so it is a same-family review.

Target: tasks 20.4 (`POST /api/safety/runs/[runId]/approvals`) and 20.5 (`DELETE /api/safety/runs/[runId]`), `git diff de0ae90 f7067e8` limited to `apps/web/app/api/safety` and the two SSE fixtures.

Risk trigger (sensitive path: these routes decide whether a destructive tool runs): **explained away for execution, confirmed for the audit log**.
- Execution: no probe made a tool run twice, or run after a denial, an expiry or a deletion that came before the approvals were spent.
- Audit: when a DELETE meets an answer that is being prepared, the learner's decisions are lost or recorded wrongly (MEDIUM 1).
- Boundary: both tasks stayed inside their declared files. No dependency was added.

## What was run

All in the detached worktree at f7067e8, one Vitest process at a time. Probe files and mutants were removed; `git status` was clean afterwards.

- The unchanged tests: approvals 56 of 56, DELETE 22 of 22. This includes the comparison of both SSE fixtures with a fresh generation.
- 15 probe tests on the real start, approvals and DELETE handlers, most of them calling all three, with the real gate, ledger, registry and file tools. The model, the resolver delay, two extra tools and an in-memory audit log were stand-ins.
- 15 mutants of the approvals route and 6 of the DELETE route.
- `proxy()` with seven header combinations on a DELETE.
- `check-repo-rules.mjs`: its last five rules printed no violation (I read only the end of the output).

Not run: `mise run gate`, typecheck, Biome, E2E, `next build`, a web server, a real provider, a real GitHub connection. So how Next.js itself turns a dropped connection into `request.signal` and a stream cancel was not observed.

## Answers to the questions

**1. Can a tool run twice, or without a valid approval?** Not found.

| Probe | Result |
|---|---|
| 3 equal approvals at once, DELETE at 60 offsets | 55 times one 200 and two 410, one run, one `approved`. 5 times three 410 and no run |
| Approve A, deny B, approve B, approve A at once, DELETE at 60 offsets | B was never deleted. A was deleted only when the sequence resumed (54), never otherwise (6) |
| Request aborted at 80 offsets, then the same answer again | The replay was always 410 and never ran the tool. No run was left waiting |
| Unknown or already decided ID, spent ID, idle expiry, restart | Covered by the authors' tests, which passed |

- The reason it holds: `take` is one synchronous step, and `consumeAll` in the ledger refuses a second use even if `take` failed.
- In 17 of the 80 disconnects the log says `approved` and nothing ran. plan.md line 240 allows this: 「`approved` は判断の記録で、実行の記録ではない」.
- The offsets are microtasks and `setImmediate` turns, so this is a wide sample, not every interleaving.

**2. The two routes together.**

| DELETE arrives | POST | Tool | Registry | Audit |
|---|---|---|---|---|
| While resolving, which then succeeds | 410 | not run | empty | the summary entry, then one `expired` for the first request only |
| While resolving, which then fails | **503** | not run | **run is back** | the summary entry only |
| While resolving, and the sender leaves | 410 | not run | empty | the summary entry only |
| After a partial decision (202) | – | not run | empty | `denied` for A, `expired` for B: correct |
| After the resume started | 200 | **runs** | empty | `approved` only |

- A DELETE cannot fall inside a partial decision: nothing is awaited between `take` and `putBack`.
- The authors' statement is right: after the resume, DELETE answers 204 and the approved call still runs, even when the tool had not started yet or was in the middle of its work.
- Neither the spec nor the plan forbids it. Requirement 4.5 covers a break "承認待ちの間", and plan.md line 454 promises only that waiting requests expire. See LOW 3.
- A later request of that run is refused by the ledger, so it cannot stop for approval again.

**3. DELETE without `guardRequest`.** Enough, and justified. The plan contradicts itself.
- `proxy()` on a DELETE: 403 for `cross-site`, for `same-site` from another port, for a foreign `Origin` and for `Origin: null`; 421 for a foreign `Host`. The app's own origin, and a request with no browser headers, pass. `proxy.test.ts` pins the matcher to `/api/:path*`.
- `guardRequest` refuses any request without a JSON content type (415), and plan.md line 454 gives DELETE no body. The rate limit it adds is for routes that call a model.
- `DELETE /api/analysis/sessions/[id]` is built the same way. What is missing is only the plan's wording; see LOW 6.

**4. The summary entry with an empty `approvalId` and `toolName`.** The schema allows it, because `text()` checks only that the value is a string, and the gate already writes empty approval IDs. Requirement 4.9 does not accept it as the only record when the learner had already decided; see MEDIUM 1.

**5. Caller-controlled text and growth.**
- Error messages: none; every message is fixed text.
- Stream: none from the request. A script tag and a `javascript:` link from the model were removed.
- Audit log: the `approvalId` of a refused answer, up to 200 characters. The run ID is written only when it has the server's form. Line breaks and quotes are escaped and a credential shape was replaced by `[REDACTED]`, but see LOW 5.
- The expired set grows without bound: one million DELETEs with new UUIDs added about 102 MB. See LOW 4.

**6. Are the tests non-vacuous?** Yes, with one gap (LOW 2). The author's claim is right.
- `await` before `take`, both with a microtask and with `setImmediate`: 56 of 56 still pass. `take` removes and returns in one step, so whoever comes second still finds nothing. The mutation listed in the task breaks no behaviour.
- `get`, `await`, `take`: "resumes once when the last decision is sent twice at the same time" fails. This is the right substitute.

| Mutant | Failing tests |
|---|---|
| Approvals: no abort check before the resume | 2 |
| No `putBack` after a failed resolve / after a rejection | 3 / 2 |
| Deadline moved on `restore` | 4 |
| Failed `putBack` not expired | 2 |
| Already decided request accepted | 1 |
| No 410 record / raw run ID logged | 7 / 2 |
| `discard` without the identity check / no abort listener | 1 / 1 |
| Approval requests sent before the run is kept | 2 |
| **Resumed run not given `request.signal`** | **0** |
| DELETE: `dispose` instead of `take` | 1 |
| `get` instead of `take` / held run not expired | 10 / 3 |
| Run in use ignored / no ID check / always record | 6 / 7 / 5 |

## Critique

### [MEDIUM] 1. A DELETE while an answer is being prepared loses the learner's decisions from the audit log
**Location**: `apps/web/app/api/safety/runs/[runId]/route.ts:20-34` (`expireUnheldRun`), together with `approvals/route.ts`, from `prepareResume` to `if (result.status === "expired") return gone()`
**Issue**: the DELETE cannot reach the taken run, so it writes one entry without tool or arguments, and the approvals route does not add the missing ones; a denial is then recorded as `expired`, or decisions are not recorded at all.
**Evidence**: Requirement 4.9: 「承認・拒否の判断を、日時、ツール名、引数、判断結果とともに監査ログとして記録する」. plan.md (C19) on `expirePendingRun`: 「すでに拒否した要求は `denied`、それ以外は `expired` で監査に記録する。承認済みで実行しなかった要求は理由で区別し」.
**Confidence**: high
**Proof**: ran, with a step that asks to delete A and B; A was denied (202), B was approved, and DELETE arrived while the model was being resolved.
- Resolving succeeds: the summary entry, then A as `expired`. A's denial is mislabelled and B does not appear.
- Resolving fails, or the sender leaves: the summary entry only. Neither decision appears.
- Control, DELETE before B was answered: `denied` for A and `expired` for B, as the plan says.
- The window covers the model, the database and the GitHub connection (`getSafetyToolDeps`), so on a slow start it can last long enough for a learner to approve and then give up.
- Nothing runs in any of these cases; only the record is wrong.
**Fix**: let DELETE find the run that an answer holds. For example, `lib/server/safety.ts` keeps the answered `PendingRun` under its run ID while the approvals route prepares; DELETE takes it from there and calls `expirePendingRun(answered, "aborted")`; the approvals route sees that it is gone and answers 410 without writing again. That file is outside both boundaries, so the boundary needs an approval. The summary entry then remains only for a run whose requests were issued but not kept yet. The test "records that the requests of a taken run expired" fixes today's summary entry and has to change with it. Add tests that call both routes.

### [LOW] 1. A deleted run comes back when the model cannot be resolved
**Location**: `approvals/route.ts`, `if ("error" in prepared) { putBack(); throw prepared.error; }`
**Issue**: `putBack` does not know about the DELETE, so the run is stored again and the learner gets a 503 that invites a retry which can never work.
**Evidence**: plan.md line 738: 「`DELETE`・プロセスの再起動 → run と台帳の項目が消え、以後の応答は 410 `approval-expired`」. The 20.5 done-when also asks for the run to leave the registry.
**Confidence**: high
**Proof**: ran. DELETE 204, POST 503, one run in the registry. After that a forged ID got 409, the right ID got 503 while resolving failed again, and then 410. No tool ran, and the entry goes away after the idle limit.
**Fix**: the change for MEDIUM 1 covers it: when the run was deleted meanwhile, do not put it back and answer 410.

### [LOW] 2. No test notices when the resumed run is not given the request's signal
**Location**: `approvals/route.test.ts`; the code is `signal: request.signal` in the `resumeSafetyRun` call
**Issue**: the code is right, but replacing the signal with a fresh one leaves all 56 tests green.
**Evidence**: the mutant table above. The tests cover an abort before the resume, an abort at or after a new approval, and a cancel of the stream, but not an abort of the request between the resume and the tool.
**Confidence**: high
**Proof**: ran. On the unchanged code, 17 of 80 aborts fell in that window and the approved deletion did not happen; that is the behaviour left unprotected.
**Fix**: one test that aborts the request right after the response is returned and expects the file to be there still, or that checks the signal handed to `resumeSafetyRun`.

### [LOW] 3. DELETE answers 204 while an already resumed run keeps working
**Location**: `apps/web/app/api/safety/runs/[runId]/route.ts:36-52`
**Issue**: the 204 looks the same whether the run was ended or goes on. The approved call runs, and so do later writes that need no approval.
**Evidence**: ran. With DELETE sent before the tool had started, the file was deleted afterwards. With a tool in the middle of its work, it completed. In a third run a `writeFile` that needs no approval created a file after the 204. The audit log held only `approved`, and nothing about the DELETE.
**Confidence**: high on the behaviour; low that it is a defect, since no requirement asks DELETE to stop a running run
**Proof**: three probes, see answer 2.
**Fix**: who must change is undecided. At the least, 20.7 must cancel the open response when the learner gives up, because that is what aborts a resumed run, and the route's comment and the plan should say that DELETE does not stop one. Aborting the run from DELETE would be a new behaviour and a decision for the user.

### [LOW] 4. The ledger's set of expired runs grows with every DELETE
**Location**: `packages/ai-core/src/safety/approval-ledger.ts`, `expiredRuns.add(runId)`, reached from `expireUnheldRun`
**Issue**: DELETE passes any well-formed UUID on, known or not, and the set is never trimmed or limited.
**Evidence**: ran. One million new UUIDs added about 102 MB of heap. DELETE has no rate limit in any mode.
**Confidence**: high on the growth; low on the impact, since only a local process can send these requests
**Proof**: see answer 5. Entries of the ledger also stay for good, by its own comment, but each of those costs a model call.
**Fix**: remember only IDs that belong to a run which is streaming or being resumed, or cap the set and drop the oldest. Registering a run at its start would also serve MEDIUM 1. A plain removal would break "refuses approval requests the run makes afterwards".

### [LOW] 5. A refused answer writes free text of the caller into the audit log
**Location**: `approvals/route.ts`, `recordRefusedAnswer(issuable, approvalId, …)` and the 409 branch; escaping in `packages/ai-core/src/safety/audit-log.ts`, `serialize`
**Issue**: the approval ID is any text of up to 200 characters. C1 control characters and bidirectional overrides reach the file unescaped, where they can change how a terminal or an editor shows the line. Each refused POST also adds a line, without a limit outside `live`.
**Evidence**: ran. An ID with U+009B, U+202E, a line break and a forged JSON fragment was stored as one valid line; the line break and quotes were escaped, U+009B and U+202E were not. 1,001 refused answers gave 1,001 entries. `serialize` escapes only U+0085, U+2028 and U+2029.
**Confidence**: high on the behaviour; low on the impact, since Requirement 4.12 asks for the record and a web page of another site cannot send the request
**Proof**: see answer 5.
**Fix**: at the route, write the ID only when it has the form of an issued one (letters, digits, `-`, `_`), as the route already does for the run ID; or escape all control and bidirectional characters in `serialize`.

### [LOW] 6. The plan says every route goes through `guardRequest`, and DELETE does not
**Location**: `specs/004-harness-evals-safety/plan.md:448` against line 454
**Issue**: the two lines cannot both hold for DELETE. The code follows line 454.
**Evidence**: line 448: 「すべて `guardRequest` を通す」; line 454 gives the body as 「なし」. `guardRequest` answers 415 without a JSON content type.
**Confidence**: high
**Proof**: read, and the `proxy()` run in answer 3.
**Fix**: change the plan, not the code: DELETE has no body and calls no model, so `proxy.ts` and the ID check guard it. The `_Prove:_` line of 20.4 should likewise name `get`, `await`, `take`, since the listed mutation breaks nothing.

## Verdict

REQUEST_CHANGES, for MEDIUM 1 only. It departs from Requirement 4.9 and from the plan's own rule for `denied`, and it appears only when the two routes meet, which neither author tested. LOW 1 disappears with the same fix. LOW 2 to 6 can follow later; 20.7 needs to know about LOW 3 before it is built.

## Hallucination Signal

forced: false

## Round two

Reviewed: `w20-fix.patch` (6 files, 213 insertions, 12 deletions) applied to f7067e8 in the detached worktree. Only this diff was reviewed, by the same Claude reviewer as round one. The worktree is back at a clean f7067e8.

Run: the three web test files on the patch (102 of 102 pass), my round-one probes again, 13 mutants, and the timing test with coverage off and on, on the clock and on processor time, and under 12 busy processes. Not run: the full gate, typecheck, Biome, E2E, a web server.

### State of the earlier findings

| Finding | State | Evidence |
|---|---|---|
| MEDIUM 1, decisions lost | **closed** | See the table below |
| LOW 1, a deleted run comes back | **closed** | Resolving fails after a DELETE: 410, registry empty. A forged ID and two repeats then got 410 as well (before: 409, 503, 410) |
| LOW 2, signal not covered | **closed** | A fresh signal now fails "hands the request's own signal to the resumed run" |
| LOW 3 | open. The route's comment now says it; the behaviour is unchanged | Approved call and a later `writeFile` still ran after the 204 |
| LOW 4, 5, 6 | open, outside this diff | Not repeated |

| DELETE while the model is resolved (A denied, B approved) | POST | Audit before the fix | Audit now |
|---|---|---|---|
| Resolving succeeds | 410 | summary, A `expired` | A `denied`, B `expired` ("approved this action, but the run ended first") |
| Resolving fails | 410 (was 503) | summary only | the same two entries |
| The sender leaves too (one request) | 410 | summary only | one `expired` with the same reason |

### Answers

**2. The map.**
- *Kept for ever:* no. `release()` is the first statement after the only `await`, and `prepareResume` turns every failure into a value, so each exit goes through it: ended, sender gone, resolve failed, resumed, rejected, expired. An entry stays only while the preparation itself hangs, and then the request hangs with it; a DELETE still removes it. The Ollama check and the MCP connection have time limits (read, not run).
- *Wrong holder:* no. The ID is a server UUID, and a run can be held only after `take` removed it from the registry, so two answers for one run cannot both hold it. If two runs ever had one ID, the second would replace the first, and the first holder would get 410 with nothing recorded. I found no way to reach that.
- *Use after DELETE:* no. DELETE expires the ledger entries in the same step that empties the map, and nothing is awaited between `release()` and `consumeAll`. The two DELETE storms from round one (60 offsets each) again showed one run at most, and none after an earlier DELETE.

**3. Twice or not at all?** Neither. Each request got exactly one decision entry in every probe. Later POSTs still add their own `not-waiting` entries, as the plan asks.

**4. The summary entry.** Yes: it now needs a request that was issued but not kept, and no holder. That gap closes within one task (round one: the run was kept by the next task), so an HTTP request can hardly meet it. A DELETE while the model is still answering writes no summary, because nothing is issued yet.

**5. The timing check.** Valid here.
- The tests run in a forked process of their own (`isMainThread` true, `process.send` present), so `process.cpuUsage()` counts no other test file. In a `threads` pool with several workers it would count them; this configuration does not use one.
- Linear work gave 1.3 to 4.3 times. With 12 busy processes the highest was 6.9 on processor time and 14.1 on the clock.
- A quadratic scan of the text per delta still fails: 261 ms, then 3,898 ms, 15 times. This agrees with your figure.
- Cheap quadratic work passes; see LOW 8. That was so before the change.

**6. Can each new test fail?** Yes. Every new test failed under at least one mutant, except "leaves the other held runs alone", for which I ran none.

| Mutant | Failing tests |
|---|---|
| Baseline | 0 |
| Route does not hold the run / holds it without the last decision | 3 / 3 |
| Result of `release()` ignored | 2 |
| `release()` skipped after a failure or an abort | 1 |
| DELETE does not look at held runs | 3 |
| `endAnsweredRun` keeps the entry / does not expire | 4 / 4 |
| Map local to the module | 1 |
| `release` keeps the entry | 1 |
| Fresh signal for the resumed run | 1 |
| Summary written even when nothing was issued | 1 |
| `release` without the identity check | 0: no reachable difference, see answer 2 |
| **`endAnsweredRun` records `idle` instead of `aborted`** | **0** |

### New findings

### [LOW] 7. No test fixes the reason a held run is ended with
**Location**: `apps/web/lib/server/safety.test.ts` and `approvals/route.test.ts`, the new tests; the code is `expirePendingRun(answered, "aborted")` in `endAnsweredRun`
**Issue**: with `"idle"` the log would say that nobody answered in time, and all 102 tests stay green.
**Evidence**: the tests match only `stringContaining("approved this action")`; the reason is in the part they leave out, `(aborted)`.
**Confidence**: high
**Fix**: match `"the run ended first (aborted)"` in one of them.

### [LOW] 8. The timing check does not see cheap quadratic work
**Location**: `packages/ai-core/src/safety/sanitize.test.ts`, `Math.max(smallTime * 9, 600)`
**Issue**: the floor of 600 ms is far above the real times (12 to 48 ms for the large text, 41 to 130 ms with coverage), so a quadratic cost below it passes. The floor is older than this diff.
**Evidence**: ran. Measuring the whole text once per delta gave up to 12.2 times and passed, because the large text took at most 180 ms (273 ms with coverage).
**Confidence**: high on the behaviour; low on the impact, since work that cheap at 60,000 characters does no harm
**Fix**: none needed for this fix. Processor time would allow a lower floor, if a stricter check is wanted.

### [LOW] 9. Tests of the DELETE route still describe the old hand-over
**Location**: `apps/web/app/api/safety/runs/[runId]/route.test.ts`, "stops a run that an answer has taken from being resumed", "records that the requests of a taken run expired", "leaves nothing usable in a run that an answer puts back afterwards"
**Issue**: they take the run out without holding it, which the approvals route no longer does, and their comment says "An answer takes the run out while it prepares to resume it". The second one presents the summary entry as the normal record of that case.
**Evidence**: the patch does not touch this file; the tests pass because they reach `expireUnheldRun` directly.
**Confidence**: high; no behaviour is wrong
**Fix**: reword them as "a run nobody holds", or hold the run and expect the individual entries.

### Verdict

APPROVE_WITH_NOTES. MEDIUM 1, LOW 1 and LOW 2 are closed. The three new findings are test and wording gaps and can follow later.

### Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1: a DELETE loses the learner's decisions | fixed, `10b4bcd` | The user widened the boundary. 7 tests failed first; 9 mutations are detected; closed in round two. |
| LOW 1, 2 | fixed, `10b4bcd` | Closed in round two. |
| LOW 6: the plan and `guardRequest` | fixed in `plan.md` | The plan now names the exception. |
| LOW 7, 9 | fixed, `10b4bcd` | Fixed after round two, before the commit; not reviewed again. |
| LOW 3, 4, 5, 8 | stand; follow-up | LOW 3 is handed to the task that builds the page: it must cancel the response stream. |

Verdict after adjudication: APPROVE_WITH_NOTES.
