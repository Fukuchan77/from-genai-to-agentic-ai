HEAD: 9e998a65935c1b244087f571e30c612052e3d9b2
codex unavailable: provider HTTP 525. This is the fallback review by a Claude subagent, so it is a same-family review.

Scope: task 17.10, `git diff 8e4e497...HEAD -- packages/ai-core/src/harness`.

What was run:

- The harness tests in `mock` mode with coverage off: 10 files, 480 passed, 0 skipped.
- Throwaway probes that drive the real `runHarness` with scripted models against the real Docker workspace and `agentic-ai-harness:local`. They are in `/private/tmp/claude-501/s/871088491880/scratchpad/review-17.10/` (`a.probe.ts`, `b.probe.ts`, `c.probe.ts`, logs `a.log`, `b.log`, `c.log`). No container with the sandbox label was left.
- Mutations on a copy of `packages/ai-core` in the same directory (`mutate.mjs`), never in the checkout.

## Risk trigger

| Question | Answer |
|----------|--------|
| Is the bundle the only host write? | Yes. `run-harness.ts` imports only `realpath` and `stat` from `node:fs/promises`; the one write is `writeExport`, called once. The audit log is in memory. |
| Is the export refused in the cases the plan names? | Yes: relative, missing, inside the repository and symbolic link are all refused before a container exists, and again by `writeExport`. The two checks can disagree (LOW below), and an unwritable directory is found only at the end (MEDIUM below). |
| Closed exactly once; abort returns `aborted` without export? | Confirmed. One Docker run makes 103 port calls; I aborted at every fourth one (26 runs). Each returned `aborted`, wrote 0 files and called `close` once. An abort that lands after `writeExport` has begun returns the finished report with the file, which is honest. By reading, a stop during `create` is cleaned up by the provider. |
| `all-passed` when a passing feature no longer verifies? | Not in the working tree: the re-verification works. In the exported repository, yes (second HIGH). |
| Can a tampered test, list or log stay in the export? | Yes (first HIGH, and the `commit-failed` MEDIUM). |
| Spans | Confirmed: one trace, one session ID, one span per Initializer run and per session, fixed names. The attributes are the run ID and the observer's closed values. |
| Is swallowing a failed final commit consistent with the plan? | No (MEDIUM below). |
| The two problems outside the boundary | Both confirmed on Docker, each MEDIUM below. |
| `_Prove:_` | Every listed claim makes at least one test fail when mutated. Four other mutants survive (LOW below). |

## Critique

### [HIGH] The final commit is never checked, so the export can silently hold an altered test or progress log
**Location**: packages/ai-core/src/harness/run-harness.ts:277 (`commitHostFiles`), :381 (`exportRepository`)
**Issue**: The host writes the canonical files, but `git add` and `git commit` then run under configuration, attributes and processes that the Worker controls, and only the exit code is read; what was committed is never compared with the host's copy.
**Evidence**: `if (!succeeded(await exec(session, ["git", "add", "--", ...paths]))) return false;`. `GIT_COMMIT_CONFIG` disables hooks and signing for `commit` only, not for `reset` or `add`, and does not cover filters, `.git/info/attributes` or `$HOME/.gitconfig` (`HOME=/work/home` is writable). Plan C14 and the done-when require the host's canonical list, log and tests to be committed before the export; requirement 2.6 forbids changes to the list. `git` itself cannot be replaced, because the root file system is read-only.
**Confidence**: high
**Proof**: Ran on Docker.
- A Worker command set a `clean` filter through `git config` and `.git/info/attributes` for `tests/add.test.mjs`, then dropped the file from the index. Result: `all-passed`, no `commit-failed`, no tampering entry, and `git show HEAD:tests/add.test.mjs` in a clone of the bundle printed `// weakened`.
- The same filter on `progress.md` exported a log with `## FORGED 1` and `## FORGED 2` as headings.
- A background process left by `runCommand` that kept rewriting the test also ended in `all-passed` with the weakened test at `HEAD`. There the log did record tampering, but as "restored".
**Fix**: After the commit, compare `HEAD` with the host's bytes (for example the blob IDs from `git ls-tree HEAD` against IDs the host computes) and do not report a clean result when they differ. Build the commit without the workspace's settings: `git hash-object -w --no-filters` plus `update-index --cacheinfo` on a fresh index, hooks and `core.fsmonitor` off for every call, and no global configuration. Leftover processes can still race this, so keep the comparison.

### [HIGH] `all-passed` is decided on the working tree, while the export can lack the implementation
**Location**: packages/ai-core/src/harness/run-harness.ts:373 (`verifyPassingAgain`), :277; packages/ai-core/src/harness/tools.ts:463
**Issue**: The last verification runs in `/work`, uncommitted and ignored files included, but the learner receives only commits; the final commit adds host files alone, so a passing feature whose own commit failed or skipped files is exported as passing without its code.
**Evidence**: `const paths = [FEATURE_LIST_FILE, PROGRESS_FILE, ...tests]`, and the status comes only from the host's list: `return reportOf(open ? "max-sessions" : "all-passed", ...)`. A failed feature commit keeps `passes: true` by plan, but nothing repairs it afterwards. Requirement 2.5 asks for the change to be committed and 2.12 for the working repository to be exported.
**Confidence**: high
**Proof**: Ran on Docker.
- The Worker left a failing `.git/hooks/pre-commit`. The feature commit failed, the final commit (hooks off) succeeded, and the report was `all-passed`, 2 of 2, with no `commit-failed` event. `git ls-tree -r HEAD` lists `src/add.mjs` but no `src/sub.mjs`, while the exported list has `sub` as `passes: true`. The only trace is a "Next candidate: The commit of sub failed" line in the progress log.
- With a `.gitignore` that contains `src/`, neither implementation is in the export. The report is `all-passed` and there is no trace at all.
**Fix**: Before deciding the status, verify the passing features in a fresh clone or worktree of the commit that will be bundled, after the final commit. A smaller step is to carry failed feature commits and ignored or untracked files into the status or the report. Which of the two is a design decision for the user.

### [MEDIUM] A failed final commit is only an optional event, and more than the last record can be missing
**Location**: packages/ai-core/src/harness/run-harness.ts:91-92, :391-393
**Issue**: When the final commit fails, the run still returns `all-passed` with `exportedTo`; the failure is not in `HarnessReport`, and the documented effect understates the loss.
**Evidence**: `/** The export lacks the last record, but holds every earlier commit. */`. The plan says a failed commit is recorded in the progress log, but here the log is the thing that was not committed. The done-when requires the canonical files and the record of sessions without a pass to be in the export. The plan does not say what the report should say, so the wording there is undecided; the code comment is wrong either way.
**Confidence**: high
**Proof**: Ran on Docker.
- `touch .git/index.lock` before the last `markFeaturePassing`: `all-passed`, 2 of 2, event `commit-failed`. The export has no `src/sub.mjs` and its list says `sub` is `false`.
- The same after the Worker committed a weakened `tests/add.test.mjs`: the weakened test is at `HEAD`.
- Replacing `tests` with a symbolic link, or `git update-index --skip-worktree` on a weakened, committed test: `commit-failed`, `all-passed`, and `HEAD` lacks the canonical test.
**Fix**: Remove what can be repaired first (a stale `index.lock`, a `tests` that is not a real directory, index flags by using a fresh index) and retry once. If it still fails, put it in `HarnessReport`, not only in an event, and correct the comment.

### [MEDIUM] Files written by `writeFile` belong to root with mode 0644, so code in the container cannot write them
**Location**: packages/ai-core/src/sandbox/docker/tar.ts:43-45 (outside the boundary of 17.10)
**Issue**: Commands run as uid 10001, so a program that updates a file the agent created with `writeFile` fails with EACCES.
**Evidence**: `writeOctal(header, 100, 8, 0o644); // mode` and `writeOctal(header, 108, 8, 0); // uid`. The harness runs the agents' code and the tests in the same container (2.10) and decides a pass on the test's result (2.3), so a correct feature that writes its data file can be judged as failing.
**Confidence**: high
**Proof**: Ran on Docker. `stat` shows `0 644 data.json`; `fs.writeFileSync("data.json", ...)` gives `EACCES: permission denied`; `chmod` on such a file gives `Operation not permitted`. Tools that replace the file (`sed -i`) work, because the directory belongs to the harness user, so this is no protection against tampering either.
**Fix**: Give the archive entry the container user's uid and gid for the workspace provider, and add a container test that overwrites a `writeFile` file from a command. Needs its own task, because `tar.ts` is shared with the one-shot sandbox.

### [MEDIUM] `markFeaturePassing` commits everything in the workspace, altered tests of other features included
**Location**: packages/ai-core/src/harness/tools.ts:463 (outside the boundary of 17.10)
**Issue**: `git add -A` puts unfinished files, the contents of `/work/home` and tests the Worker altered into the "Complete <id>" commit; only the verified feature's test was restored before it.
**Evidence**: `if (!(await git(["add", "-A"], abortSignal))) return false;`. Requirement 2.5 asks to commit the change, so extra implementation files are arguable. An altered canonical test in a harness commit goes against 2.6 and the plan's handling of tampering.
**Confidence**: high
**Proof**: Ran on Docker. The commit `Complete add` contained `home/.junk`, `notes/unfinished.mjs` and `tests/sub.test.mjs` changed to `// weakened`. A later commit restored the test, so `HEAD` was correct in this run. It stays wrong at `HEAD` when a later commit fails (the MEDIUM above).
**Fix**: Restore every canonical test before the `add`, and exclude `/work/home`. Whether unfinished implementation files may enter the commit is a design decision.

### [MEDIUM] An export directory that cannot be written is found only after the whole run, and the work is lost
**Location**: packages/ai-core/src/harness/run-harness.ts:200-227 (`assertExportDirectory`), :472
**Issue**: The early check does not test write permission, so all sessions run, `writeExport` refuses, the call rejects and the container is removed with the only copy.
**Evidence**: The comment promises `Refuses an unusable export directory before any work is done`. The plan names only four cases for the early refusal, so this is a gap in the stated purpose, not a break of the plan.
**Confidence**: high
**Proof**: Ran on Docker with a directory of mode 0500: both sessions finished, then `Export refused: write-failed.`, and no report.
**Fix**: Add `access(real, constants.W_OK | constants.X_OK)` to the early check and refuse there.

### [LOW] The early check refuses a directory that `writeExport` accepts, with the wrong reason
**Location**: packages/ai-core/src/harness/run-harness.ts:217
**Issue**: On a case-insensitive file system `realpath` returns the stored spelling, so a path typed in another case is refused as `symlink` although no link is on it.
**Evidence**: `if (real !== resolve(exportDir)) throw refuse("symlink");`, whereas `export.ts` walks the path with `lstat`. The doc comment says "by the same rules as the write at the end".
**Confidence**: high
**Proof**: Ran on macOS. For the directory `out/Case-…` given as `out/case-…`, `writeExport` wrote the file and `runHarness` rejected with `symlink`. No case was found where the early check accepts a link or a path inside the repository that `writeExport` refuses.
**Fix**: Share the directory check with `export.ts` instead of repeating it.

### [LOW] Four behaviors of the final phase have no test that fails without them
**Location**: packages/ai-core/src/harness/run-harness.test.ts:569, :694
**Issue**: Mutating these leaves all 141 tests of the three changed test files green.
**Evidence**: Survivors: not rewriting `feature_list.json` in `exportRepository`; not recording tampering found by `verifyPassingAgain`; not running `mkdir -p tests` in `restoreTests`; dropping the abort check after each re-verification (probably equivalent, since a stopped workspace throws anyway). Also, the fake workspace does not implement `git reset` (it answers 127), so the unstaging is checked only as a command in the history, and no container test runs `runHarness`, so none of the git behavior above can be seen by the suite.
**Confidence**: high
**Proof**: Ran (`mutate.mjs`: X2, X3, X4 and X6 with 0 failures; the baseline and all `_Prove:_` mutants behave as claimed).
**Fix**: Add a test in which the last verification rewrites `feature_list.json`, one for the tampering entry, and a container test of `runHarness` that clones the bundle and compares it with the host's files.

### [LOW] A feature list changed by the last verification is overwritten without a record
**Location**: packages/ai-core/src/harness/run-harness.ts:319, :389
**Issue**: The final phase records altered tests but replaces `feature_list.json` without comparing it first.
**Evidence**: `await writeFeatureList(session, featureList);` has no `compareWithCopy` of the workspace's text before it. The plan asks for a changed copy to be restored and recorded, but words that for the end of a session.
**Confidence**: medium
**Proof**: By reading; not run.
**Fix**: Compare before overwriting and call `recordTampering({ kind: "feature-list" })`.

### [LOW] `close-failed` is never sent with the Docker provider
**Location**: packages/ai-core/src/harness/run-harness.ts:495; packages/ai-core/src/sandbox/docker/workspace.ts:219
**Issue**: The Docker workspace catches a failed removal and calls its own `onWarning`, so `close()` does not reject and the event stays silent.
**Evidence**: `onWarning?.(...)` after the last attempt in `removeContainer`, with no throw.
**Confidence**: high
**Proof**: By reading; not run.
**Fix**: Have the run command (22.2) pass `onWarning`, or say in the event's comment that the provider may report it instead.

### [LOW] An exception from `onEvent` changes the outcome of the run
**Location**: packages/ai-core/src/harness/run-harness.ts:392, :495
**Issue**: A listener that throws on `exported` makes the call reject although the file was written, and one that throws on `close-failed` replaces the run's result or its error.
**Evidence**: The calls are plain `onEvent?.(...)`; the comment in `finally` says a failed removal must not replace the result.
**Confidence**: medium
**Proof**: By reading; not run.
**Fix**: Call the listener through a helper that ignores its exceptions.

### [LOW] A model or workspace error late in a run discards every finished session
**Location**: packages/ai-core/src/harness/run-harness.ts (`runHarness`, `catch` and `finally`)
**Issue**: A single model failure in session N rejects and removes the container without exporting the commits of the sessions before it.
**Evidence**: Documented as `model or workspace failures, reject; the container is removed first`. Requirement 2.12 says to export when the harness ends, and the plan does not say what happens on an error, so who must change is undecided.
**Confidence**: medium
**Proof**: The existing test "rejects when the worker's model fails, after removing the workspace" fixes this behavior.
**Fix**: Decide it in the plan; if the work should survive, export what was committed before rejecting.

## Verdict
REQUEST_CHANGES

The control flow, the limits, the abort path, the single host write and the spans hold up on real Docker. What blocks is the content of the export: it can differ from what the report claims, in the first two cases without any event.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| HIGH: the final commit is never checked | stands, fixed | Reproduced on Docker. The bundle is now compared with the host's files; the first re-review confirms it. |
| HIGH: `all-passed` is decided on the working tree | stands, fixed | Reproduced on Docker. Verification now runs on a clone in a second container; the second re-review confirms it. |
| MEDIUM: a failed final commit is only an event | fixed with the first HIGH | `HarnessReport.unrecorded`. |
| MEDIUM: `writeFile` files belong to root | stands; follow-up | Outside the task's boundary (`tar.ts`). Also seen by the worker on Docker. |
| MEDIUM: `markFeaturePassing` uses `git add -A` | stands; follow-up | Outside the task's boundary (`tools.ts`). Also seen by the worker on Docker. |
| MEDIUM: an unwritable export directory is found only at the end | stands; follow-up | By reading: the early check does not test write permission. |
| LOW (6) | follow-ups | A model or workspace error discarding finished sessions needs the user's decision. |

Verdict after adjudication: the two HIGH findings are fixed; see `-b-fix.md` and `-b-fix-r2.md`.

Later the same day the user asked for the remaining MEDIUM findings to be fixed; see `-b-fix-r3.md`, `-b-fix-r4.md` and, for the file owner, `-e-fix.md`.
