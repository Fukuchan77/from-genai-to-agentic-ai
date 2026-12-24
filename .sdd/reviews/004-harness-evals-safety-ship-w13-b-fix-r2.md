HEAD: 2cb30d7a3aa137a86881dd688ffb8f0c281f501a (plus the uncommitted fix)
codex unavailable: provider HTTP 525. This is the fallback review by a Claude subagent, so it is a same-family review.

Scope: only the uncommitted diff `fix-17.10-r2.patch` (`run-harness.ts`, `run-harness.test.ts`, `plan.md`), round 2 of 2. The working tree equals the patch.

What was run:

- `src/harness/run-harness.test.ts` in `mock` mode, coverage off: 92 passed, 0 skipped. The whole gate was not run.
- New probes that drive the real `runHarness` on real Docker: `r4.probe.ts` (`r4.log`) and `r4b.probe.ts` (`r4b.log`), in `/private/tmp/claude-501/s/871088491880/scratchpad/review-17.10/` with the logs one directory up. I also read the author's `r2-*.log` files of the current code. "Learner" means a plain `git clone` of the exported bundle in a new container, then `node --test` there.
- 16 mutations on scratch copies (`r4-mut-run.py`, `r4-mut-run2.py`, `r4-mut.log`).
- No container of the harness image was left after any run.

## Are the earlier findings closed?

Findings of the round-1 re-review (`...-b-fix.md`):

| Finding | State | Evidence |
|---------|-------|----------|
| HIGH: the clone is checked below `/work`, so files outside the export are reachable | **Closed** | `checkBundle` verifies in a new workspace that receives only `bundle.bytes`. The linked `src`, hand-written `node_modules`, both absolute imports and the absolute data file now end in `max-sessions` with the feature reset, and the learner's result agrees. |
| MEDIUM: two states of the workspace lose the export | **Closed** | `tests-untracked` and `readonly-dir` both export now. |
| MEDIUM: honest code fails because its path contains `.git` | **Closed** | The clone is at `/work/repository`; `dot-path` gives `all-passed`. |
| MEDIUM: the Worker is not told why a feature was reset | **Closed** | The log has the reason as a next candidate. The text is wrong in one case (LOW below). |
| MEDIUM: a leftover process can change the clone, and the clone is not made from the exported bytes | **Closed** | The bytes are read once, written to the second container and exported from the host's copy. The mutant that reads the file again fails a test. |
| LOW: attributes differ between the clone and the learner's checkout | **Partly** | The clone runs without `GIT_ENV`, and `crlf-fixture` gives `all-passed`. The host's files are still compared with the checked-out files, not with the committed blobs (LOW below). |
| LOW: any read error counts as an altered file | **Closed** | One `sha256sum`; a timeout or an exit code above 1 throws. Both mutants fail a test. |
| LOW: two plan sentences say more than the code does | **Closed** | `core.attributesFile` is now overridden (`attributes-file` exports the host's test), and line 736 describes the second container. |
| LOW: behavior without a test, and a loose helper | **Partly** | The tampering entry, the rewritten list and the abort check are tested, and the helper's verdict comes from the clone's files. Three mutants survive and there is no container test (LOW below). |

The two HIGH findings of `...-b.md`:

| Finding | State |
|---------|-------|
| 1. The final commit is never checked | **Closed.** Every attack in the `a` and `r2` probes ends with the host's bytes in the learner's checkout, or with the file in `unrecorded`. |
| 2. `all-passed` is decided on the working tree | **Closed** for files that exist only in the work container. A narrower way to a wrong `all-passed` remains: files that one feature's test creates in the shared clone (MEDIUM below). |

## Did the fix introduce a defect?

| Question | Answer |
|----------|--------|
| Lost export | Only when the second workspace cannot be created or used, as the plan now says (LOW below). |
| Container not removed | No. With the second `create` failing, or an abort 0 to 150 ms after it began, no container was left and `close` was called once per session returned. |
| Abort | Always `aborted` with 0 files: 7 delays around the second `create`, and the 17 points of the final phase listed in the author's `r2-r3.log`. |
| Lifetimes | Enough, by calculation. The check gets 50 verifications plus 10 minutes; the work container's budget grew by the checks. |
| Does the loop end? | Yes. A round returns, uses one of the limited sessions, or resets at least one passing feature. |
| Parts and joining | Correct on Docker: a 45,015,592-byte bundle was written in two parts, joined, cloned and verified; the learner's tests pass. |
| Workspace error taken for a verdict | No case found. |
| Two containers at once | At most two. Each check's container is closed before the next session or check starts. |
| Unborn `HEAD` in the bundle | Handled: all files are missing, the features are reset, and the run recovers. |

Were existing tests weakened? No. The removed "very last verification" test described a path that no longer exists, and `records a test the last session's own runs rewrote` covers its tampering entry and the rewritten list.

## Critique

### [MEDIUM] All features are verified in one clone, so one feature can pass with files another one's test created
**Location**: packages/ai-core/src/harness/run-harness.ts:452-465
**Issue**: The loop runs every passing feature in the same clone, and nothing is cleaned between runs. Files that the first test creates are there for the next one, although no commit holds them.
**Evidence**: `const run = await verifyFeature(inClone(session), feature, ...)` inside the loop, after a single `cloneBundle`. Plan line 736 gives the purpose as not passing an implementation that relies on files outside the export.
**Confidence**: high for the behavior, medium for how often it happens
**Proof**: Ran on Docker (`leak`). `add` writes `gen/s.mjs` when it is loaded, `gen/` is ignored, and `sub` imports that file. The report is `all-passed`, 2 of 2, with no event and no `unrecorded`. In a fresh clone `sub` fails with `ERR_MODULE_NOT_FOUND`. Running the whole suite with `node --test` in six fresh clones failed in two of them. The order of the feature list decides the verdict, so a false regression is possible in the same way. The old check in the work directory had this weakness too; the fix did not introduce it.
**Fix**: Give each feature a new clone directory in the same second container (`git clone` per feature, for example `/work/repository-<n>`). If that is not wanted, state the limit in plan line 736.

### [LOW] A committed `eol=crlf` resets every feature although the export is correct, with a wrong reason
**Location**: packages/ai-core/src/harness/run-harness.ts:357-380, :454-463, :69
**Issue**: The hashes are taken from the checked-out files, so an end-of-line rule changes the host's files and they count as not recorded. The log then says the test failed, although it never ran.
**Evidence**: `["sha256sum", "--", ...expected.keys()]` with `cwd: CHECK_CLONE`; `RESET_REASON` is also used on the path where the test is in `unrecorded`. The report's comment says the export "does not hold [them] as the host wrote them", but the commit does.
**Confidence**: high for the behavior; the trigger is rare in a Linux container
**Proof**: Ran on Docker (`eol-all`, `.gitattributes` with `* text=auto eol=crlf`): `max-sessions`, 0 of 2, all four host files in `unrecorded`, both features reset twice. The learner's clone passes both tests, and the code before the fix reported `all-passed` (`r4b.log`). `* text=auto eol=lf` with `*.bat text eol=crlf` is fine (`eol-lf`).
**Fix**: Compare the committed content instead, for example `git ls-tree -r HEAD` in the clone against blob IDs the host computes. `verifyFeature` writes the host's test back before it runs anyway. Use a different reason when the test in the commit is not the host's.

### [LOW] Three parts of the new check have no test that fails without them
**Location**: packages/ai-core/src/harness/run-harness.test.ts:242-270 (the `checking` half of `cloning`)
**Issue**: The helper does not run the join script and ignores the clone's target directory and environment. Defects there would be seen only on Docker, and no container test runs `runHarness`.
**Evidence**: `if (argv[0] === "sh")` joins `argv.slice(5)` itself without looking at `argv[2]`; the `git clone` branch reads only `argv[3]` and always writes below `CLONE`.
**Confidence**: high
**Proof**: Ran. These mutants leave all tests green, apart from the control's known environmental failure: the script changed to `cat -- "$out"`; the clone sent to `/work/other`; the clone run with `GIT_ENV`, which would bring back the round-1 attribute finding. Dropping the abort check after a verification and lowering the lifetime factor from 3 to 2 also survive; the first is probably equivalent and the second is only a backstop. The other mutants fail at least one test, except "verify outside the clone", which ended in a runner timeout and is not counted either way.
**Fix**: Add one `*.container.test.ts` that runs `runHarness` with scripted models, a bundle above 32 MiB and a committed `.gitattributes`, then clones the export. A cheaper step is to have the helper check `argv[2]`, `argv[4]` and `options.env`.

### [LOW] A failure of the second container discards finished work that the host already holds
**Location**: packages/ai-core/src/harness/run-harness.ts:448, :534-535
**Issue**: When the second workspace cannot be created, the run rejects and exports nothing, although the bundle's bytes are already in host memory.
**Evidence**: `const session = await provider.create(...)` has no fallback. Plan line 736 says the run ends with an error in this case, so the code matches the plan. Requirement 2.12 asks to export when the harness ends, and the plan does not weigh the lost sessions.
**Confidence**: high for the behavior; whether it is wanted is a decision for the user
**Proof**: Ran on Docker with the second `create` throwing: `Error: engine down`, 0 files, both sessions lost.
**Fix**: Keep it as documented, or retry the check once, or export the unchecked bundle with a report that says so. No code change is needed if the user confirms the plan sentence.

## Do the plan sentences match the code?

Yes, with two limits. Line 736 does not say that all features share one clone (MEDIUM above). Line 737 says the clone's files are compared with the host's, which is accurate, but a checkout rule can make correct commits differ (first LOW above). The `unrecorded` field and the second container in the "Owns" line match.

## Outside this diff (not in the verdict)

- A feature whose code deletes `tests/` when it runs makes the restore of the next feature's test fail, and the run rejects without an export. The code before the fix does the same (`r4b.log`). A clone per feature would also close this for the final check.
- A bundle above 64 MiB is refused by `exportFile` after all sessions ran, and the work is lost (`too-big`).
- The MEDIUM and LOW findings of `...-b.md` about `tar.ts`, `git add -A`, an unwritable export directory and `onEvent` exceptions are not touched by this diff.

## Verdict
APPROVE_WITH_NOTES

Both HIGH findings are closed, and I found no lost container, no unhandled abort and no endless loop. The MEDIUM should be fixed with a clone per feature, or written down as a known limit, before the harness's `all-passed` is relied on.

## Hallucination Signal
forced: false

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| MEDIUM: all features share one clone | stands; follow-up, limit stated in the plan | The code runs every feature after a single `cloneBundle`. Older than the fix. Not changed here: the two fix rounds are used up. |
| LOW: `eol=crlf` causes a false regression | stands; follow-up | By reading: the hashes come from checked-out files. The result is too strict, never a false pass. |
| LOW: the `cloning` helper is looser than the real commands | stands; follow-up | The joined and cloned path ran on Docker, but no kept test covers it. |
| LOW: a second container that cannot be created loses the work | needs the user's decision | Matches the plan sentence. |

Verdict after adjudication: APPROVE_WITH_NOTES.

Later the same day the user asked for the MEDIUM finding to be fixed; see `-b-fix-r3.md`.
