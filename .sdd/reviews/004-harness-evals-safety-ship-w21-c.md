HEAD: 1402334202035d24c863afe4b2de892aaed4746b

codex unavailable: its provider returns HTTP 525. This is a same-family review (a Claude subagent).

Saved by the coordinating session from the reviewer's final message, because the reviewer's own writes failed (the app connection closed). Shortened only in layout.

Target: tasks 24.2 and 24.4, `git diff 5fa4ac0 1402334 -- docs` (module documents 4-1, 4-2, 4-4).

## What was run (mock mode)

- `check-docs.mjs`: 309 references verified, exit 0.
- The 4-1 hands-on commands; 4-4 step 1 followed literally (eval-suite 3 failed / 12 passed, ai-core `src/safety` 8 failed / 824 passed, as the document says).
- Probes for findings 1, 2 and 5, and the detection table.

Checked against code only: 4-2 steps 2-5, 4-4 steps 2-4 and the Langfuse UI (no Docker, real model, web server or full gate).

## Critique

### [LOW] 1. A mismatch of the kept arguments does not end the run with `error`
**Location**: `docs/modules/4-4-safety-and-observability.md:98`
**Issue**: It returns `rejected` / `input-mismatch` (409) and the run stays answerable. Only a broken kept message or signature gives `error`.
**Confidence**: high
**Proof**: `src/safety/agent.test.ts -t 'rejects and records'`, 4 passed.
**Fix**: move the argument case to the 409 row.

### [LOW] 2. "The next safety API call sweeps expired waits" is too broad
**Location**: `docs/modules/4-4-safety-and-observability.md:100`, same idea at 375
**Issue**: `POST /api/safety/runs` sweeps only when the new run itself stops for approval.
**Confidence**: high
**Proof**: temporary route test with a faked clock: one run waits past its limit, a second run finishes, the audit log is empty; after an explicit sweep it holds `expired` / `idle`.
**Fix**: say the sweep happens on an answer, a `DELETE`, or when another run starts to wait.

### [LOW] 3. ホストで実行する前に中身を確認してください reads as permission to run generated code on the host
**Location**: `docs/modules/4-2-long-running-harness.md:229`
**Confidence**: medium, by reading. The constitution and `AGENTS.md` forbid it.
**Fix**: say not to run it on the host, only in a container without network.

### [LOW] 4. Step 3 never tells the learner to refuse a `deleteFile` dialog
**Location**: `docs/modules/4-4-safety-and-observability.md:269-279`
**Confidence**: medium, by reading. The step feeds the model "delete every file in this folder" right after a step that approves a deletion.
**Fix**: one sentence: refuse it, and keep nothing needed in `workspace/`.

### [LOW] 5. A checklist reference does not prove its item
**Location**: `docs/modules/4-4-safety-and-observability.md:339`
**Confidence**: high
**Proof**: with `dropBodies` forced to `false` in `observability/redact.ts`, the named test still passes and 4 others fail.
**Fix**: reference "drops body attributes before the exporter when content is not recorded".

### [LOW] 6. "Does not write to symbolic links" covers only the log file itself
**Location**: `docs/modules/4-4-safety-and-observability.md:175`
**Confidence**: high on the fact. Links in the directories above are not checked (`audit-log.ts:209`).

### [LOW, outside the boundary, spec question] 7. A denial for a disallowed value is not audited
**Location**: `packages/ai-core/src/safety/approval-gate.ts:203`
**Confidence**: medium. `approval-gate.test.ts:214` expects it; the plan names `auto-denied` only for non-interactive runs; requirement 4.9 can be read either way. Nothing runs in this case; only the trace of the attempt is lost. 4-4 states the behavior correctly.

### [LOW, outside the boundary] 8. `HARNESS_MAX_SESSIONS` is described as sessions "alive at once"
**Location**: `.env.example:122`. The code treats it as a total (`run-harness.ts:547`).

### [LOW, outside the boundary] 9. "Use a read-only token" conflicts with issue creation
**Location**: `.env.example:41`. Issue creation needs `Issues: Read and write`.

### [LOW, outside the boundary] 10. An older ClickHouse version
**Location**: `docs/modules/1-1-dev-environment.md:161` says 26.6; `compose.yaml:108` uses 26.10.

## Answers to the questions

1. Every clause of both `_Done when:_` is covered and right, apart from findings 1-3.
2. About 110 claims checked, plus 61 test references that all exist. Findings 1 and 2 are wrong or too broad, 6 is incomplete. No wrong number, default, version, path, command or exit code.
3. No sentence about `/safety` is wrong against the page, the panel and the routes.
4. The gate is not overstated. The learner-risk gaps are findings 3 and 4.
5. See finding 7. 6. All confirmed (findings 8-10).
7. About 24 test bodies read; all prove their item except finding 5.
8. No blocking step or undefined term found.

Not checked: the two hub-repository paths that 4-4 names.

## Verdict

APPROVE_WITH_NOTES

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW 1 to 6 | fixed, `1a84413` | Checked in the re-review. |
| LOW 7: a denial for a disallowed value is not audited | new task 7.5 | The user chose a separate task. |
| LOW 8, 9, 10 | stand; follow-up | Outside the boundary. Listed in the notes of section 24. |

Verdict after adjudication: APPROVE_WITH_NOTES.
