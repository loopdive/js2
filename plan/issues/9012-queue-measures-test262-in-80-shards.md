---
id: 9012
title: "The queue measures test262 in 80 shards instead of 48"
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
related: [8864, 8956, 8975]
---

# #9012: the queue measures test262 in 80 shards instead of 48

## Problem

The test262 shards decide how long a queue run takes. In four runs of 2026-12-24 (10:43Z to 12:01Z) a shard measured
320 s at the median and 446 s at most, after about 40 s of setup; `quality` and `equivalence-gate` were done after
5 minutes, the group after 10 to 11.

48 shards were right while every entry measured for itself and about 108 of the 120 runners were busy. Since entries
share a run (#8956, #8975) and full runs take fewer runners (#8913), 66 runners were busy on average (11:25Z to
12:10Z).

## Implementation Plan

- `scripts/test262-current-edition.json`: `chunks` 80. The plan job, the matrix, `max-parallel` and the merge job's
  expected shard count all read it.
- `docs/ci-policy.md`: the number.

- `ci.yml`: a push-only job fills the cache of the reduced test262 dependencies (#8931) on main. The queue runs after
  8852 missed it: a cache saved by a queue run belongs to its branch, and the test262 lanes on main that would save it
  had not started. Each shard then installs everything (18 s) instead of restoring 70 MB.

Computed effect: 262 runner-minutes over 80 shards is about 195 s each, 270 s for the slowest, so a group ends about 3
minutes earlier. It costs 32 more setups, about 20 runner-minutes a run.

Acceptance: the workflow control tests pass, and every gated test is in exactly one of the 80 shards.

## Result

The number is changed; `tests/issue-7551-ir-edition-scope.test.ts` covers the config. The measured queue time follows
once this is on main.
