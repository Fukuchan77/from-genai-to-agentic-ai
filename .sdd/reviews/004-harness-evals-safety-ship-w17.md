HEAD: 3354beda27e1f1efcc89d4a3225534b7aacf9dc6 (working-tree diff)

codex unavailable: provider error page (HTML, probe on 2026-12-26, as reported by the coordinating session). This is the fallback review by a Claude subagent, so it is a same-family review.

Target: task 15.6. `packages/ai-core/src/safety/index.ts` (modified), `request-schema.ts`, `request-schema.test.ts`, `index.test.ts` (untracked), and the records in `tasks.md`, `traceability.md` and `pdca/do.md`. No risk trigger was given. No dependency was added.

## What was run

Mutants and probes ran in a scratch copy under `/private/tmp/claude-501/s/518909850590/scratchpad/review-15.6`. The repository was only read, apart from this report and what the test run itself writes.

- The two new test files: 49 of 49 pass in the scratch copy. In the repository the same run exited on the 80% global coverage threshold, which a two-file run cannot meet.
- `tsc --noEmit` for `ai-core`: exit 0. `biome ci src/safety`: 26 files, clean. `scripts/check-docs.mjs`: 14 documents, 248 references.
- 18 mutants: 13 fail tests, 5 survive (table below).
- A mock consumer written like the routes of 20.2 to 20.5, importing only from the package subpaths: typechecks, exit 0.
- An import-graph script over the 76 modules the barrel loads.
- Not run: `mise run gate`, `next build`, any E2E.

## Answers

1. **Schemas match the plan and 4.13?** Yes. Both are `z.strictObject` with exactly the planned fields and limits (`prompt` 1 to 4000, `modelId` from the catalog, `readOnly` boolean; `approvalId` 1 to 200, `approved` boolean), all required. `messages`, `modelId` and `usage` on an approval are rejected as unknown keys, and so is `runId` on a start. Two choices go beyond the plan's text, match the peer schemas and are recorded in `tasks.md`: length counts code points, and a blank prompt is refused.
2. **Missing or leaked exports?** Nothing missing was found: the mock consumer covers the registry, gate, start, answer recording, resume, warning mapping and guard policies. For 20.8, 20.9, 20.13 and 21.2 to 21.6 this rests on reading the task text plus the typechecked imports of `createRunSafety`, `sanitizeText`, `sanitizeStructured` and `createSanitizingUIStream`. Nothing harmful is exported: `createApprovalLedger`, `canonicalJson`, `SANITIZE_RULES` and the budget helpers stay internal. Some exports have no named later consumer (LOW 3).
3. **Cycle or load-time side effect?** No. There is no runtime import cycle among the 76 modules, and no module imports `safety/index`. Loading it adds no timer, `exit` listener or file in the working directory. The only new globals are the two existing ACI registries (`aci/defined-tools`, `aci/built-runtimes`).
4. **Tests non-vacuous?** Yes for the schemas: expected values are the plan's numbers and the fields 4.13 names, and each claimed mutation fails. The barrel test is weaker (LOW 1).
5. **Records accurate?** Yes, except LOW 2 and LOW 3. The mutation counts in `do.md` (4, 4, 1, 1, and the five others) and the 18 failures with an empty barrel were reproduced. The gate was not re-run, but the turbo logs of 14:31 to 14:32, later than the last source edit at 14:27, show ai-core 6915 (4 skipped), eval-suite 46 (12 skipped) and web 1787. The root count of 591 and the overall exit code were not checked.

| Mutant | Failing tests |
|---|---|
| Approval / start schema as `z.object` | 4 / 4 |
| No `prompt` maximum / no `approvalId` maximum / empty `approvalId` allowed | 1 / 1 / 1 |
| UTF-16 length / blank prompt allowed / any string as `modelId` | 1 / 2 / 1 |
| `readOnly` coerced / `approved` coerced / `readOnly` defaulted | 3 / 3 / 1 |
| Barrel emptied / `resumeSafetyRun` dropped | 18 / 1 |
| `SAFETY_REQUEST_LIMITS` dropped from the barrel | **0** |
| `SanitizeValidationError` dropped from the barrel | **0** |
| `SANITIZE_RULES` leaked from the barrel | **0** |
| Prompt trimmed by the schema | **0** |
| `prompt` `.min(1)` removed | **0** (equivalent: the blank check already refuses an empty prompt) |

## Critique

### [LOW] The barrel test misses two value exports and any leak
**Location**: packages/ai-core/src/safety/index.test.ts:7
**Issue**: Dropping `SAFETY_REQUEST_LIMITS` or `SanitizeValidationError`, or exporting the internal `SANITIZE_RULES`, leaves all 49 tests green.
**Evidence**: The name list holds 16 functions, and the other two tests touch five constants and the two schemas. The three mutants above survive. `tasks.md` accepts part of this: "公開の欠落は 20 と 21 の利用側の型検査が検出する", which holds only for names a later task imports.
**Confidence**: high
**Fix**: Compare `Object.keys(safety).sort()` with the full list of 25 names, which covers omissions and leaks in one assertion.

### [LOW] The traceability note still says 15.6 has no behavior
**Location**: specs/004-harness-evals-safety/traceability.md:87
**Issue**: The note calls T-15.6 a preparatory task without behavior whose requirements later tests prove, while the same diff records its schema test as the evidence for 4.13.
**Evidence**: "T-15.6・T-18.8（公開 API）…は振る舞いを持たない準備のタスクで、要件の充足は後続のタスクのテストが証明する", against the 4.13 row, which now lists `request-schema.test.ts`. The two tests added to the 4.2 row do not exercise the pause or the dialog, so for 4.2 the note remains right.
**Confidence**: high
**Fix**: Say that 15.6 proves the schema part of 4.13, and that only its re-exports have no behavior.

### [LOW] The work log overstates how narrow the public API is
**Location**: specs/004-harness-evals-safety/pdca/do.md:7
**Issue**: The log says only functions and types used by later routes and evals were exported, but several exports are there because the plan lists them as the public interface of C7 to C9 and C12.
**Evidence**: "公開 API には、後のルートと評価が使う関数と型だけを入れた". Tasks 20.x and 21.x do not name `decideApproval`, `wrapExternalContent`, `detectInjection`, `inspectText` or `SAFETY_SYSTEM_PROMPT`. The exports themselves are correct, because the task's Done-when asks for the public API of C7 to C9 and C12.
**Confidence**: medium
**Fix**: Reword to "plan が公開と定めたものと、後のルートと評価が使うもの".

### [LOW] No test notices a schema that changes the prompt
**Location**: packages/ai-core/src/safety/request-schema.test.ts:32
**Issue**: The test is titled "keeps it as sent", but its prompt has no outer whitespace, so a schema that trims the prompt passes.
**Evidence**: The mutant that adds `.transform((p) => p.trim())` survives. No requirement says whether the prompt is trimmed, and the code does not trim, so this is a gap in the test's claim, not a defect.
**Confidence**: low
**Fix**: Optional. Use a prompt with a leading space and a trailing newline in the accepting test.

## Verdict
APPROVE_WITH_NOTES

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW 1: the barrel test misses omissions and leaks | stands; follow-up | By reading: none of the three names appears in `index.test.ts`. Shipping does not edit tests. |
| LOW 2: the traceability note | fixed with this report | The note now excepts the schema part of 4.13. |
| LOW 3: the work log on the public API | fixed with this report | The five names are in `plan.md` and in no open task from 20.2 on. |
| LOW 4: a trimmed prompt goes unnoticed | stands; follow-up, optional | By reading: the accepted prompt has no outer whitespace. |

Verdict after adjudication: APPROVE_WITH_NOTES.
