---
id: 9047
title: "Queue entries share one test262 run also after an entry has left"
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
related: [8956, 8975, 9012]
---

# #9047: queue entries share one test262 run also after an entry has left

## Problem

Since 14:08Z on 2026-12-24 every queue entry measured test262 on its own, although sharing (#8975) worked until 14:05Z.
The plan steps of runs 51601657446, 51601661674, 51602576764, 51606693736, 51606698859 and 51606700408 chose "measure"
within a second or two and logged no reason. With four entries at once that is 192 shards for about 120 runners, and no PR
landed between 14:04Z and 14:46Z.

Two rules in `queueChain` can cause it:

- **Positions must start at one.** PR 8851 left the head of the queue at 14:09:39Z. If GitHub keeps the positions of the
  entries behind it, the chain is empty and nobody shares. This is inferred: the log does not show the positions.
- **The chain ends at the build limit.** A group whose checks are done makes room for one more, so the queue holds more
  stacked entries than it builds at once (run 51602576764 was the fifth at a limit of four).

## Implementation Plan

- `scripts/lib/queue-share.mjs`: the parent commits alone prove the order; the limit is what the queue merges at once.
- `scripts/queue-test262-batch.mjs`: the fallback that reads the queue from the open PRs sorts by position instead of
  using it as an index. The plan step logs its choice and the queue it saw.

## Acceptance criteria

- [x] A chain whose positions start at two, and one longer than the build limit, is complete
      (`scripts/queue-test262-batch.test.mjs`).
- [x] A missing commit, another parent, an unmergeable entry or a doubled position still proves nothing.
- [ ] After landing: the entries behind a removed one share a run, or the log says why not.

## Result

As planned. The 14 tests pass, among them the minute-by-minute simulation of the queue.
