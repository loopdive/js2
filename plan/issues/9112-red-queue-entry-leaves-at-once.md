---
id: 9112
title: "A red queue entry leaves the queue as soon as the entry ahead of it is green"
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
related: [8545, 8967, 9068]
---

# #9112: a red queue entry leaves the queue as soon as the entry ahead of it is green

## Problem

The queue builds an entry on top of the entries ahead. `auto-park` held a red PR only once its base was on main (#8545),
because the failure could be a predecessor's. Until then the red entry kept its place, and every entry behind it was red
too and had to be rebuilt.

Measured on 2026-12-24, 17:55Z to 18:55Z: nine PRs landed although test262 runs were shared. All `CI` failures of the
hour were in `Changed root test files must pass`. Two of them, from the run list and the PR timelines:

| PR | its CI red | CI of the entry ahead green | next groups built |
|---|---|---|---|
| 8940 | 18:38:59Z | 18:38:49Z | 18:50:20Z |
| 8939 | 18:55:09Z | 18:55:32Z | 19:02:32Z |

## Implementation Plan

- `scripts/auto-park-merge-group-failure.mjs`: when the base is not on main and nobody is blamed by a shared test262 run,
  ask for the base's `CI` run (`predecessorPassed`). If it is green, the failure is the red entry's own: hold its PR.
  Both runs start together, so the job waits for the base's, at most six minutes.
- Only for `CI`. A test262 run that deferred is green without a measurement, and a shared one names its PR (#8967).
- The check for a cancelled run becomes `ownFailure`, without the question whether the base landed. Both paths use it.

## Acceptance criteria

- [x] A red PR behind a green entry is held; behind a red or cancelled one, or without an answer in time, it is not.
- [x] A PR with a new head, and a red test262 run, are not held by this rule.
- [ ] After landing: a red entry leaves the queue within about a minute of both verdicts.

## Result

As planned. Tests: `tests/issue-8967-queue-entry-blame.test.ts`. A dry run on a real failure behind a red entry (run
51639271205, PR 8888, which was innocent and landed at 18:28Z) holds nobody. GitHub's run list once came back empty for
a run that existed, so a missing run is asked for again.
