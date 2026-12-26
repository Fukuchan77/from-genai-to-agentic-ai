HEAD: d67bed8 plus the uncommitted fix

codex unavailable: provider error page. This is the fallback review by a Claude subagent, so it is a same-family review.

Scope: `git diff -- scripts/harness` only (`run.ts` +5 lines, `run.test.ts` +20/-2). It answers the MEDIUM about `AI_RECORD=1` in `004-harness-evals-safety-ship-w14-c.md` and part of its last LOW. The missing start-up check goes to 22.3 and is not judged again.

## What was run

- The fixed `run.test.ts` against the fixed `run.ts`: 55 passed. Root `tsc`: clean.
- 4 mutations, applied in memory.
- The fixed CLI of the main checkout as a real process, 6 runs, with the in-memory Docker and Ollama stand-ins. Node's permission model allowed writes only below the scratch folder, and a preload named every file-changing `fs` call.
- Not run: real Docker, a real model, the full gate.

## The questions

| Question | Answer |
|---|---|
| Is the MEDIUM finding closed? | **Yes.** With `AI_RECORD=1` in `local` the run ends with code 1 and the reason. Docker is not probed, no container is created and nothing is written. The order is right too: a missing requirements file still gives the recording reason. Removing the check fails the new test. |
| Token and time limits asserted? | Yes. Dropping either one now fails a test. |
| Other writes to the host? | None found. A full run with tracing on and `APPROVAL_AUDIT_PATH` set made one file-changing call: opening the bundle in the export directory. See the next table. |
| A defect from the fix? | None. An empty `AI_RECORD=` still runs. `AI_RECORD=0` is refused by the configuration as before. |

| Possible writer | Result |
|---|---|
| Approval audit file | Not used. The harness has the in-memory log, and the configured path was ignored. |
| Tool output store | Not used. The harness gives its tools no disclosure setting. |
| Tracing | Network only. The collector received the spans. |
| Temporary files | None. The harness's `writeFile` and `mkdir` calls go to the container. |
| Coverage | Only when Vitest runs with coverage, not in this command. |
| Cassettes | The only other writer that could be reached; now refused. |

## Critique

### [LOW] In `mock` mode the advice for `AI_RECORD=1` leads to a second refusal
**Location**: scripts/harness/run.ts:270; packages/ai-core/src/config/load.ts (the `mock` check)
**Issue**: The configuration refuses recording in `mock` first and advises changing the mode. A learner who follows it is then refused by the new check.
**Evidence**: 「mock モードでは録画を有効にできません。local または live を使用してください。」, then 「録画（AI_RECORD）が有効なため実行できません。…」.
**Confidence**: high on the behaviour. LOW because nothing is written and the second message is right.
**Proof**: ran both.
**Fix**: Accept it. The first text belongs to all commands, and for most of them it is correct.

### [LOW] The tool time limit is still not asserted
**Location**: scripts/harness/run.test.ts:416
**Issue**: Three of the four agent limits are now compared; `toolTimeoutMs` is not. This is the rest of the earlier LOW.
**Evidence**: `session: { maxSteps: 7, maxTotalTokens: 4321, maxDurationMs: 9876 }`
**Confidence**: high
**Proof**: ran. Replacing `toolTimeoutMs` with 1e9 leaves all 55 tests green.
**Fix**: Add `AGENT_TOOL_TIMEOUT_MS` to the test's environment and its value to the expectation.

## Verdict
APPROVE_WITH_NOTES

The finding is closed by a check in the right place, with a test that fails without it. Neither LOW blocks the commit.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW: advice of the older message in `mock` | accepted | The second message then names the variable. |
| LOW: `toolTimeoutMs` is not asserted | follow-up | The code passes the whole object. |

Verdict after adjudication: APPROVE_WITH_NOTES.
