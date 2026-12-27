---
id: 9804
title: "The benchmark refresh doesn't throw away a long round of the merge queue"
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
related: [3915, 9610]
---

# #9804: the benchmark refresh doesn't throw away a long round

## Problem

A push past the six-hour floor waits up to 45 minutes for the moment after a round has landed (#9610), then it went
ahead regardless. On 2026-12-26 at 17:11Z (run 51970912238) no round had landed in that time, since a full test262 run
held the runners: "no cheap moment in 45 min; the oldest merge group is 51 min old". All eight groups were rebuilt, with
the first one, PR 9434, green since 16:36Z. The wait makes the push most likely when a round has taken longest.

## Implementation Plan

- `scripts/main-push-queue-gate.mjs`: a wait that ends without a cheap moment defers. The next merge starts the refresh
  again. From twice the floor on (12 hours) the push goes ahead, so the figures cannot freeze.
- `docs/ci-policy.md` says so.

## Acceptance criteria

- The script defers a 6.3-hour-old artifact with a 51-minute-old group, pushes at 12.1 hours, and pushes with a
  1-minute-old group (`tests/issue-3915-main-push-queue-gate.test.ts`).
