---
id: 9070
title: "Queue entries share one test262 run although a failed entry is still listed between them"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: dev-velocity
related: [8956, 9047, 9069]
---

# #9070: queue entries share one test262 run although a failed entry is still listed between them

## Problem

The plan step's log of 2026-12-24, 16:06Z (runs 51619759637, 51619763181 and 51619768702): the queue listed
`1 02c4bc446, 2 ad6df6c41, 3 UNMERGEABLE, 4 e66347419 on ad6df6c41, 5 UNMERGEABLE`. Entry 4 is built directly on entry 2, but
the chain ended at the failed entry 3. Two entries measured where one covers both, with 160 shards for about 120 runners.
Failed entries also took two of the five places that are read.

## Implementation Plan

`scripts/queue-test262-batch.mjs`: `snapshot` drops `UNMERGEABLE` entries before it keeps the first five. The parent commits
still prove the order, so an entry built on a failed one ends the chain as before.

## Acceptance criteria

- [x] Entries around failed ones share one run (`scripts/queue-test262-batch.test.mjs`).

## Result

As planned.
