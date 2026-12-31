---
id: 10689
title: "Queue jobs fetch the history they need, not 200 generations of it"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: ci-hardening
related: [7563, 3008]
---

# Queue jobs fetch the history they need

## Problem

Four jobs of every queue entry (`ratchets`, `root-tests` 1 to 3) fetch 200 generations of main and of HEAD to find where
HEAD left main. #7563 measured 30 s for it. Main has grown merges since, and a depth follows the branch of each merge:
200 generations are now 16,051 commits. In 14 green `CI` runs of the queue on 2026-12-31 the step took 118 to 130 s in
the median, about 8 of the 96 runner-minutes of an entry. One root-tests job spent 125 s on it and next to nothing on
tests. Up to eight entries run at a time, and the test262 jobs wait for the same runners.

## Implementation Plan

- The step becomes `scripts/fetch-main-history.sh`: 20 generations first, 200 only if they do not show the place where
  HEAD left main. That place is on the first-parent line of both; an older common commit that a merged branch still
  shows does not count.
- The retry of an interrupted transfer moves along unchanged, and its tests move from `ci-quality-failfast.test.ts` to
  a file of their own.

## Acceptance criteria

- The merge base is the same as with the full history, also when main is far ahead.
- The step takes less than 30 s on a runner.

## Result

Local measurement on 2026-12-31 against GitHub, from a depth-2 checkout: 93 s before, 10 to 12 s after, with the same
merge base for main (`1448593fee`) and for a queue commit (`634c8aa058`).
