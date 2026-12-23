---
id: 8833
title: "The legacy test262 lane after each merge runs one at a time"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: ci
area: ci
goal: dev-velocity
related: [2178, 7537, 8546, 8819]
---

# #8833: the legacy test262 lane after each merge runs one at a time

## Problem

Every merge starts the legacy lane's completed editions (ES5, 16 shards, #7537). The lane labels and alarms; it blocks
nothing. Measured 2026-12-23, 11:15 to 12:15 UTC: these shards held 16.5 of the 120 runners on average, second only to
the merge queue's own shards (22.6), while the median load was 109. The project lead decided to free these runners
before trying a third parallel queue entry.

## Implementation Plan

- `.github/workflows/test262-legacy-shards.yml` (new, reusable): the shard matrix, moved out of `test262-sharded.yml`.
  GitHub applies a job's `concurrency` to each matrix cell, so runs would mix; a called workflow is held or replaced as
  a whole. Same shape as `root-suite.yml` (#8546). The conditions for the retired JS-host cells go.
- `test262-shard` calls it. On push all runs share one slot: a waiting run is replaced by the newest merge. The
  workflow-level per-commit group (#2178) is unchanged.
- The plan step gives the push lane 8 runners at a time instead of 16. One lane at a time alone would save little:
  at 13 merges an hour a new lane would start as soon as the last one ends and hold 16 runners all the time.
- `merge-report`: a replaced lane (cancelled, and no shard ever started) is a green no-op. A shard that hits its
  timeout is `cancelled` too, but it has steps, so that stays red.

No change to the comparison: it already uses the nearest measured commit and the PRs since then.

Acceptance: `tests/issue-8833-legacy-push-lane.test.ts` and the workflow control tests pass; the daily and dispatched
runs keep 102 shards at 40 in parallel with the same environment.

## What this trades away

A run now covers several merges more often. A new completed-edition failure is then labelled "unattributed" on all of
them, and it shows up later than before. The merge queue's ES5 gate on the IR path is not affected.
