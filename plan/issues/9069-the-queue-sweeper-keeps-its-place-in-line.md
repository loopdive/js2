---
id: 9069
title: "The merge queue sweeper keeps its place in the line for a runner"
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
related: [1952, 8956, 9047]
---

# #9069: the merge queue sweeper keeps its place in the line for a runner

## Problem

When the queue rebuilds, the sweeper cancels the runs of the old entries. Each new event cancelled a sweep that was
waiting for a runner, and its replacement went to the end of the line. On 2026-12-24 the queue rebuilt at 15:57:42Z. Between
15:57:05Z and 15:58:22Z every sweep was replaced, and the last one then waited behind up to 240 test262 shards of entries
that no longer existed. At 16:02Z it still had no runner, and no entry of the new queue had started a shard.

## Implementation Plan

`merge-group-sweeper.yml`: `cancel-in-progress: false`. One sweep runs or waits for a runner, and GitHub keeps the newest
of the others. A sweep reads the runs and the queue when it starts, so an older one does the same work.

## Acceptance criteria

- [x] A waiting sweep is not cancelled by a newer one (`tests/ci-quality-failfast.test.ts`).

## Result

As planned.
