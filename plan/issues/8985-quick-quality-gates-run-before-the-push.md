---
id: 8985
title: "The quick quality gates run before the push, not only in the queue"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [7558, 8675, 8956]
---

# #8985: the quick quality gates run before the push, not only in the queue

## Problem

Pull requests do not run the `quality` job, so a finding of one of its gates appears only in the merge queue. There it
costs the group its run and parks the PR, and an entry stacked on it starts again. Failed steps in the queue runs of
`ci.yml` from 2026-12-22 10:00Z to 2026-12-24 10:50Z (146 failed runs): the probe coverage gate (#2093) 10 times, 4 of
them on 2026-12-24, the import-cycle ratchet 5 times, and the standalone-arm, orphaned-script and kind-neutrality
gates once each. All of them run in seconds.

## Implementation Plan

- `scripts/hooks/quality-ratchets.sh`: 21 gates of the `quality` job, four at a time, 18 s on 4 cores. It prints the
  output of the failing ones only.
- `.husky/pre-push`: one section calls it. The separate sections for the oracle and the coercion ratchet go, because
  the script runs both.
- `check:dead-exports` (45 s) and `check:dogfood-validation` (62 s) stay in the queue: neither failed there in that
  time.

Acceptance: a test with a stub `pnpm` shows that every gate runs once, that a failure blocks, and that each listed gate
is one that `ci.yml` runs.

## Not part of this change

Most failures are changed root test files (56 times) and the equivalence suite (17). The hook runs the changed root
tests already, but on the branch as it is, not merged with main.

## Result

`tests/issue-8985-quality-ratchets-hook.test.ts`.
