HEAD: e1c691d (working-tree diff)

codex unavailable: its provider returns an error page, exit 1 (as reported by the coordinating session). This is the fallback review by a Claude subagent, so it is a same-family review.

Target: `git diff HEAD`, task 15.4 (`packages/ai-core/src/safety/agent.ts`, `agent.test.ts`, `approval-ledger.ts`, `approval-ledger.test.ts`) and its tracking files. All four code files are inside the task's `_Boundary:_`. No dependency was added.

## What was run

All in a scratch copy, `/private/tmp/claude-501/s/169241488085/scratchpad/review-15.4/c1`. The repository was only read, apart from this report.

- `agent.test.ts` and `approval-ledger.test.ts`: 128 of 128 pass. `tsc --noEmit` for `ai-core` prints no errors, and `biome ci` for the four files is clean.
- The new tests on the `HEAD` sources: 38 fail, as `pdca/do.md` says.
- 20 mutants (`mutate.py`, `mutate2.py`): 18 fail tests, 2 survive (LOW 5).
- 40 probe tests (`probe.test.ts.txt`; output in `probe.log`, `probe2.log`).
- Read: the gate, ledger, pending run, audit log and guarded agent, and the approval and signature code of `ai` 7.1.16.
- Not run: `mise run gate` (running elsewhere at the time), a real provider, a real GitHub connection.

## Risk trigger, answered: existing tests modified

Explained, no hidden defect found. Compared with `git show HEAD:`:

- The three "undecided" cases moved to their own table. They still expect the throw, and still check that nothing ran and the right answers resume. They now also check that the audit log is empty.
- The other refusal cases changed from a thrown `details.reason` to a returned result, which is the decided contract. The checks that nothing ran and that the right answers resume are kept. The exact audit entry and an unchanged `pending` are new checks.
- The remaining edits only take the run out of the result through `accepted()`; their expectations are the same.

## Answers

**1. Can a mismatched, expired, repeated or forged answer run a tool, spend an approval, or change `pending`?** No case found. Forged IDs, another run's live approval ID, `__proto__`, `toString` and an empty ID were all rejected as `unknown`, with nothing run; the other run's approval could still be used afterwards. The repeated, expired, consumed and changed-input cases are covered by the tests, whose mutants fail.

**2. Is every such answer audited once, with correct fields and nothing leaked?** Yes for answers the ledger or `pending` refuses. Each gave one entry, with an empty tool name and `null` input for an unknown ID. A token-shaped forged ID was stored as `[REDACTED]`. If the log write fails, the answer is still refused and the entry is lost, by design.

**3. Damaged kept messages?** Partly.

| Damage | Both approved | Damaged call denied, sibling approved |
|---|---|---|
| Signature wrong but decodable, or missing | `error`, nothing runs, `rejected` once | run goes on, sibling runs, no `rejected` (LOW 1) |
| Signature not decodable | `error`, nothing runs, **no `rejected`** (MEDIUM) | not run |
| Input changed | `error`, nothing runs, `rejected` once | run goes on, sibling runs, no `rejected` (LOW 1) |
| Request or call missing | `error`, nothing runs, `rejected` once | the same |
| `inputSchemaInput` changed | `error`, **sibling runs**, no `rejected` (LOW 2) | run goes on, sibling runs |

When the reader cancels or the caller aborts before the SDK has finished checking, nothing runs, the run is `aborted`, and `rejected` is usually missing (LOW 3).

**4. Can `onFault` misfire or change other errors?** No misfire found. It acts only on three SDK errors found by their markers, `recordRefusedAnswer` cannot throw, and `guarded.onError` still gets the same error. A provider error on resume gave `error`, no `rejected` entry and no leaked message. No test pins this (LOW 5).

**5. Are the tests non-vacuous and the PROVE claims true?** They are, except for the gap in LOW 5. Of the 13 claims, 11 were reproduced with the same failure count. One-by-one `consume` was caught too, with 4 failures against the claimed 1, because this mutant sits in the ledger. "Continue a signature failure as a denial" was not reproduced.

## Critique

### [MEDIUM] A signature that cannot be decoded ends the run without a `rejected` entry
**Location**: packages/ai-core/src/safety/agent.ts:480 (`approvalFaultOf`)
**Issue**: For a malformed signature the SDK throws a decoding error, not `InvalidToolApprovalSignatureError`, so `approvalFaultOf` does not recognise it and the audit log keeps only `approved`.
**Evidence**: `verifyToolApprovalSignature` calls `fromBase64url(signature)` before it compares, with no catch. 15.4 asks: 「SDK の署名検証の失敗（保持したメッセージの署名を壊したテスト）は、ツールを実行せず run を停止理由 `error` で終え、監査に `rejected` を記録する」. Requirement 4.12 asks for the same audit entry.
**Confidence**: high on the behaviour; low on the frequency, since only a server fault can damage the kept messages.
**Proof**: ran, with both calls approved. No `rejected` entry when the signature was cut by two characters, lengthened by two, given an illegal first character, set to `x`, or set to a number. Entry present for `broken` (the value the test uses), an empty string, and a cut of one character. Nothing ran in any of these cases.
**Fix**: make the SDK raise its own error. Before the segment starts, replace a request signature that is not well-formed base64url with an empty string (shown above to give `signature-mismatch`), or check the shape directly and record the fault. Add a truncated signature to the damage table.

### [LOW] 1. Damage to a denied call is not noticed, and the approved sibling runs
**Location**: packages/ai-core/src/safety/agent.ts:529
**Issue**: The SDK verifies signatures only for approved calls, so a broken signature or changed input on a denied call lets the run continue.
**Evidence**: `validateApprovedToolApprovals` is given only `approvedToolApprovals`. The spec's Q/A on 4.12 says a signature mismatch shows that the kept state cannot be trusted, and ends the run as `error`.
**Confidence**: high on the behaviour; medium that it should change.
**Proof**: ran. Reply approved, issue denied, issue's signature broken: stop reason `completed`, one reply sent, no `rejected`. The same with the issue's input changed. The reply that ran had a valid signature and its own approval.
**Fix**: undecided. Either state in the comment that only approved calls are verified, or verify the denied requests as well before resuming.

### [LOW] 2. A damaged `inputSchemaInput` lets the sibling run, against the function's own comment
**Location**: packages/ai-core/src/safety/agent.ts:530
**Issue**: The signature does not cover this field of the kept request. When it is wrong, the SDK reports that one call as invalid and still runs the others.
**Evidence**: the comment says "the resumed run then ends as an error without running any call, and the audit log says so".
**Confidence**: high on the behaviour; low on the impact. The SDK writes the field only when validation changed the input.
**Proof**: ran, both approved. The damaged issue call did not run, the reply was sent, the model was called again, the stop reason was `error`, and there was no `rejected` entry.
**Fix**: narrow the comment to signature, request and call, or treat this damage as a fault before resuming.

### [LOW] 3. A cancel or abort during the check loses the `rejected` entry
**Location**: packages/ai-core/src/safety/agent.ts:558
**Issue**: The entry is written only if the SDK's error reaches the UI stream's `onError`. A run stopped first ends as `aborted`, and the log shows `approved` and nothing more.
**Evidence**: ran with a broken signature. Cancelling or aborting within 118 microtasks lost the entry in 61 of 61 runs each; stopping after 0 to 39 event-loop turns lost it in 6 of 40 each. No tool ran and no entry was doubled.
**Confidence**: high on the behaviour; low on the impact.
**Fix**: accept and say so in the comment, or check the kept messages before the run starts, which would also close the MEDIUM finding and LOW 1.

### [LOW] 4. Within one step, a repeated tool call ID now records a reply under the denied approval
**Location**: packages/ai-core/src/safety/approval-ledger.ts:211
**Issue**: `consumed` covers denied answers too, so "newest consumed" picks a denied request when it comes after the approved one in the same step. The new comment's reason, "the call that is running belongs to the latest stop", does not separate two requests of one stop.
**Evidence**: ran. Two identical `sendHelpdeskReply` calls with the ID `call_0` in one step, first approved, second denied: one reply was sent, stored under the denied approval's ID. With the `HEAD` ledger the same case stored the right ID. `tasks.md` line 58 states the aim as recording 「実行を許した承認の ID」.
**Confidence**: high on the behaviour; low on the frequency. It needs equal IDs and equal inputs in one step; with different inputs the signature check should end the run.
**Fix**: the learner decided on "newest consumed", and the code follows that. To meet the aim fully, the ledger would have to know which consumed entries were approved. Suitable as a follow-up.

### [LOW] 5. No test pins that an ordinary error records nothing as `rejected`
**Location**: packages/ai-core/src/safety/agent.test.ts:1868
**Issue**: The fault tests cover only the errors that must be recorded, not those that must not.
**Evidence**: a mutant whose `approvalFaultOf` returns a signature mismatch for every other error leaves all 128 tests green. A second survivor drops `onFault` from `fail()`; no probe reached that path with an approval fault.
**Confidence**: high
**Fix**: resume with a model that throws and expect the audit log to hold only `approved`.

### [LOW] 6. The result type promises more than it can keep
**Location**: packages/ai-core/src/safety/agent.ts:117 and :122
**Issue**: "the right answers can still resume the run" is untrue for `consumed`, and for `unknown` from a gate that never issued the request. "is in the audit log" is untrue when the write fails.
**Evidence**: ran. The right answers against a new gate were rejected both times. The test "still rejects an answer when the rejection cannot be recorded" shows the second point.
**Confidence**: high
**Fix**: limit the first sentence to the reasons it holds for, and say the entry is written when the log can be written.

## Follow-ups for other tasks (not in the verdict)

- **20.4**: its text asks the route to audit 409 as `rejected` and 410 as `expired`. `resumeSafetyRun` now writes those entries itself, so the route must record only what it refuses on its own (a partial answer, a missing run), or entries will double.
- **20.4**: restoring the run after a `rejected` result is useless for `consumed`, because that run can never resume.
- The ledger still does not compare the tool name (prior: follow-up, w14-a).
- A configuration error on resume still spends the approvals (prior: acceptable as documented, w14-a).

From w14-a, the thrown-refusal finding is resolved, and the MEDIUM on repeated IDs is resolved for separate stops.

## Verdict
REQUEST_CHANGES

Nothing unapproved ran in any case tried, and the ledger side of the task holds. The one change requested is the MEDIUM finding: a signature failure without its `rejected` entry contradicts the task's own text, and the fix is small. The LOW findings can be follow-ups or comment edits.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: undecodable signature without `rejected` | stands, fixed | By reading the SDK (`fromBase64url` runs before the comparison), then three failing tests. Fixed in `f7f5083`; see `-w15-fix.md`. |
| LOW 4: repeated ID within one step | follow-up | Not reproduced. Needs a ledger that tells approved from denied entries. |
| LOW 5: ordinary error not pinned | fixed | New test in `f7f5083`. |
| LOW 1, 2, 3, 6 | comments corrected, behaviour kept | Not reproduced one by one. |

Verdict after adjudication: closed by the re-review, see `-w15-fix.md`.
