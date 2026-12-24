HEAD: d3ee73a4fa9af6e9813a5b5a916fcfbb8e7f0cf9 (plus the uncommitted fix)
codex unavailable: provider error. This is the fallback review by a Claude subagent, so it is a same-family review.

Scope: the uncommitted changes to `sandbox/docker/{tar,engine,workspace}.ts` and their tests, `workflows/model-tier.ts`, `observability/span.test.ts`, and the matching sentences in `plan.md` and `tasks.md`. The working tree equals `fix.patch`. `harness/*`, `fake-workspace` and the plan sentences about them belong to the other reviewer and were not reviewed.

What was run (all on copies in `/private/tmp/claude-501/s/989839565828/scratchpad/review-docker/`; script `run.py`, logs `run.log`, `probe.log`, `cont.log`, `conthead.log`):

- `src/sandbox`, `src/workflows` and `span.test.ts` in `mock` mode, coverage off: 720 passed. `tsc --noEmit` on the copy and `biome check` on the three directories: clean. The whole gate was not run by me.
- `workspace.container.test.ts` on real Docker with `agentic-ai-harness:local`: 13 passed. The same test file with the three source files of HEAD: the round-trip test fails with `EACCES: permission denied, open '/work/data.json'`, so it does test the fix.
- Own container probes of ownership and isolation in the workspace, and of the one-shot provider.
- `routeByDifficulty` of HEAD and of the fix side by side: 14 scenarios, each with tracing off and on.
- 10 mutations of my own. 7 were caught, 3 survived (reported below).
- No container with the sandbox label was left.

Not run: `provider.container.test.ts`, because the image `agentic-ai-sandbox:local` is missing on this machine. In the author's container log its 16 container tests are skipped for the same reason.

## Earlier findings

| Finding | Closed? | Evidence |
|---------|---------|----------|
| 1. MEDIUM: files written by `writeFile` belong to root with mode 0644 (`-b.md`) | **Closed** | On Docker, `stat` gives `10001:10001 644 /work/data.json`, and `fs.writeFileSync` and `chmod` from a command succeed. A container test covers it and fails on the HEAD source. |
| 2. MEDIUM: `model-routing` has no step spans, and one run can be two traces (`-c.md`) | **Closed** | `runWorkflowDemo("model-routing")` without a traced caller gives 1 trace: `workflow.model_routing` with `.classify` and `.answer` below it, and one `invoke_agent` below each. The only attributes are `workflow.difficulty` and `workflow.tier`, on `.answer`. |

## The other questions

| Question | Answer |
|----------|--------|
| Does the one-shot sandbox behave as before? | Yes. Without an owner the archive is byte-identical to HEAD's for 18 name and size combinations, and `provider.ts` is unchanged. I ran the one-shot provider on Docker with the harness image and `sh` in place of Python: both files are `0:0 644`, and appending to `/work/data.csv` is denied. No test protects this (LOW below). |
| Does the owner change weaken isolation? | No. Commands still run as 10001 with `CapEff` and `CapBnd` 0 and `NoNewPrivs` 1; `/etc` and `/usr` stay read-only; `chown` to root is refused. A setuid bit can now be set on such a file, but its owner is the same user, so nothing is gained. The directory already belonged to that user, who could replace any file in it, so root ownership was no protection against tampering. |
| Does a rewrite still replace what a command did to the file? | Yes. After `chmod 000` and a hard link to the old file, `writeFile` creates a new file with mode 0644, and the old link no longer shares its content. Writing to a symbolic link replaces the link and leaves `/etc/passwd` alone. |
| Do errors and aborts behave as before in `routeByDifficulty`? | Yes. In all 14 scenarios (success, rejection, synchronous throw, a thrown non-`Error`, a malformed classification, abort before, during the classification and during the answer) the result, the identity of the error, the call log and the asynchronous rejection equal HEAD's, with tracing off and on. A run aborted before it starts now gives one failed outer span, as `route` does. |
| Do names and attributes match the other workflows? | Yes: `workflow.<name>` and `workflow.<name>.<step>`, the same split into an outer function and an inner one as `route`, and `workflow.*` attribute keys. The input and the classifier's reason are in no attribute. |
| Do the tests fail without the behavior? | Yes for everything the two fixes add: removing the answer span, adding the input to the classify span, a wrong tier, swapped uid and gid, a default owner that is not root, the limit off by one, and mode 0666 were all caught. The author's log shows the same for the other spans and for the owner in the engine and the workspace. |
| Do the comments and plan sentences match the code? | Yes, except for the boundary note in `tasks.md` (LOW below). |

## Critique

### [LOW] No test holds the one-shot sandbox to root-owned inputs
**Location**: packages/ai-core/src/sandbox/docker/provider.test.ts:78, packages/ai-core/src/sandbox/docker/provider.container.test.ts:303
**Issue**: `putFile` now takes an owner, and the plan promises that the one-shot sandbox does not change, but giving its input files to the sandbox user breaks no test.
**Evidence**: The fake engine drops the new argument: `async putFile(id, directory, name, bytes) {`. The plan says 「既定は root で、1 回限りのサンドボックスは変えない」. `docker/sandbox/Dockerfile` says `/work` is root-owned and read-only for the user. The permission is tested only on the side that gained it.
**Confidence**: high for the unit tests; medium for the container test, which I could only read.
**Proof**: Mutation `putFile(id, WORK_DIRECTORY, name, bytes, { uid: 10001, gid: 10001 })` in `provider.ts`: 510 of 510 tests in `src/sandbox` pass. The container test only tries to create the new file `/work/pwned`, which the root-owned directory refuses whatever the owner of the inputs is.
**Fix**: Record the owner in the fake of `provider.test.ts` and expect `undefined` for the input file and the main file. Optionally let the container test also try to append to an input file.

### [LOW] `tasks.md` says `model-tier.ts` was added to the boundary, but the boundary lines do not list it
**Location**: specs/004-harness-evals-safety/tasks.md:665, against :604 and :638
**Issue**: The note and the `_Boundary:_` lines of task group 14 and task 14.5 disagree, so a boundary check against those lines reports `model-tier.ts` as a violation.
**Evidence**: Line 665: 「出荷後に学習者の指示で境界に加え、分類と回答のスパンを付けた」. Line 638 lists `ai-core/workflows/evaluator-optimizer.ts`, `ai-core/helpdesk/helpdesk.ts` and the other four workflow files, but not `ai-core/workflows/model-tier.ts`. The follow-up list in `pdca/do.md:48-49` also still shows both findings as open.
**Confidence**: high
**Proof**: By `grep` for `model-tier` in `tasks.md`: line 665 is the only hit.
**Fix**: Add `ai-core/workflows/model-tier.ts` to the two `_Boundary:_` lines, and record in `do.md` that the two follow-ups are fixed.

## Outside this diff

### [LOW] Two abort rules of `routeByDifficulty` are not tested
**Location**: packages/ai-core/src/workflows/model-tier.ts:115, :122
**Issue**: Removing the abort check between the classification and the answer, or passing no signal to `run`, breaks no test. The code is right and both rules are older than the fix, which only moved the `run` call into a span.
**Evidence**: `model-tier.test.ts` checks the signal only for the classifier, and an abort only before the start. `routing.test.ts` has both checks for `route`.
**Confidence**: high
**Proof**: Mutations `params.run(params.input, model, undefined)` and the removal of the second `signal?.throwIfAborted()`: 210 of 210 tests in `src/workflows` and `span.test.ts` pass each time.
**Fix**: Add the two cases from `routing.test.ts` (the signal reaches `run`; no answer after an abort during the classification).

## Verdict

APPROVE_WITH_NOTES

Both earlier findings are closed, and I found no defect in the changed code. The two LOW findings are a missing test and a record that contradicts itself.

## Hallucination Signal

forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW: no test holds the one-shot sandbox to root-owned inputs | stands, fixed | New test in `provider.test.ts`; giving the files an owner fails it. |
| LOW: the boundary lines do not list `model-tier.ts` | stands, fixed | Both `_Boundary:_` lines name it. |
| LOW (outside): two abort rules of `routeByDifficulty` have no test | follow-up | Older than the fix; the code is right. |

Verdict after adjudication: APPROVE_WITH_NOTES.
