---
id: 9811
title: "The full test262 run leaves runners to the merge queue"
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
related: [9060, 9061, 9668]
---

# #9811: the full test262 run leaves runners to the merge queue

## Problem

The full measurement of main runs every two hours on up to 100 of about 120 runners. That was a burst of 26 to 40
minutes (#9061). Since #9668 (on main 2026-12-26, 12:09Z) each program is also lowered and run for linear memory, and
the queue's rows are no longer reused. Measured from the shards' start and end times on 2026-12-26:

| Run | Start | Runner-hours | Wall time |
| --- | --- | --- | --- |
| 51910872957 | 06:45Z | 30.6 | 35 min |
| 51933937876 | 10:23Z | 25.0 | 26 min |
| 51948373728 | 12:36Z | 107.7 | 110 min |
| 51962900310 | 14:46Z | 53.8 | 59 min |

At 17:54Z eight merge groups waited for nine queued jobs while the run started at 16:52Z held 71 of 100 busy runners.

## Implementation Plan

- `.github/workflows/test262-sharded.yml`: a full run takes at most 40 runners. The queue's own runs are unchanged.

At 54 to 108 runner-hours a run then takes about 1.5 to 3 hours, and the site's figures are up to about 5 hours old
(estimate). Less compile time per test is what shortens it again.

## Acceptance criteria

- `scripts/test262-ir-pages-artifacts.test.mjs` finds a width of 40 for full runs, and every shard of an edition run at
  once as before.
