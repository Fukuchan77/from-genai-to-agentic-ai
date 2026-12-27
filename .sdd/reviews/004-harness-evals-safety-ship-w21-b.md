HEAD: 1402334202035d24c863afe4b2de892aaed4746b

codex unavailable: its provider returns HTTP 525. This is a same-family review (a Claude subagent).

Saved by the coordinating session from the reviewer's final message, because the reviewer's own writes failed (the app connection closed). Shortened in layout; every finding, its proof and the measured results are kept.

Target: task 23.1 (repository rules), `git diff 5fa4ac0 1402334 -- scripts mise.toml packages`, 4 files, all inside the boundary as the user widened it.

Risk trigger (the gate changes, including a shared tokenizer; the rule guards the approval gate): the tokenizer is explained away (answer 3). The guard works for the forms the task names, with gaps.

## What was run

- `scripts/check-repo-rules.test.mjs`: 429 of 429. `approval-policy.test.ts`: 27 of 27. `mise run check:repo-rules`: 14 rules, 0 violations, 2.7 s.
- 25 mutations (the task's 7 and 18 more): all detected.
- 36 evasion probes, 13 false-positive probes, 14 import probes.
- The checker of 5fa4ac0 beside the new one: 13 rules on the repository, 363 probes, the token streams of 932 files.
- Timing with up to 20,000 repeats. One run of the pinned SDK (`ai` 7.1.16) with a mock model.

Not run: the full gate, and the real-repository test under artificial load.

## Critique

All locations are in `scripts/check-repo-rules.mjs` unless noted.

### [MEDIUM] 1. The SDK's third tool-calling function is unknown to the rule
**Location**: `MODEL_CALLS`
**Issue**: `ai` 7.1.16 exports `experimental_streamTextLowMemory`, which takes the same options as `streamText`, including `tools`. The rule does not see it and its comment does not say so.
**Confidence**: high
**Proof**: `experimental_streamTextLowMemory({ model, tools })` gave 0 violations, also under an import alias. With a mock model it executed the tool once with no approval.
**Fix**: add the name to `MODEL_CALLS`, with a test.

### [MEDIUM] 2. The most natural way to pass `tools` is not detected, though it could be
**Location**: `toolsGivenToModelCalls`
**Issue**: `const options = { model, tools }; generateText(options)` passes. The comment states it.
**Confidence**: high that it is missed; medium on how likely it is
**Proof**: "options const", "options spread const" and "wrapper fn" gave 0 violations.
**Fix**: outside `guarded-agent.ts` and test code, also report a model call whose argument is not an object literal. All 8 production calls start with `({`. Spread variables stay a stated limit.

### [LOW] 3. Several ways of naming the function are missed and not stated
**Location**: `modelCallNames`: a typed alias, a ternary, `?? generateText`, an object property.
**Confidence**: high (six probes, 0 violations each)
**Fix**: state them in the comment.

### [LOW] 4. `toTool` destructured in an arrow parameter or `for…of` is missed
**Location**: `toToolUses`
**Confidence**: high. Small impact: `toTool` refuses write and destructive tools outside `buildToolSet`.
**Fix**: accept `of`, and `)` followed by `=>`; or extend the comment.

### [LOW] 5. A subclass of `ToolLoopAgent` passes both agent rules (older than this task)
**Location**: `guarded-agent-only`
**Confidence**: high
**Fix**: report `extends` followed by an agent class name.

### [LOW] 6. An injected `generateText: async …` makes every `async ({ tools })` a violation
**Location**: `modelCallNames`
**Confidence**: high
**Fix**: add the name only when the token after it is `,`, `}` or `=`.

### [LOW] 7. A type annotation with a `toTool` member is reported as a use
**Location**: `toToolUses`
**Confidence**: high
**Fix**: do not count a brace preceded by `:` or `?`, except inside another pattern.

### [LOW] 8. `moduleImports` is quadratic without semicolons (older than this task)
**Location**: `statementEnd`, `moduleImports`
**Confidence**: high. Not reachable: Biome requires semicolons, and the slowest real file takes 16 ms.
**Fix**: none needed now.

### [LOW] 9. `AGENTS.md` still says thirteen rules
**Location**: `AGENTS.md:18`, outside this task's boundary.

## Answers to the questions

1. Realistic misses are findings 1 to 5. Contrived and not stated: `generateText!(…)`, `get tools()`, `model.doGenerate({ tools })`, a regular expression containing a backtick right after `if (x)`.
2. False positives are findings 6 and 7, plus an alias name that counts for the whole file. None occur in the repository.
3. No rule got weaker or stricter: the 13 older rules give identical violations, and the token streams are equal once the new token is removed. Only `workflow-no-agent-loop` scans more files (43 to 47).
4. The allowance is limited to the four files and matches the decision. Three indirect routes pass (a helper that builds an agent, a `createRequire` alias, a template-literal `import()`); they also pass in `workflows/`.
5. The new code is linear (43 ms or less for 20,000 repeats). See finding 8.
6. The 30 s timeout is sound: the test asserts results, and a separate hostile-input test guards speed.
7. The rename changes no behavior.
8. All 25 mutations failed at least one test.

## Verdict

APPROVE_WITH_NOTES

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM 1: a third function takes `tools` | fixed, `fa97211` | Tests first. |
| MEDIUM 2: options passed as a variable | fixed, `fa97211` | The user chose to add this to the rule now. Tests first; no violation in the repository. |
| LOW 6 | fixed, `fa97211` | For functions written in place. A named function as the value is still reported; the comment says so. |
| LOW 3, 4 | stated in the rule's comment, `fa97211` | The rule reads tokens, not data flow. |
| LOW 5, 7, 8 | stand; follow-up | 5 and 8 are older than this wave. |
| LOW 9: `AGENTS.md` says thirteen rules | stands | Task 25.2 already covers it. |

Verdict after adjudication: APPROVE_WITH_NOTES.
