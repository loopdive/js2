---
id: 8819
title: "Two queue entries can share a test262 run when the queue builds three"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [1956, 3914, 8796]
---

# #8819: two queue entries can share a test262 run when the queue builds three

## Problem

The queue builds two entries at a time and a group takes about 7 minutes, so it lands at most about 17 PRs an hour
(measured 2026-12-23). A third entry would raise that limit. `scripts/queue-test262-batch.mjs`, which lets the head and
the next entry share one test262 run, switches itself off unless `max_entries_to_build` is exactly 2.

## Implementation Plan

- `scripts/queue-test262-batch.mjs`: accept any depth of 2 or more. Only the head defers, and only to the second entry.
  The second and third entries always measure for themselves, so no deferred run ever points at another deferred run.
- `scripts/queue-test262-batch.test.mjs`: with three entries only the head shares, and it recovers from a red tip.
- `docs/ci-policy.md`: record the live depth of 2.

Acceptance: the tests pass and nothing changes at the live depth of 2.

## Not part of this change

`max_entries_to_build` itself is a repository setting and stays at 2 until the project lead decides. Sharing gets rarer
at depth 3, because an entry usually starts as the third and then runs on its own. A trial therefore has to watch the
runner count: 82 of 120 were busy on average on 2026-12-23 between 02:10 and 05:45 UTC.
