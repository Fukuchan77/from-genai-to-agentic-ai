# Node 27 alpha lane

`main` stays on the stable toolchain pinned in `mise.toml`. Newer runtimes are tried in a lane that can
fail without blocking a merge. This repo uses the same method as `genai-lab-ts`:

- `mise.node27.toml` overrides only `node`. Enable it with `MISE_ENV=node27`; every other tool keeps its
  `mise.toml` version.
- The CI job `verify-node27` runs `mise run gate` with that overlay. It has `continue-on-error: true` and is
  not listed in the `ci-status` job's `needs`, so it is informational only.
- The pinned alpha is an exact version that was published at least 24 hours earlier (`minimumReleaseAge`).

Run it locally from a separate worktree, so the default `node_modules` is untouched:

```bash
git worktree add --detach ../from-genai-node27 HEAD
cd ../from-genai-node27
export MISE_ENV=node27
mise trust && mise install
mise run setup
mise run gate
cd - && git worktree remove ../from-genai-node27
unset MISE_ENV
```

Record each run as `docs/node27/YYYY-MM-DD-<topic>.md`: the versions (`node -v`), the gates that passed, and the
ones that failed with their cause. A red result is information, not a defect of the default lane.

The first result of this lane has not been recorded yet. In `genai-lab-ts` the Next.js dev server fails on
Node 27 alpha (`rawHeaders.hasOwnProperty is not a function`); expect the same here for the E2E parts.
