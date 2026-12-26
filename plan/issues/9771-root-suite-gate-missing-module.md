---
id: 9771
title: "The merged gate of the root suite starts again"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [6783, 7860, 8912]
---

# #9771: the merged gate of the root suite starts again

## Problem

`issue-tests-gate` (`.github/workflows/root-suite.yml`) collects the twelve shards of the whole root suite on main and
prints the red files. Its checkout listed the script files one by one. Since e8ece51d3c7 (#8912, 2026-12-24)
`scripts/equivalence-gate.mjs` imports `scripts/lib/balanced-shards.mjs`, which was not in the list, so the job ended
with `ERR_MODULE_NOT_FOUND` before it read a result (run 51941169605, job 160646323369). It is red with or without a
fault in the tests, and no list of red files was printed. On 2026-12-26 several faults reached main unseen, since the
merge queue runs only the root test files a PR changes.

## Implementation Plan

- `.github/workflows/root-suite.yml`: check out `/scripts/`, as `equivalence-gate` in `ci.yml` does (#6785), instead
  of the list. A new import cannot fall out of it again.

The bank after a merge (`test262-sharded.yml`) runs in a full checkout and is unchanged, so this neither seeds the
baseline nor makes the merge queue enforce it.

## Acceptance criteria

- With the old list, a sparse clone of main ends in `ERR_MODULE_NOT_FOUND`; with the new one the gate prints the red
  list and names the files without a result. Both checked by hand on 2026-12-26.
