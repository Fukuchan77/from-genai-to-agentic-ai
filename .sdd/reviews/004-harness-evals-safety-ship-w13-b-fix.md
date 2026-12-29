HEAD: 9e998a65935c1b244087f571e30c612052e3d9b2 (plus the uncommitted fix)
codex unavailable: provider HTTP 525. This is the fallback review by a Claude subagent, so it is a same-family review.

Scope: only the uncommitted diff `fix-17.10.patch` (`run-harness.ts`, `run-harness.test.ts`, `plan.md`), as the re-review of the two HIGH findings in `004-harness-evals-safety-ship-w13-b.md`. The working tree equals the patch.

What was run:

- `src/harness/run-harness.test.ts` in `mock` mode, coverage off: 84 passed, 0 skipped. The whole gate was not run.
- Probes that drive the real `runHarness` on real Docker with `agentic-ai-harness:local` (git 2.47.3, Node 26.15.0). They are in `/private/tmp/claude-501/s/871088491880/scratchpad/review-17.10/`: `r2.probe.ts`, `r3.probe.ts`, logs `r2.log`, `r3.log`. "Learner" below means a plain `git clone` of the exported bundle in a new container, followed by `node --test` there.
- Four of the same probes against the code before the fix (`old.log`), to tell new behavior from old.
- 16 mutations of the new code on the scratch copy (`mutate2.mjs`). No container of the harness image was left.

## Are the two HIGH findings closed?

| Finding | Closed? | Reason |
|---------|---------|--------|
| 1. The final commit is never checked, so an altered test or log can be exported silently | **Yes** | The original attacks (clean filter, index, lock, skip-worktree, `tests` as a link, background rewriting) now end with the host's bytes at `HEAD`, or with the file in `unrecorded` and its feature reset. `core.attributesFile`, sparse checkout and an orphan or detached `HEAD` do too. One gap remains, only against a deliberately hostile leftover process (MEDIUM below). |
| 2. `all-passed` is decided on the working tree, while the export can lack the implementation | **Partly** | The reported cases (failing hook, stale lock, `.gitignore` with `src/`) are closed. The clone is checked below `/work`, so code can still reach files that are not in the export, and the report is again `all-passed` with no `unrecorded` and no event (HIGH below). |

## The other questions

| Question | Answer |
|----------|--------|
| Other branch, detached `HEAD`, orphan branch, nested repository | Correct: a plain clone of the bundle passes both tests in all four. A nested repository in `src/` was committed as files, not as a submodule. |
| Dirty clone directory | Removed before each clone. If it cannot be removed, the run rejects (MEDIUM below). |
| False regressions | Yes, in two cases (MEDIUM and LOW below). |
| Does the loop end? | Yes. Each round either starts one of the limited sessions, returns, or resets at least one passing feature. |
| Abort and close | I aborted at each of the 38 port calls from the first `git bundle` to the end, in a run with two final checks: always `aborted`, 0 files, `close` once. |
| `GIT_ATTR_SOURCE` with the empty tree | Valid in git 2.47.3: the first commit, later commits and the clone work without the object in the repository. |
| Workspace lifetime | Enough. With at most 50 features the final rounds need at most 1,275 verifications, and the budget holds 100 per session plus the Initializer's runs. The bundles and clones come out of the 10-minute margin. By calculation, not run. |
| Was dropping the "very last verification" test justified? | Yes for its main claim: the bytes are read before the last verification, so what that run rewrites cannot reach the export. It was also the only test of the tampering entry written before a bundle (LOW below). |
| Were existing tests weakened? | No other one. The changed "restores before each run" test now reads and tampers in the directory the test runs in, which is right. |

## Critique

### [HIGH] The clone is checked below `/work`, so a feature can pass with files the export does not hold
**Location**: packages/ai-core/src/harness/run-harness.ts:62 (`CHECK_DIRECTORY`), :413 (`verifyBundled`)
**Issue**: The original work directory stays in place while the clone is tested. Absolute paths, links to `/work/...` and Node's lookup of `node_modules` in parent directories all reach files that were never committed.
**Evidence**: `const CHECK_DIRECTORY = `${WORKSPACE_ROOT}/.git/harness-check`;`. The new plan text says a feature whose implementation is not in the commit is found by the clone.
**Confidence**: high
**Proof**: Ran on Docker. Every case reported `all-passed`, 2 of 2, no `unrecorded`, no `final-regression`:

| Worker's work | Learner's clone |
|---------------|-----------------|
| `src` is a link to `/work/home/src`, `home/` ignored | Both tests fail; the export has no implementation at all |
| `node_modules/calc` written by hand, `node_modules/` ignored | `sub` fails: `Cannot find package 'calc'` |
| `import ... from "/work/lib/s.mjs"`, `lib/` ignored | `sub` fails |
| The same import with `lib/` committed | `sub` fails: the path exists only in the container |
| Reads `/work/data/n.json`, `data/` ignored | `sub` fails: ENOENT |

The Worker's prompt names `/work` as the work directory, so an absolute path is an ordinary mistake, not only an attack.
**Fix**: Test the clone where the work directory cannot be reached. The clean way is a second workspace from `provider.create`: write the exported bytes there, clone them to a path that is not the original one, and verify. It would also close the leftover-process, `.git` path and read-only-directory findings below. It costs a second container and a change in the test doubles, and `writeFile` takes 32 MiB while an export may have 64 MiB, so it is a design decision for the user. A smaller way is to move the contents of `/work` aside during the check and clone to a plain directory such as `/work/check`.

### [MEDIUM] Two states of the workspace now end the run with an error and lose the export
**Location**: packages/ai-core/src/harness/run-harness.ts:385-392, :413
**Issue**: The check rejects instead of giving a verdict when the clone has no `tests/` directory, or when the previous clone cannot be deleted. All finished sessions are lost with the container.
**Evidence**: `verifyFeature` restores the test into the clone first, and `writeFile` cannot write into a missing directory. The result of `rm -rf` is not checked, and `git clone` then refuses the directory.
**Confidence**: high
**Proof**: Ran on Docker, before and after the fix.
- `git rm --cached tests` plus `tests/` in `.gitignore`: `commit-failed`, then `VerificationScriptError`, no export. The old code exported a bundle. The same error came from `core.worktree` in the repository's settings.
- A feature that creates a directory with mode 0555 and a file in it, together with a regression of another feature: the second check fails with `ワークスペースで書き出すファイルを確認できませんでした。`, no export. The old code exported.
**Fix**: Reset a feature whose test is in `unrecorded` without running it, or create `tests/` in the clone first. Add the host's files with `git add -f`, so an ignore rule cannot keep them out. Use a new directory name for each check.

### [MEDIUM] Honest code fails in the clone because its path contains `.git`
**Location**: packages/ai-core/src/harness/run-harness.ts:62
**Issue**: Code that skips or refuses paths with `.git` or a dot segment (a file server, a file walker, a search tool) works in `/work` and for the learner, but not in `/work/.git/harness-check`.
**Evidence**: The clone's location quoted above; the test process runs with that directory as `cwd`.
**Confidence**: high for the behavior, medium for how often it happens
**Proof**: Ran on Docker with a module that refuses to work when a segment of its own path starts with a dot: `max-sessions`, 1 of 2, after two wasted sessions. Both tests pass in the learner's clone, and the old code reported `all-passed`.
**Fix**: Clone to a path without a dot segment. Either fix of the HIGH finding does this.

### [MEDIUM] The Worker is not told why the feature was reset, so the remaining sessions repeat the same result
**Location**: packages/ai-core/src/harness/run-harness.ts:418
**Issue**: The log says only that the feature regressed. The next session finds that its test passes in `/work`, marks it again, and the next check resets it again.
**Evidence**: `progressLog.recordRegression(feature.id);` writes `- Regression: sub (passes reset to false)`. The log is the only thing a later session learns from.
**Confidence**: high for the missing information, medium for the effect on a real model
**Proof**: Ran on Docker with scripted models. The `.git` path and CRLF probes logged `Completed sub` and `Regression: sub` three times in a row and used all four sessions. A scripted model cannot react, so this shows the information given, not what a real model would do with it.
**Fix**: Add a fixed line through `recordNextCandidates`, for example that the test of this feature fails in a fresh clone of the commit, and that uncommitted or ignored files and paths outside the repository are the usual causes.

### [MEDIUM] A process left running can add missing files to the clone, and the clone is not made from the exported bytes
**Location**: packages/ai-core/src/harness/run-harness.ts:382-388
**Issue**: Processes started by `runCommand` survive into the check. They can write into the clone, or replace the bundle file after its bytes were read and before it is cloned.
**Evidence**: `const bytes = await session.exportFile(source);` is followed by `git clone` of `source`, a file the harness user can write. The plan says `書き出すのは検証した bundle そのもの`.
**Confidence**: high for the clone; medium for the replaced bundle, which I only read
**Proof**: Ran on Docker, four times out of four: `src/sub.mjs` is ignored and a background loop copies it into the clone. The result is `all-passed` with no `unrecorded`, and `sub` fails for the learner. This needs a Worker that targets the check on purpose.
**Fix**: A second workspace closes it. Otherwise stop the user's other processes before the final phase, and compare the bundle's hash after the clone.

### [LOW] Without attributes the clone differs from the learner's checkout
**Location**: packages/ai-core/src/harness/run-harness.ts:59, :388
**Issue**: `GIT_ATTR_SOURCE` is also set for the clone, so a committed `.gitattributes` is ignored there but applies when the learner clones.
**Evidence**: `GIT_ENV` is passed to `git clone`. A filter needs a setting that a new clone does not have, so the variable protects little there.
**Confidence**: high
**Proof**: Ran on Docker with `*.csv text eol=crlf` and code that expects CRLF: reset three times, `max-sessions`. Both tests pass for the learner, and the old code reported `all-passed`.
**Fix**: Leave `GIT_ATTR_SOURCE` out of the clone's environment, and compare the host's files with the committed blobs instead of the checked-out files.

### [LOW] Any read error counts as an altered file
**Location**: packages/ai-core/src/harness/run-harness.ts:351
**Issue**: `.catch(() => undefined)` treats a Docker error or an expired workspace like a missing file, so a good feature is reset or a correct file is listed in `unrecorded`.
**Evidence**: `worker.ts` separates the two cases with `isBadFile` and rethrows the rest.
**Confidence**: high
**Proof**: Ran on Docker with one injected read failure: `final-regression` for a correct feature and one more session. An abort is not affected.
**Fix**: Catch only errors about the file itself, by the rule in `worker.ts`.

### [LOW] Two new plan sentences say more than the code does
**Location**: specs/004-harness-evals-safety/plan.md:736-737
**Issue**: Line 736 promises that a missing implementation is found and that the exported bundle is the verified one; the HIGH and the leftover-process finding show exceptions. Line 737 says the commit uses no attributes, but `core.attributesFile` in the repository's own settings still applies.
**Evidence**: `グローバル設定、属性、残ったインデックスとロックを使わずにコミットし`. Only `.git/info/attributes` is removed, and `GIT_ATTR_SOURCE` replaces only the files in the tree.
**Confidence**: high
**Proof**: Ran on Docker: a filter set through `core.attributesFile` put `// weakened` at `HEAD`. It was reported correctly (`unrecorded: ["tests/add.test.mjs"]`, the feature reset), so only the sentence is wrong.
**Fix**: Add `-c core.attributesFile=/dev/null` to the harness's git calls, and correct line 736 together with the HIGH finding.

### [LOW] Some new behavior has no test that fails without it, and the `cloning` helper is looser than git
**Location**: packages/ai-core/src/harness/run-harness.test.ts:200-240
**Issue**: These mutants leave all 84 tests green: the clone without `GIT_ENV`; no tampering entry before a bundle; no rewriting of `feature_list.json` before the commit; no abort check before the export is written. In the helper, the verdict of a test run comes from the `bundled` map and not from the files in the clone directory, and neither `rm .git/index` nor `git reset` changes its index.
**Evidence**: `works(bundled.get(...))` at line 220. The helper cannot show the HIGH finding, because it has no notion of a path outside the clone.
**Confidence**: high
**Proof**: Ran (`mutate2.mjs`: M7, M11, M12, M14). M13 also survives, but is probably equivalent. The central claims are tested: verifying in `/work`, ignoring an altered test, not checking the last bundle and exporting the stale bundle each fail at least one test. No always-true assertion was found.
**Fix**: Decide the verdict from the files in the clone directory, add a test for the tampering entry, and add a container test of `runHarness` that clones the exported bundle and runs its tests.

## Verdict
REQUEST_CHANGES

The first HIGH is closed. The second is closed for the cases that were reported, but `all-passed` can still be returned for an export whose tests fail, with no trace, and an ordinary absolute path is enough to cause it.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| HIGH: the clone below `/work` reaches files outside the export | stands, fixed | Reproduced with `adj2.probe.ts`; after the fix the same probe gives `max-sessions`, 1 of 2. The user chose the second container. |
| MEDIUM (4) | fixed | Same change; the Docker probes `r2`, `r3` now give the learner's result. The reason of a reset is in the progress log. |
| LOW (4) | two fixed, two partly | See the table in `-b-fix-r2.md`. |

Verdict after adjudication: closed by the second round.
