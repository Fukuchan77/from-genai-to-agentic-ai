#!/usr/bin/env bash
# The `shell` of the mutation step in .github/workflows/mutation.yml: runs the step's script ($1) in
# a cgroup with a memory limit that leaves the rest of the machine to the runner.
#
# Some mutants make a test runner allocate without end (seen in harness/tools.ts, evals/history.ts
# and safety/external-content.ts), outside the V8 heap too. Unlimited, that takes the whole machine
# and the runner dies with no log. Inside the limit the kernel kills only the largest process,
# Stryker records an error for that mutant and goes on. `OOMPolicy=continue` keeps systemd from
# stopping the whole scope on such a kill.
set -euo pipefail

exec sudo --preserve-env systemd-run --scope --quiet \
	--uid="$(id -u)" --gid="$(id -g)" \
	-p MemoryMax=12G -p MemorySwapMax=0 -p OOMPolicy=continue \
	env "PATH=$PATH" "HOME=$HOME" bash --noprofile --norc -eo pipefail "$1"
