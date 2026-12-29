HEAD: 1402334202035d24c863afe4b2de892aaed4746b

codex unavailable: its provider returns HTTP 525. This is a same-family review (a Claude subagent).

Saved by the coordinating session from the reviewer's final message, because the reviewer's own writes failed (the app connection closed). Shortened only in layout.

Target: task 20.7 (the `/safety` page), `git diff 5fa4ac0 1402334 -- apps/web`. "Panel" is `apps/web/components/safety/SafetyPanel.tsx`.

## What was run

- Existing tests: `components/safety`, `app/api/safety`, `lib/server/safety.test.ts`, `ToolPartView.test.tsx`: 218 passed, 0 skipped.
- A static page in Chromium and WebKit (no server, no project code) for held keys and double clicks.

Not run by the reviewer: the `_Prove:_` mutations and mutations of its own, the panel against the real route handlers, `check:client-bundle`. Questions 2 and 8 were answered by reading.

## Critique

### [MEDIUM] M1. A call can run after the learner's last answer on it was a denial
**Location**: Panel:339-343, 358-362
**Issue**: With requests A and B, the learner approves A and the 202 is lost. The panel asks about A again and the learner denies it. The server answers 409 and keeps the approval. The panel moves on to B, and approving B runs A.
**Evidence**: each link has a passing test: `SafetyPanel.test.tsx:749` and `:735`, `approvals/route.test.ts:345`. The full chain was not run.
**Confidence**: high per link, medium for the chain. Not HIGH: it needs a lost reply, and the learner did approve A once.
**Fix**: remember which approval IDs were sent without a reply. On a 409 for one, say the earlier decision may stand and offer only to end the run.

### [MEDIUM] M2. The screen says the run still waits for approval when it may have run or be gone
**Location**: Panel:238, 343, 358-362
**Issue**: The route answers 500 and drops the run if the resume fails after approvals are spent (`approvals/route.test.ts:810`). The panel still offers 承認の判断に戻る (`SafetyPanel.test.tsx:794`). After a lost reply, `DECIDED_NOTE` is not shown.
**Confidence**: high for the 500, medium for the lost reply.
**Fix**: a status that does not claim to know, and `DECIDED_NOTE` when the unanswered decision was an approval. Keep the note on a following 410.

### [LOW] L1. A held Enter or Esc can deny the next request unread
**Location**: Panel:493-499
**Evidence**: in both engines a held Enter fired `click` with `detail` 0 on the newly focused button, which in the panel is the deny button. It never approves.
**Confidence**: high for Enter, medium for Esc.
**Fix**: ignore repeated key events.

### [LOW] L2. Tool parts keep 承認待ち or 実行しています after a stop, `pagehide` or 410
**Location**: Panel:333-338, 368-375
**Confidence**: high, by reading.
**Fix**: show unanswered parts of an ended run as expired.

### [LOW] L3. `pagehide` before the run ID is known does not abort the request
**Location**: Panel:203
**Confidence**: medium. It matters only for a page kept in the back/forward cache.
**Fix**: return early only when the run ID and the request are both unset.

### [LOW] L4. A run cut off by the step limit shows 実行が終わりました。
**Location**: Panel:284; the cause is outside the boundary (`runs/route.ts:106`, `approvals/route.ts:168` send only `finished`).
**Confidence**: high for the step limit.
**Fix**: send the stop reason and show it.

### [LOW] L5. Focus is lost after 停止 or この実行を中止する
**Location**: Panel:219-221, 416-420, 486
**Confidence**: medium, by reading.
**Fix**: move focus to the progress region in `stop` too.

### [LOW, outside the boundary] L6. A rejected tool call in the first stream shows the generic error text
**Location**: `apps/web/app/api/safety/runs/route.ts:71`
**Confidence**: high, by reading. No raw text leaks and no requirement is broken.
**Fix**: use the `"errorText" in chunk` branch, as `approvals/route.ts:134` does.

### [LOW, outside the boundary] L7. Bidirectional control characters in arguments are not escaped in the dialog
**Location**: `apps/web/components/agent/RawJsonView.tsx`
**Confidence**: medium, not rendered.
**Fix**: show such characters as escapes.

## Answers to the questions

1. No unintended approval found, by reading. Unread denials are possible (L1).
2. The dialog shows what the server bound, by reading.
3. Stop and leave are covered while running, answering and waiting. The gap is L3.
4. Every status shows something and leaves a way on. M1 and M2 are the unsupported claims.
5. No unsafe text or server-only code found, by reading.
6. See L6.
7. Labels, the live region and focus after a decision are in place. The gap is L5.
8. By reading, every `_Prove:_` item has an assertion that should fail. Not covered: a held key, a denial after an undelivered approval, `pagehide` while running or answering.

Risk trigger (sensitive path): confirmed in part, through M1.

## Verdict

REQUEST_CHANGES

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| M1: a denied call can still run | fixed, `d56adef` | A test reproduced the chain first. Closed in the re-review. |
| M2: the screen claims that the run waits | fixed, `d56adef` | Closed in the second re-review, after finding 1 of `-fix.md`. |
| L1, L3, L5 | fixed, `d56adef` | Tests first; closed in the re-review. A second, separate key press can still deny the next request. |
| L2, L4, L6, L7 | stand; follow-up | Listed in `do.md`. No call runs without approval because of them. |

Verdict after adjudication: APPROVE_WITH_NOTES.
