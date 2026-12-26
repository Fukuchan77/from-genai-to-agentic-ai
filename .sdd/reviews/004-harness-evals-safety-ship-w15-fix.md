HEAD: e1c691d (working-tree diff)

codex unavailable: its provider returns an error page, exit 1 (as reported by the coordinating session). This is the fallback re-review by a Claude subagent, the one that wrote `-ship-w15.md`, so it is a same-family review.

Target: only the fix for the MEDIUM finding of `-ship-w15.md` (undecodable signatures) and the edits made with it: `SIGNATURE_SHAPE`, `withReadableSignatures` and its use in `resumeSafetyRun`, four new tests, and comment edits. The fix's diff was taken against the scratch copy `c1` of the first review. `approval-ledger.ts`, its test and `pdca/do.md` have not changed since then.

## What was run

All in `/private/tmp/claude-501/s/169241488085/scratchpad/review-15.4`; `c1` is the version before the fix, `c2` the version with it. The repository was only read, apart from this report.

- `agent.test.ts` and `approval-ledger.test.ts`: 132 of 132 pass. `tsc --noEmit` for `ai-core` exits 0, and `biome ci` for the two changed files is clean.
- 33 probe tests, on both versions (`fixprobe.txt`; output in `fix-c1.log`, `fix-c2.log`).
- 8 mutants (`mutate3.py2`): 7 fail tests, 1 survives (see answer 3).
- Not run: `mise run gate` (running elsewhere at the time).

## Answers

**1. Is the MEDIUM closed for every malformed signature tried?** Yes. 20 damaged signatures were tried with both calls approved: cut by 1, 2 and 4 characters, lengthened by 1 and 2, an illegal first character, a full-width one, a leading space, a trailing newline, padding, `x`, `broken`, empty, 100,000 characters, a wrong but well-formed one, a changed first character, and `null`, a number, an object and an array. Every one ended as `error`, ran nothing, called no model and left exactly one `rejected` (`signature-mismatch`). Before the fix, 8 of them left no entry. Another 3 (space, newline, padding) were accepted, because the SDK decodes them to the right bytes; refusing them now is stricter and safe.

**2. Can the check empty a genuine signature, or alter a healthy run's messages?**

- A genuine signature: no. The SDK signs with HMAC-SHA-256 and writes 32 bytes as unpadded base64url, which is always 43 characters. 20,000 signatures made with the SDK's own function all matched the shape.
- A run that stops again: works. A run with three stops, four approved calls and one automatic denial completed. The prompts given to the model were the same with and without the fix, once the random approval IDs were masked. `pending` was not changed.
- Messages: one harmless change. An automatically denied request has no signature by design and now gets an empty one (LOW 1).

**3. Are the new tests non-vacuous?** Yes.

| Mutant | Result |
|---|---|
| Shape check not used | 3 fail, exactly the three new damage cases |
| Any length accepted | 1 fails, "cut short" |
| Any character accepted | 1 fails, "cannot be decoded" |
| Every signature emptied | 28 fail |
| Shape of 42 characters | 28 fail |
| Every error recorded as a mismatch (survived before) | 1 fails, the new ordinary-error test |
| Fault not recorded | 8 fail |
| `typeof` check removed | survives |

The survivor is close to equivalent: a value that is not text is turned into text before the test, so it differs only for something like an array holding a genuine signature. No test is needed for it.

**4. Are the edited comments true?** Yes for the result type, for `SIGNATURE_SHAPE` and `withReadableSignatures`, for the note that only approved calls are checked, and for the note on stopped runs. The sentence on damaged messages has two rare exceptions (LOW 3).

## Critique

### [LOW] 1. An automatically denied request gets an empty signature in the kept messages
**Location**: packages/ai-core/src/safety/agent.ts, `withReadableSignatures`
**Issue**: The check treats a missing signature like a malformed one. Requests the gate denied itself are never signed, so a healthy run's messages are changed, and the change is kept in the next `pending`.
**Evidence**: ran. A step with an automatically denied reply and an approved issue: the denied request had no signature at the first stop and `signature: ""` from the second stop on.
**Confidence**: high on the behaviour; low on the impact. No answer refers to such a request, and the model's prompts were identical.
**Fix**: leave a request without a signature as it is (`part.signature !== undefined && ...`). The SDK already refuses a missing one with its own error, and with this guard in the scratch copy all 89 tests of `agent.test.ts` pass.

### [LOW] 2. Kept messages with a damaged content shape now make `resumeSafetyRun` throw a raw `TypeError`
**Location**: packages/ai-core/src/safety/agent.ts, `withReadableSignatures`
**Issue**: `message.content.map` and `part.type` assume a sound shape. The function runs in `resumeSafetyRun` itself, after the approvals are spent and audited, so the error goes to the caller instead of ending the run.
**Evidence**: ran with the assistant message's content set to `null`, to `undefined`, and to `[null]`. Before the fix: `settled` with stop reason `error`. With it: `TypeError` thrown. In both versions nothing ran and the log held only the two `approved` entries. The function documents only a `PlatformError` and a configuration error.
**Confidence**: high on the behaviour; low on the frequency. The types exclude it, and only a server fault could cause it, as with the damage this fix is for.
**Fix**: change only messages whose content is an array, and read `part?.type`. The SDK then rejects the rest as before.

### [LOW] 3. Two kinds of damage still differ from the comment, and were missed in the first review
**Location**: packages/ai-core/src/safety/agent.ts, the comment on `resumeSafetyRun`
**Issue**: The comment says the run ends "without running any call, and the audit log says so". That does not hold in two cases, both the same before the fix.
**Evidence**: ran, both calls approved.
- The issue's request points at the reply's tool call ID: the SDK skips the second answer for one call, so the reply ran, the run ended as `error`, and there was no `rejected` entry. The reply had its own valid approval.
- The issue call's input is circular or holds a bigint: nothing ran and the run ended as `error`, but there was no `rejected` entry.

**Confidence**: high on the behaviour; low on the impact and frequency.
**Fix**: accept, or soften the sentence. A check of our own before the run starts would cover these and LOW 1 and 3 of the first review, but it is more than this fix needs.

## State of the first review's findings

| Finding | State |
|---|---|
| MEDIUM: undecodable signature without `rejected` | closed |
| LOW 1 (denied call not checked), LOW 3 (stopped during the check) | behaviour kept, now stated in the comment |
| LOW 2 (`inputSchemaInput`) | behaviour kept; the comment no longer claims to cover it |
| LOW 4 (same ID twice in one step) | left as a follow-up, as decided |
| LOW 5 (ordinary error) | closed; the surviving mutant now fails a test |
| LOW 6 (result type) | closed |

Tracking: `pdca/do.md` still gives 128 tests as the control and 5 failures for "signature failure not recorded". These are now 132 and 8, and the shape check has no PROVE entry yet.

## Verdict
APPROVE_WITH_NOTES

The MEDIUM finding is closed, genuine signatures pass, and runs that stop again behave as before. The three LOW findings fail closed or have no effect on the outcome. LOW 1 and 2 are small guards in the new function and can be made without another review round.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW 1: unsigned requests get an empty signature | fixed | Failing test, then a guard, in `f7f5083`. |
| LOW 2: raw `TypeError` for damaged content | fixed | Failing test, then a guard, in `f7f5083`. |
| LOW 3: two kinds of damage differ from the comment | follow-up | Not reproduced. |

The two guards were added after this review and were not reviewed again. Verdict after adjudication: APPROVE_WITH_NOTES.
