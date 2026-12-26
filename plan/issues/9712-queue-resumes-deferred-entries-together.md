---
id: 9712
title: "After a failed shared test262 run the queue measures its entries together, not one by one"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: ci-hardening
related: [8975, 9047, 9068, 9662]
---

# After a failed shared test262 run the queue measures its entries together

## Problem

On 2026-12-26 between 04:18Z and 05:10Z the queue landed two PRs, one per test262 run, with six more behind them:

- 03:43Z: 9477, 9439 and others defer to the run of 9458. It is red at 04:04Z, the entries behind are built again and
  defer to 9480, whose 80 shards start at 04:13Z.
- 04:17Z: the deferral of the head, 9477, is 30 minutes old. `commitToResume` measures the head alone, although the run
  of 9480 is going on. Beside a full test262 run, 30 minutes are normal.
- 04:19Z: 9480 fails in CI. Now nothing covers the five entries behind the head, but `commitToResume` takes the run of
  the head for a cover of all, so they wait. When 9477 lands, the next head is also older than 30 minutes, and so on.

## Implementation Plan

`commitToResume` in `scripts/lib/queue-share.mjs`:

- Only an entry behind the last deferred one can cover it, because only that one contains it. If there is none in front
  of a failure, the last deferred entry measures at once, also beside a run ahead of it.
- The 30 minutes count only if no run behind is going on (`live`). They stay for a lost event and for a green run after
  which GitHub does not land the entries.

## Acceptance criteria

- A slow live run behind the deferred entries is not doubled by one for the head.
- With the head measuring and the shared run red, the last deferred entry measures.
- The played queues of `scripts/queue-test262-batch.test.mjs` need no more runs than before.

## Result

Both new cases in `scripts/queue-test262-batch.test.mjs` fail without the change and pass with it; the other 18 tests
pass unchanged.
