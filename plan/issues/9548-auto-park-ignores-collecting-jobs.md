---
id: 9548
title: "A cancelled queue run no longer parks a pull request because of its collecting jobs"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [3597, 7563, 8545, 9112]
---

# #9548: a cancelled queue run no longer parks a pull request because of its collecting jobs

## Problem

When an entry ahead drops out, the queue cancels the runs of the entries behind it and builds them again. In a cancelled
`CI` run the jobs `quality`, `issue-tests` and `equivalence-gate` still run, because they collect the results of others,
and they report `failure` for a job that was cancelled. `auto-park` knew this for `quality` only (#7563).

PR 9363 got `hold` that way on 2026-12-25 at 21:19Z (run 51849416328): the entry ahead was green, and the only failed
jobs were the three collecting ones. Of the 164 cancelled `CI` runs of the queue on 2026-12-24 and 2026-12-25, about half
had only collecting jobs as failures. Most were not parked, because their base was not on main or not green.

## Implementation Plan

- `scripts/auto-park-merge-group-failure.mjs`: name the steps of `issue-tests` and `equivalence-gate` that only read
  other jobs' results in `DERIVATIVE_AGGREGATE_STEPS`, beside the one of test262. `ownFailure` already leaves that list
  out, so no new rule is needed. The verdict steps of both jobs have names of their own and still park.
- On a run that was not cancelled and stands on main, such a step still parks: `classifyRun` ignores the list only beside
  a runner that was shut down.

## Acceptance criteria

- The self-check covers a cancelled run with only the three collecting jobs red (no park) and the same run with a real
  failure (park).
- A test finds each listed step name in the workflows, so a rename is noticed.
- Quality: no new predicate and no second list.

## Result

The self-check and `tests/issue-3597-auto-park-step-aware.test.ts` pass. A dry run over run 51849416328 no longer parks 9363.
