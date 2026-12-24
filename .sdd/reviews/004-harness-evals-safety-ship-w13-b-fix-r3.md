HEAD: d3ee73a4fa9af6e9813a5b5a916fcfbb8e7f0cf9 (plus the uncommitted fix)
codex unavailable: provider error. This is the fallback review by a Claude subagent, so it is a same-family review.

Scope: only the uncommitted changes to `packages/ai-core/src/harness/{run-harness,tools}.ts` and their tests, `packages/ai-core/src/sandbox/fake-workspace.ts` and its test, and the matching sentences of `specs/004-harness-evals-safety/plan.md`. `sandbox/docker/*` and `workflows/model-tier.ts` belong to another reviewer.

What was run (copies and logs in `/private/tmp/claude-501/s/989839565828/scratchpad/review-harness/`; nothing in the checkout was changed, and the gate was not run):

- `src/harness` and `src/sandbox/fake-workspace.test.ts` in `mock` mode, coverage off, in a copy: 589 passed, 3 failed. All three failures are "refuses the ... repository" tests, and the copy has no `.git`.
- 8 new mutations (`mk.py`, `mut.log`). I also read the author's `mut.log`; I did not rerun those mutations.
- `runHarness` with scripted models on real Docker, 6 scenarios. Each ran on the fix (`c-docker`) and on a copy where `run-harness.ts` and `tools.ts` are the versions at HEAD (`c-old`). Each exported bundle of the four `*-v.log` scenarios was cloned and read.
- 50 test restores, and 50 clones of a 20 MB bundle, on real Docker (`docker1.log`).
- `git reset -q -- home` with the image's git 2.47.3 in 8 repository states (`gitreal.sh`).
- No container of the harness image was left.

## Are the earlier findings closed?

| Finding | State | Evidence |
|---------|-------|----------|
| 1. All features were verified in one clone (`-b-fix-r2.md`) | **Closed**, within the stated limit | On Docker, `sub` imports a file that only `add`'s run creates. The old code reports `all-passed`; the fix resets `sub` and reports `max-sessions`. The honest variant stays `all-passed`. All clones are made and hashed before the first `node`. Sending every feature to `clones[0]` fails a test (author's log). |
| 2. An unwritable export directory was found only after the run (`-b.md`) | **Closed** | `access` runs before `provider.create`. The test covers modes 0500 and 0600 and checks that no container was created. Dropping either flag fails a test (author's log). |
| 3. `markFeaturePassing` committed altered tests and `/work/home` (`-b.md`) | **Closed for the reported case**, with a new defect | On Docker the old commit `Complete add` holds `home/.junk` and the weakened `tests/sub.test.mjs`; the new one holds neither, and the log records the tampering. Moving the restore after the `add`, or writing the log before the restore, fails a test. A test hidden by an index flag still gets in (LOW below). Leaving out all of `home/` also drops real work (MEDIUM below). |

## Did the fix introduce a defect?

| Question | Answer |
|----------|--------|
| Timeouts and the 60 s margin | Enough in practice: restoring 50 tests took 91 ms on Docker. The comment's arithmetic is not right (LOW below). |
| Abort during the commit | No new problem found, by reading. A failure after the abort is rethrown. `restoreAll` does not look at the signal, but it writes only the host's own bytes. |
| A failure in `restoreAll` | By reading: the commit is skipped, and the failure is logged as a failed commit. The tampering entries already found (`error.restored`) are not logged. The worker's own restore after the session would normally fail too and reject the run, as before. A test replaced by an empty directory is restored correctly on Docker. |
| Duplicate or missing tampering records | None found. One change gives one entry; the restore after the session finds nothing left to record. |
| 50 features, container lifetime | 50 clones of a 20 MB bundle took 18.5 s. The check container's lifetime counts 60 s for each clone. |
| Disk use | Grows with features times size (LOW below). |
| The fake's `git reset` | Same result as real git for an unborn `HEAD`, a missing path, an ignored `home`, and a `home` already in `HEAD`. |

## Critique

### [MEDIUM] A feature implemented under a root-level `home/` directory is never committed, although it was before the fix
**Location**: packages/ai-core/src/harness/tools.ts:477-479
**Issue**: `git reset -q -- home` removes everything below `/work/home` from the commit. That path is also an ordinary place for project files, and nobody tells the Worker that it is reserved.
**Evidence**: `if (!(await git(["reset", "-q", "--", HOME_DIR], abortSignal))) return false;`. `writeRefusal` allows `home/...`, and neither `WORKER_PROMPT` nor the tool descriptions mention it. The tool still answers `committed: true`. Requirement 2.5 asks to commit the change, and 2.12 to export the repository.
**Confidence**: high for the behavior; medium for how often a project has a root `home/` directory (a page or module named "home" is plausible)
**Proof**: Ran on Docker (`p1.container.test.ts`): `sub` is implemented correctly in `home/page.mjs`. The code at HEAD gives `all-passed`, 2 of 2, with the file in the export. The fix gives `max-sessions`, 1 of 2, and the file is missing from the export. The log tells the next session to "Commit every file it needs", but `markFeaturePassing` leaves the file out each time, so a session that follows the normal steps fails again.
**Fix**: The smallest edit is to refuse `home/` in `writeRefusal` for both roles, with a reason that names another place, and to say so in the `writeFile` description. A file made by a command would still be lost, so also add the limit to the plan sentence. Moving `HOME` to a name no project uses (for example `/work/.home`) removes the clash, but touches `sandbox/docker/workspace.ts`.

### [LOW] An altered test hidden by an index flag still enters the feature's commit
**Location**: packages/ai-core/src/harness/tools.ts:471-477
**Issue**: The restore changes the working file, but `git add -A` skips a file marked `skip-worktree`, so the weakened version that was staged is committed.
**Evidence**: The final commit deletes `.git/index` first for this reason (`commitHostFiles`); the feature commit does not.
**Confidence**: high
**Proof**: Ran on Docker (`p5`). The Worker staged a weakened `tests/sub.test.mjs` and set the flag. `Complete add` and `Complete sub` both hold `weakened`. The final commit repairs it, the log records the tampering, and the exported `HEAD` is correct, so only the history is affected. The code at HEAD does the same.
**Fix**: Remove `.git/index` and run `git reset -q` before the `add`, as `commitHostFiles` does, or state the limit in the plan.

### [LOW] The clones need up to twice the bundle's size for each feature, and a full disk loses the run
**Location**: packages/ai-core/src/harness/run-harness.ts:437-443, :467
**Issue**: Every clone has its own objects and its own checkout, in a volume without a size limit. A clone that fails rejects the run, and nothing is exported.
**Evidence**: `if (!succeeded(await exec(session, command, BUNDLE_TIMEOUT_MS))) throw workspaceFailure(...)`. The plan states the error, but not the disk need.
**Confidence**: high for the size, low for reaching the limit in the course's small projects
**Proof**: Ran on Docker: 50 clones of a 20 MB bundle of random data used 2,081 MB. At the 64 MiB export limit that is roughly 6.5 GB (calculated, not run). The full-disk case was not run.
**Fix**: Clone the bundle once and make the others from that clone with `git clone --local`, which hard-links the objects, or note the disk need in the plan.

### [LOW] The comment on the tool margin gives a bound that the code does not have
**Location**: packages/ai-core/src/harness/tools.ts:34-38
**Issue**: "10 s each at most" holds for neither kind of call.
**Evidence**: A command may take its 10 s limit plus `KILL_GRACE_SECONDS` and `HARD_GRACE_MS` before the host stops waiting. File calls go through the engine's 30 s request limit, and 50 features need 100 of them. The tests compare the runtime with the constant only, so setting it back to 30,000 leaves them green.
**Confidence**: high for the comment; low that the margin is ever too short (91 ms measured)
**Proof**: Mutation `margin-30` survives; the bounds are by reading.
**Fix**: Say what the number is: room for four commands at their limit plus about 20 s for the file calls, not a guaranteed bound.

### [LOW] Four parts of the change have no test that fails without them
**Location**: packages/ai-core/src/harness/tools.test.ts:1000, packages/ai-core/src/sandbox/fake-workspace.test.ts:585, packages/ai-core/src/harness/run-harness.ts:277
**Issue**: Some tests check less than their names say.
**Evidence**:
- "unstages a path with reset, back to what the last commit holds" stays green when the fake does not put the `HEAD` entries back, because the fake's commit does not list deletions.
- "puts the tests back when a command removed their directory" removes nothing. It checks only that `mkdir` runs between the verification and the `add`.
- Ignoring the result of `git reset` in `commit` survives.
- Leaving the clone time out of `checkLifetimeMs` survives.
**Confidence**: high
**Proof**: Ran: mutants `fake-reset-no-head`, `reset-result-ignored` and `life-no-clones` survive. The second point is by reading. `hash-last-clone` also survives, but it is equivalent.
**Fix**: In the fake's test, stage a third version of `home/kept` and commit again, or check the index directly. Add a case where `git reset` fails and expect `committed: false`. The lifetime needs no test if it is accepted as a backstop.

## Do the comments and plan sentences match the code?

Yes, except for the margin comment (LOW above). The clone sentence (line 739), the write check and the unfinished-files limit match. The sentence that `HOME` is not included (line 748) is true of the harness's own commits, but it does not say that a project directory with the same name is lost too (MEDIUM above).

## Outside this diff

- [LOW] A git repository without commits anywhere below `/work/home` makes `git add -A` fail, so no feature is ever committed. Ran on Docker (`p6`, `git init /work/home/cache`): 0 of 2 features, both before and after the fix. The new `reset` runs too late to help. Listing `/home/` in `.git/info/exclude` before the `add` should avoid it (not run).
- The LOW findings of `-b-fix-r2.md` about `eol=crlf` and the second container's failure are not touched by this diff.

## Verdict
REQUEST_CHANGES

The three earlier findings are closed for the cases they reported. The MEDIUM is new: correct work under `home/` was exported before the fix and is now lost. Refusing that path with a reason is enough to unblock; the LOW findings can be follow-ups.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: project files below `home/` are never committed | stands, fixed | The home of the commands is now `/work/.home`. On Docker a feature in `home/page.mjs` passes and is exported. |
| LOW: an altered test hidden by an index flag | follow-up | The last commit repairs it. |
| LOW: disk use of the clones | stated in the plan | Measured by the reviewer. |
| LOW: the margin comment | stands, fixed | It claims no bound any more. |
| LOW: four parts without a test | three fixed, one follow-up | The lifetime of the check's workspace stays untested. |
| LOW (outside): a repository without commits below the home directory | follow-up | Older than the fix. |

Verdict after adjudication: closed by the second round, see `-b-fix-r4.md`.
