HEAD: 0f7939f766d1482980b7ab607510d6fde0a24f2b

codex unavailable: its provider returns an error page (exit code 1, probe on 2026-12-28). This is a same-family review (a Claude subagent).

Target: tasks 7.5 (`162456b`) and 20.12 (`cc9d760`), `git diff 26eecfc 0f7939f -- packages/ai-core/src/safety/approval-gate.ts packages/ai-core/src/safety/approval-gate.test.ts docs/modules/4-4-safety-and-observability.md apps/web/e2e`.

Risk triggers:

- Security-sensitive path (approval gate, audit log): no approval bypass found. Every new effect fails closed.
- Existing test changed: explained, the change is right (question 4).

Boundaries: both commits stay inside their declared `_Boundary:_`. No new dependency.

## What was run

All in the detached worktree `review-w22-a`, which was left clean.

- Existing tests, all passing: 6 files / 428 tests in `ai-core` (`approval-gate`, `agent`, `audit-log`, `worker`, `run-harness`, `transcript`); 2 files / 26 in `eval-suite` (regression `approval-gate`, `manifest-tasks`); 7 files / 224 in `apps/web` (`app/api/safety`, `components/safety`, `lib/server/safety`). `biome ci` on both changed source directories: clean.
- 10 mutations of `approval-gate.ts` against `approval-gate.test.ts`; all were killed:

| Mutation | Failed tests of 48 |
|---|---|
| Violation not recorded | 20 |
| Violation recorded as `auto-denied` | 16 |
| Kind chosen by `interactive` | 8 |
| Empty reason | 12 |
| Failed write throws | 7 |
| Failed write lets the call run | 4 |
| Recorded twice | 19 |
| Input replaced by `{}` | 17 |
| Failed write not remembered | 3 |
| Read-only violation not recorded | 4 |

- Probes with the real `startSafetyRun` / `resumeSafetyRun`, a mock model and an in-memory or failing log. The state after a failed write was compared between the base and HEAD versions of the gate.
- Reading only: the SDK source (`ai` 7.1.16) and all of 20.12. The E2E suite, the full gate and Stryker were not run. The four `_Prove:_` mutations of 20.12 were judged by reading.

## Answers to the questions

**1. Recorded exactly once?** Yes for the two policy denials the task covers (disallowed value, no learner), interactive or not. The SDK claim holds:

- The policy has three call sites: `generate-text.ts:1558`, `execute-tools-from-stream.ts:127`, `validate-tool-approvals.ts:188`. The first two ask once per parsed call of a step.
- The third sees only calls the learner *approved*. `collectToolApprovals` reads only the last message, and refusals go to a list that is not validated again.
- Ran: a run that stopped twice, each step holding a violating and a clean call. The log was denied, approved, denied, approved, and only the two clean replies were sent.
- A stream retry could ask again for a new attempt's calls, but only with `streamRetries`, which `createGuardedAgent` does not set.
- An input the schema refuses never reaches the gate, so it leaves no entry. That is an SDK rejection, not a policy decision.

A third denial, for a tool the gate cannot check, is still not recorded: finding 1.

**2. Did a decision change?** The decision for the violating call itself did not. The shared "audit unavailable" state now reacts to such calls, for every risk class, read-only included. Measured for the next call that needs approval:

| Situation | Base | HEAD |
|---|---|---|
| Log failed earlier, then recovers, then a violating call | denied | asks the learner |
| Violating call whose record fails | asks the learner | denied |

Row 1 is not a bypass: a write has just succeeded, which is the documented condition, and the learner is still asked. Row 2 follows the task's intent for a broken log, but also applies when only that one input cannot be recorded: finding 2.

**3. Redaction.**

- Credential shapes are redacted at any depth, as for other entries. Ran: a `ghp_` token next to a script and a labelled password both became `[REDACTED]`.
- The disallowed value itself is kept as it is. That matches 4.9 and the document. The reason text never holds it.
- Huge input: the two shipped tools with outbound fields cap their text by schema, so an oversized body never reaches the gate. A 4 MB string of labels took about 1.1 s to redact, synchronously; only an `extra` tool without a length limit could reach that.
- An input the log cannot hold: denied, no exception, no entry (finding 2).

**4. The changed test.** Right. Its name already said "as a denial but not as an automatic denial", while it expected no entry at all. Task 7.5 orders the change. It now expects exactly `["denied"]`, which is stricter, and the 12-case table checks the full entry. No regression is hidden.

**5. The document.** All changed sentences match the code except one: "承認を求める前にゲートが拒否した呼び出しも…記録します" and the closed list after it leave out the denial of finding 1. Nothing in the document or the comments still says that violating calls are not recorded. One new comment gives a wrong reason: finding 3.

**6. The E2E cases.** By reading, none of the five passes with its feature broken.

- The four `_Prove:_` mutations would each fail: no `input` leaves the `pre` without the values; a wrong path gives a 501 and no recorded answer; a missing `output-denied` label shows 状態を確認しています; a silent Escape leaves the dialog open and no request.
- Selectors are scoped to the dialog, the log region and the tool's heading row. Expected values come from the fixture the Route Handler tests generate, not from the screen.
- `eventOf` throws when an event is missing, and the argument check refuses an empty input.
- The one-request assertion is read after the run has finished, so a double send is seen. Its limits are in finding 4.
- The `DELETE` check proves the verb and the exact path, once. It does not show that the stream was cancelled; `SafetyPanel.test.tsx:1134` does.
- `mock-api.ts` weakens nothing: the new patterns only normalise the path, and an unconfigured safety path still gets 501. No other spec uses these paths.

**7. Criteria without a test.** 4.2, 4.3 and 4.4 are covered by the E2E cases together with the route, agent and regression tests. In 4.9 one part has no test: the denial of finding 1, which is also not implemented.

## Critique

### [LOW] 1. A denial for a tool the gate cannot check is not recorded, and the new document text says every gate denial is (prior: wave 14 part A, LOW)
**Location**: packages/ai-core/src/safety/approval-gate.ts:187-189; docs/modules/4-4-safety-and-observability.md:181-186
**Issue**: When `riskOf` or `inspectInput` throws, the gate denies without an entry. The behaviour is old; the document's claim of completeness is new.
**Evidence**: `} catch { return { type: "denied", reason: REASON_UNKNOWN_TOOL }; }`. The list of what is not written names only calls that needed no approval, and `approved` calls stopped by an abort or a timeout.
**Confidence**: high on the behaviour; low on the frequency. In a first pass the SDK drops unknown names itself, so the path is reached on resume, when a tool has gone.
**Proof**: ran. `createGithubIssue` was approved, and the GitHub connection was gone on resume. No issue was created, the run completed, and the log held only `createGithubIssue: approved`.
**Fix**: call `tryRecord(toolName, input, "denied", REASON_UNKNOWN_TOOL)` in that branch, with a test. Or add the case to the document's list.

### [LOW] 2. One violating call whose input cannot be recorded makes the gate deny the next approval of any run
**Location**: packages/ai-core/src/safety/approval-gate.ts:203-209, with 140-143
**Issue**: `record` treats "this input cannot be written" (nested over 100 levels, too many nodes) like "the log is broken". Violating calls now go through it, so one run's bad input denies another run's request.
**Evidence**: `catch (error) { auditFailing = true; throw error; }` does not tell the causes apart, and the gate is shared by the whole server.
**Confidence**: high on the behaviour; low on the reach. The shipped tools with outbound fields have flat, strict schemas, and the web app passes no `extra` tool. It needs an added tool with an open field.
**Proof**: ran. Run A called an extra tool with a script and a 150-level value. Run B's clean `sendHelpdeskReply` was then denied without asking; that denial was written, which clears the state. When the same call fell between B's recorded approval and its execution, the log held `approved` then `denied`, and nothing was sent. It fails closed each time.
**Fix**: when the input is refused by the serializer, record the denial with a fixed placeholder as input. That also keeps the denial in the log.

### [LOW] 3. The new comment gives a reason the code does not have
**Location**: packages/ai-core/src/safety/approval-gate.ts:205-206
**Issue**: It says `auto-denied` is kept apart "because those denials are counted on their own". Nothing counts `auto-denied` entries. The harness counts every policy denial, violations included, in its own wrapper.
**Evidence**: `if (typeof decision === "object") denied.push(toolName);` (`harness/worker.ts`). A search for `auto-denied` finds no reader outside tests.
**Confidence**: high. No wrong number today: the harness tools declare no outbound fields.
**Fix**: say what the kind means for a reader of the log: nobody was there to ask.

### [LOW] 4. The E2E specs cannot see the verb of an answer, nor a stray request to an unmocked safety path
**Location**: apps/web/e2e/safety.spec.ts:82-88; apps/web/e2e/support/mock-api.ts:393-397
**Issue**: `RecordedRequest` has no method, so an answer sent with `PUT` would pass, although the route takes `POST`. An unmocked path gets 501 but is not recorded, and the panel ignores a failed `DELETE`, so a wrong `DELETE` after a finished run would pass too.
**Evidence**: `requests.push({ path: pathname, route: key, body: jsonBody(route) })` comes after the 501 return; `releaseRun` ends in `.catch(() => undefined)`.
**Confidence**: high by reading, not run. The panel's unit tests cover both (`posts()` filters on `POST`; "leaves a finished run alone").
**Fix**: record the method in `RecordedRequest` and check it in `expectOneDecision`; this also replaces the separate `verbs` listener.

### [LOW] 5. The text of a denied call reaches the log with raw C1 and bidirectional control characters
**Location**: packages/ai-core/src/safety/audit-log.ts:189-192 (outside both boundaries, older code)
**Issue**: Only U+0085, U+2028 and U+2029 are escaped. U+009B and U+202E stay raw and can change how a line looks in a terminal. Text that no learner has seen is now written there as well.
**Evidence**: ran. A denied body with U+009B and U+202E came back from the log with both characters.
**Confidence**: high that they stay; low on the effect, which depends on the terminal.
**Fix**: a follow-up that extends the escape to U+007F-U+009F and the bidirectional controls.

### [LOW] 6. Task 20.12 asks for three engines, the project runs two
**Location**: specs/004-harness-evals-safety/tasks.md:1173
**Issue**: `_Done when:_` says "3 エンジン". Playwright runs Chromium and WebKit.
**Evidence**: `apps/web/playwright.config.ts` ("Firefox dropped"), commit `ec803f4`, and the `test:e2e` description in `mise.toml`.
**Confidence**: high. The spec text should change, not the code.
**Fix**: correct the count in the task when its record is written. `AGENTS.md` also still says 3 engines.

## Verdict
APPROVE_WITH_NOTES

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW 1: a denial for a tool the gate cannot check is not recorded | text fixed; the behavior stands as a follow-up | Confirmed at `approval-gate.ts:187-189`. The 4-4 document now lists the case among what is not written. |
| LOW 2: an input the log cannot hold makes the gate deny the next approval | stands; follow-up | Confirmed in `record`. It fails closed, and no shipped tool reaches it. |
| LOW 3: the comment gives a wrong reason | fixed | A search finds no reader of `auto-denied` entries. Comment only. |
| LOW 4: the E2E specs do not see the verb of an answer | stands; follow-up | The panel's unit tests cover it. |
| LOW 5: raw control characters in the audit log | stands; follow-up | Older code, outside both boundaries. |
| LOW 6: three engines in the task text | fixed in `tasks.md` | `AGENTS.md` also says three engines; the steering update task covers that file. |

Verdict after adjudication: APPROVE_WITH_NOTES. The two text fixes were not re-reviewed.
