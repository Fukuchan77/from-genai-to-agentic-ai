HEAD: d3ee73a4fa9af6e9813a5b5a916fcfbb8e7f0cf9 (plus the uncommitted fix)
codex unavailable: provider error. This is the fallback review by a Claude subagent, so it is a same-family review.

Scope: round 2 of 2. Only what changed between `fix.patch` (reviewed in `-b-fix-r3.md`) and `fix2.patch`, for that report's findings. The working tree equals `fix2.patch`.

What was run (copies and logs in `/private/tmp/claude-501/s/989839565828/scratchpad/review-r4/`; nothing in the checkout was changed except this report, and the gate was not run):

- `src/harness` and `src/sandbox` in `mock` mode, coverage off, in a copy: 1,014 passed, 3 failed. The three failures are the "refuses the ... repository" tests; the copy has no `.git`.
- 5 mutations (`mk.py`, `mut.log`).
- On real Docker: `workspace.container.test.ts` (13 passed), and my own `runHarness` probes from round 3, adapted to the new `HOME`. The exported bundles of three of the four were cloned and read. I read the author's `leak2` probe but did not run it.
- The local image still has the old home directory in its user entry. The rebuilt image was not tested.
- No container of the harness image was left.

## Are the earlier findings closed?

| Finding of `-b-fix-r3.md` | State | Evidence |
|---------|-------|----------|
| MEDIUM: work under a root-level `home/` is never committed | **Closed** | On Docker, the scenario that ended in `max-sessions` now gives `all-passed`, 2 of 2. `Complete sub` holds `home/page.mjs`, and the feature's test passes in a clone of the export. Files written to `$HOME` (`/work/.home`) are in no commit. Setting the name back to `home` in `tools.ts` or in `workspace.ts` fails a test. |
| LOW: the margin comment claims a bound | **Closed** | It now says what the number leaves room for, and that it is no guaranteed bound. |
| LOW: four parts have no test that fails without them | **Closed for three** | Ignoring the result of `git reset`, and a fake that does not restore the `HEAD` entry, now each fail a test. The `mkdir` test has a name that matches what it checks. The lifetime test is left out on purpose. |
| LOW: disk use of the clones | **Limit stated** | Plan line 739 gives up to about twice the bundle for each feature. Hard-linked clones are a follow-up. |
| LOW: a test hidden by an index flag enters the feature's commit | **Open on purpose** | Same result on Docker as before; the exported `HEAD` is correct. |
| Outside the diff: a repository without commits below `HOME` stops every commit | **Open on purpose** | Same result on Docker with `$HOME/cache`: 0 of 2 features. |

## Did the change introduce a defect?

None found. The name is used in two places, `HOME_DIR` in `tools.ts` and `WORKSPACE_HOME` in `workspace.ts`, and each is fixed by its own test. The Dockerfile's user entry agrees with them. The new assertion in `provider.test.ts` matches the one-shot sandbox, which passes no owner.

## Critique

### [LOW] The done-when of task 16.5 still names the old `HOME`
**Location**: specs/004-harness-evals-safety/tasks.md:766
**Issue**: The acceptance text asks for `HOME=/work/home`, while the code, the plan and the note at line 790 say `/work/.home`.
**Evidence**: Line 766 has `HOME=/work/home`; line 790 says the value was changed after shipping.
**Confidence**: high
**Proof**: By reading. The same value in plan line 867 and in `research.md` records what was measured at the time, so it is right to leave it.
**Fix**: Change the value in line 766, or accept the note as the correction.

## Do the comments and plan sentences match the code?

Yes: the `HOME` value (line 249), the exclusion from the commit (line 748) and the disk need (line 739) match what was run.

## Verdict
APPROVE_WITH_NOTES

The MEDIUM is closed and nothing new blocks. What remains is one stale line in the tasks file and the follow-ups that were left on purpose.

## Hallucination Signal
forced: true

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| LOW: the done-when of task 16.5 names the old `HOME` | stands, fixed | The line names `/work/.home`. |

Verdict after adjudication: APPROVE_WITH_NOTES.
