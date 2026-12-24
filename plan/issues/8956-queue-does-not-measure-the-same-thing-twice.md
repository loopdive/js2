---
id: 8956
title: "The queue does not run the same checks twice"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [8819, 8864, 8913, 6762]
---

# #8956: the queue does not run the same checks twice

## Problem

Since the queue gates every edition through ES2015 (#8864), a group takes 14 to 16 minutes instead of about 6: 48
shards of a median 342 to 420 s, which start 220 to 390 s late because no runner is free (queue runs of 2026-12-24,
08:00 to 08:50 UTC, about 108 of 120 runners busy). About one PR lands per 8 minutes. Part of that load is repeated
work:

- **Entries do not share a test262 run once they are staggered.** `scripts/queue-test262-batch.mjs` lets the head defer
  to the second entry when both start together. After one entry lands alone, every later one starts while the entry
  ahead is halfway, and that never corrects itself. Of the groups that landed between 08:05 and 08:58 none shared.
- **An entry that cannot move test262 measures the one ahead of it.** PR 8816 changed only `plan/`, but its group is
  stacked on PR 8815, so it ran all 48 shards on 8815's code while 8815 ran them too.
- **A push to main repeats the equivalence suite** that the queue passed on the same commit: 3.4 runners on average,
  eight of them just when the next group starts.

## Implementation Plan

- `scripts/queue-test262-batch.mjs`: an entry whose predecessor is already measuring waits, on one runner, until that
  one lands. Then it defers to the entry that starts next, so both land on one run, and the following two start
  together. It waits only if a third entry is queued or its own change cannot move test262; in the second case it
  measures nothing once everything below it is on main. A wait ends after 20 minutes, or on any state the script does
  not recognise, by measuring. The recovery's 30 minutes count from the deferral, not from the start of the run.
- `test262-sharded.yml`: `changes` reports `own_shards`, the verdict on the entry's own diff; the plan job reports
  `neutral`.
- `ci.yml`: on a push, skip the equivalence shards if the queue run of that commit has a green `equivalence-gate`.
- `docs/ci-policy.md`: the rule.

Acceptance: no commit reaches main without a test262 verdict on itself or on a commit that contains it and lands with
it; the tests of the batch script cover waiting, sharing, skipping and giving up.

## Not part of this change

Building more than two entries at once is a repository setting and stays the project lead's decision.

## Result

`scripts/queue-test262-batch.test.mjs` (12 tests). Queue times before and after are reported once this is on main.
