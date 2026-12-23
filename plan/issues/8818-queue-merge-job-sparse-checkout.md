---
id: 8818
title: "The queue's IR merge job checks out only what its report reads"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [7537, 7551, 8796]
---

# #8818: the queue's IR merge job checks out only what its report reads

## Problem

Every merge group ends with `merge complete IR standalone measurement`. In four queue runs on 2026-12-23 it took 64
seconds (median), 50 of them checkout (25), Node and pnpm (16) and the runner setup (9). The report itself needs seconds.
Most of the checkout is `plan/`, `tests/` and `src/`, and the bundles are only for the re-check of a regression.

## Implementation Plan

- `.github/workflows/test262-sharded.yml`: in edition scope the job checks out `scripts/`, the `tests/test262-*.ts`
  modules, the actions and test262. A full run still gets the whole tree.
- `scripts/test262-edition-verdict.sh`: a re-check fetches the rest of the tree and builds the bundles first.
- `scripts/build-test262-bundles.sh`: the bundle commands move out of the runner-setup action, so both callers share
  them.
- `scripts/test262-ir-pages-artifacts.test.mjs`: every module the job's scripts import lies in the checked-out part.

`pnpm install` stays: the edition classifier parses with acorn.

Acceptance: the edition's file list is the same from the sparse and from the full checkout, a re-check runs from the
sparse one, and the control tests pass.
