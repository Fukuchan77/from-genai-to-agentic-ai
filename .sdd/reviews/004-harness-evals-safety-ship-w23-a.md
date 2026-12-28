HEAD: 501710c

codex unavailable: its provider returns an error page (exit code 1, probe on 2026-12-28). This is a same-family review (a Claude subagent).

Target: task 20.14, `git diff 6ecfd47 1f377ad` (15 files).

Risk triggers:

- Sensitive path (approval of destructive tools, real writes and deletes from `mock`): explained. No approval is skipped, and only the three demo names are named. Two final answers can be untrue in edge cases (findings 1 and 2).
- Existing tests modified: explained. Nothing was loosened (question 6).

Boundary: all 15 files are in the declared `_Boundary:_`. No new dependency.

## What was run

All in the detached worktree `review-w23-a`, left clean.

- Existing tests, all passing: `ai-core` `scenarios.test.ts`, `src/mock`, `gateway.test.ts` (11 files, 158 tests); `apps/web` approvals `route.test.ts`, `SafetyPanel.test.tsx`, `platform.test.ts` (3 files, 247 tests).
- `biome ci` on the changed scenario, mock, panel and page paths: clean. `mise run docs:check`: 18 documents, 333 test references verified.
- 19 mutations, all killed. They cover every item of `_Prove:_`:

| Area | Mutations |
|---|---|
| Default list | M4 scenarios dropped |
| Kind of result | condition ignored; `ok: false` as success; both error types as success; `error-json` alone as success; denied as success; kind of the first result instead of the last |
| Scenarios | sample (b) without the read; read-only failure answered as success; relative path; another file deleted; same prompt twice |
| Platform | no root passed; raw root passed; caller's `mock` replaces the root |
| Screen | samples never shown; samples shown in every mode; sample button submits; sample button enabled while busy |

- Probes with the real `startSafetyRun` / `resumeSafetyRun`, file tools and gate: tool timeout, missing root, hard link, own file, directory in place, two runs at once, `maxSteps` 1 to 4, aborted signal, unreadable source file, file vanished before a denial, sample text inside a longer request, 300 files plus a file named `{"ok":false}`, `filesRoot: undefined`.
- Not run: the full gate, E2E, Stryker, a browser.

## Answers to the questions

**1. `_Done when:_` and the final answers.** Every clause is met by code and by a test that fails without it.

| Path | Final answer |
|---|---|
| Approve, deny | True, except a denial after the file has gone (finding 2) |
| Auto-deny, audit failure | True: "not permitted, not run"; the file stays |
| Tool failure (missing file, directory, link, unreadable source) | True |
| Timeout | Can be untrue (finding 1) |
| Step limit | No answer text, so no false claim. With `maxSteps` 2 (a) or 3 (b), an approved call is not run |
| Aborted | No text, no file |
| Read-only | True; nothing changes |
| Several samples | The screen starts a new run for each request, so step counts do not mix |
| Same sample again | Works after a denied and an abandoned run. An expired run leaves the same state; I did not run that separately |
| Two delete runs at once | One waits; the other says it could not create the file. Both true |

**2. `toolResultKindOf`.** I found no way to read a failure as success.

- `defineAciTool` returns `{ ok: false }` for failures and timeouts. `withModelOutput` passes any unsuccessful outcome through as JSON, also for external-content tools, so it is read as failed.
- Successful external content is text. Text or a file name that says `ok: false` stays a success, which is right.
- The SDK (`ai` 7.1.16) gives `error-text` / `error-json` for calls it could not make and `execution-denied` for refusals. An undefined output becomes JSON `null` (success).
- An aborted tool throws, so the model is not asked again.
- The reverse error exists: work that finished after a timeout is read as failed (finding 1).

**3. Existing scenarios, `filesRoot`, `createPlatform`.**

- A match without `toolResultKind` is evaluated as before, and the tests find no earlier turn that has become ambiguous.
- `filesRoot` changes other `mock` chat routes only for a request that contains a whole sample sentence. Such a request failed before with "no mock response". Only the two safety routes pass an approval gate, so no other route can reach `writeFile` or `deleteFile`.
- `gateway.mock` from a caller keeps the root, unless it sets `filesRoot` itself. `filesRoot: undefined` would remove the samples (probed at the gateway), but `exactOptionalPropertyTypes` rejects it at compile time. A caller's own `scenarios` replace the whole list, as before.
- The root is the one the tools use: both sides call `resolveRepositoryPath(config.mcpFsRoot)`. Relative and linked roots are tested.

**4. Files the samples can touch.**

- Only the three names directly under the root. Symbolic links and directories are refused.
- The learner's own file with a demo name is overwritten without approval. The screen and the guide both say so.
- Hard link: confirmed. With `safety-demo-delete.txt` hard-linked to a file outside the root, the sample replaced that file's content; the delete removed only the link. This is a limit of `writeFile`, not of the samples, and someone must first create a hard link with that exact name. I agree it is acceptable, but no document states it (finding 5).

**5. Screen.** Samples appear only in `mock`. Without samples nothing is drawn. The group is a `fieldset` named by its `legend`, the buttons are disabled while busy, focus stays on the button, and choosing a sample sends nothing (tested). See findings 3 and 4.

**6. Tests.**

- The changes to existing tests are additions. The witness in `m3-scenarios.test.ts` builds the same JSON `null` result for matches without a kind, and the `platform` helper keeps `mock` as its default.
- I found no vacuous test. The answers for a failed read and for a timeout have no behavior test; the failed read was right when I ran it.
- No temporary `safety-samples-*` directory and no file in `workspace/` was left behind.

**7. Guide 4-4.** The new text is true at the default limits and agrees with the rest of the guide, apart from "the answer states the actual result" in the cases of findings 1 and 2.

## Critique

### [LOW] 1. After a timeout the answer says the deletion or write failed, although it happened
**Location**: `packages/ai-core/fixtures/scenarios/m4-4.ts`, the `failed` answers of `deleteFile` and of both `writeFile` steps
**Issue**: A timed-out call is reported as failed, but the file operation is not stopped and can still finish.
**Evidence**: `_Done when:_` says the answer matches the actual result. The tool's own text says only that the call did not complete within the limit; the scenario says 「削除に失敗しました」.
**Confidence**: high that it happens; low likelihood, because the default limit is 15 seconds
**Proof**: A clock whose tool timeout fires at once, then approve. In 2 of 5 delete runs the file was gone and the answer was 「削除に失敗しました」. The write run answered 「書き込みに失敗しました」 with `safety-demo-summary.txt` on disk.
**Fix**: Word the `failed` answers so they do not state the outcome, for example 「削除の完了を確かめられませんでした」.

### [LOW] 2. A denial claims the file is still there without knowing it
**Location**: `packages/ai-core/fixtures/scenarios/m4-4.ts`, the `denied` answer of `deleteFile`
**Issue**: 「作成した safety-demo-delete.txt は残っています」 is untrue when the file was removed during the wait.
**Evidence**: The comment at the top of the file says an answer "only claims what that result says happened". A denial says nothing about the file.
**Confidence**: high
**Proof**: Start the delete sample twice, approve the second run, then deny the first. The first run gives this answer, and the root holds only `keep.txt`.
**Fix**: Drop the second sentence, or say that this run did not delete the file.

### [LOW] 3. The request box suggests a sentence that fails in `mock`
**Location**: `apps/web/components/safety/SafetyPanel.tsx`, `placeholder` of `safety-prompt`
**Issue**: The placeholder 「例: ワークスペースのファイルを一覧してください」 looks like a fourth example, but `mock` has no answer for it.
**Evidence**: The list sample matches only the full text, which goes on 「。何も変更しないでください。」.
**Confidence**: high
**Proof**: Sending the placeholder text ended with stop reason `error` and 「エージェントの実行中にエラーが発生しました。」.
**Fix**: Use the list sample's full sentence as the placeholder, or shorten the sample to the placeholder's text.

### [LOW] 4. The overwrite warning is not tied to the buttons for screen readers
**Location**: `apps/web/components/safety/SafetyPanel.tsx`, the new `fieldset`
**Issue**: The paragraph that says files are created and overwritten is not referenced by the group or the buttons, so someone moving by Tab can miss it.
**Evidence**: The `fieldset` has a `legend` but no `aria-describedby`. `/mcp` has the same layout, but its samples change no files.
**Confidence**: medium (read in the code, not tried with a screen reader)
**Fix**: Give the paragraph an ID and set `aria-describedby` on the `fieldset`.

### [LOW] 5. Documents around the feature: the hard-link limit is missing and `workspace/README.md` is out of date
**Location**: `docs/modules/4-4-safety-and-observability.md` (「確認できていないこと」); `workspace/README.md` (「書き込み・削除について」)
**Issue**: The guide lists the limits of the file tools but not hard links. The README still says agents are not given `writeFile` and `deleteFile` until the approval gate exists.
**Evidence**: README: 「承認ゲート（M4）が実装されるまで、エージェントには**登録されません**」. The safety agent registers both, and the samples now write into this directory.
**Confidence**: high
**Proof**: The hard-link probe in question 4.
**Fix**: Add one sentence on hard links to the guide. Update the README in a later docs task; it was out of date before this task and is outside its boundary.

## Verdict

APPROVE_WITH_NOTES

No requirement is violated and no security property is broken. Findings 1 and 2 are the ones worth fixing now, because the task promises truthful answers; both are text changes in one file. If the wording changes, the expected strings in `scenarios.test.ts` and the approvals `route.test.ts` change too.

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW 1: a timed-out call is reported as failed | stands; follow-up | Reproduced by the reviewer. The answer matches the tool result, which is all the scenario sees; the default limit is 15 seconds. |
| LOW 2: the denial says that the file is still there | stands; follow-up | Confirmed by reading `m4-4.ts`. It needs two runs of the same sample at once. |
| LOW 3: the placeholder has no `mock` answer | stands; follow-up | Confirmed at `SafetyPanel.tsx:467`; the sample sentence is longer. |
| LOW 4: the warning has no `aria-describedby` | stands; follow-up | Confirmed by reading the `fieldset`. |
| LOW 5: hard links, and an outdated `workspace/README.md` | stands; follow-up | Confirmed at `workspace/README.md:24`, which is outside the boundary. |

Verdict after adjudication: APPROVE_WITH_NOTES. No code changed after this review.
