---
id: 9811
title: "The full test262 run measures linear memory only when its backend changed, otherwise once a day"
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

# #9811: measure linear memory when its backend changed, otherwise once a day

## Problem

The full measurement of main runs every two hours on up to 100 of about 120 runners. That was a burst of 26 to 40
minutes (#9061). Since #9668 (on main 2026-12-26, 12:09Z) each program is also lowered and run for linear memory, and
the queue's rows are no longer reused. Measured from the shards' start and end times on 2026-12-26:

| Run | Start | Backends | Runner-hours | Wall time |
| --- | --- | --- | --- | --- |
| 51910872957 | 06:45Z | WasmGC | 30.6 | 35 min |
| 51933937876 | 10:23Z | WasmGC | 25.0 | 26 min |
| 51948373728 | 12:36Z | both | 107.7 | 110 min |
| 51962900310 | 14:46Z | both | 53.8 | 59 min |

At 17:54Z eight merge groups waited for nine queued jobs while the run started at 16:52Z held 71 of 100 busy runners.

Decision of the project lead (2026-12-26): "only measure linear memory when its backend was changed", "otherwise measure
it once a day". The width of a full run stays at 100.

## Implementation Plan

- `scripts/test262-ir-site-refresh.mjs` decides per dispatch. `linear_memory` is true when `src/backend/linear` differs
  from the commit of the last `test262-ir-linear-measurement` artifact of main, or when none finished since midnight UTC.
- The backend is that one directory: on the IR path nothing else is used by linear memory alone, apart from analyses
  it shares with the old linear compiler. A change of shared code that moves a linear result shows in the daily figures.
- The comparison is of the directory's tree hash. The compare API stops at 300 files, which a day of merges exceeds.
- `scripts/test262-ir-site-measurements.mjs` already publishes each backend's newest measurement with its own commit, so
  a run without linear memory leaves the last linear figures in place. It takes the artifact's name from the refresh.

Known limit: on 2026-12-26 the directory changed in 9 of 12 two-hour windows, so on such a day most runs still measure
both.

## Acceptance criteria

- `scripts/test262-ir-site-refresh.test.mjs`: a changed backend, a new day and a missing measurement include linear
  memory; an unchanged backend on the same day does not; a measurement of a branch or a fork does not count.
