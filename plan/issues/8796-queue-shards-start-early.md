---
id: 8796
title: "The queue's ES5 shards start without waiting for the cheap gate"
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
related: [7551, 8546]
---

# #8796: the queue's ES5 shards start without waiting for the cheap gate

## Problem

In the merge queue `test262-ir-measurement-shard` waits for the cheap gate (typecheck and lint). In queue runs sampled
on 2026-12-23 the shard plan is ready after about 41 seconds and the gate after about 116, so each group loses about 1.2
of its roughly 8 minutes. The gate failed in none of the 52 groups between 02:05 and 05:50 UTC.

## Implementation Plan

- `.github/workflows/test262-sharded.yml`: the shards need only the plan. The gate stays a required check, so a red
  gate still blocks the merge.
- `tests/issue-7551-job-skip-propagation.test.ts`: the shards must not have the gate among their ancestors. The special
  case for the gate dependency in the model test goes away.

Acceptance: the job graph tests pass, and queue runs after the merge start their shards when the plan is ready.

## Trade-off

A group with a red gate now runs its shards for nothing.

## Follow-up (2026-12-23)

`scripts/test262-ir-pages-artifacts.test.mjs` also asserted the removed dependency. The first PR missed it, so the
job `issue-tests-select`, which no rule requires, failed in every queue run from 09:37 UTC on. Merges went on, but the
park job labelled healthy PRs with `hold`. The assertion now expects the plan as the only dependency.
