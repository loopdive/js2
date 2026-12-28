---
id: 10391
title: "Start a Claude task when a workflow turns red on main"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: ci-hardening
related: [2547, 7537, 8864]
assignee: "ttraenkler/claude-hooks"
---

# Start a Claude task when a workflow turns red on main

## Problem

A pull request that fails in the merge queue is parked with a comment, and its agent hears of it. Nobody hears of a
workflow that fails on `main` after the merge, except for test262 (#7537, #8864). Read from the Actions API on
2026-12-28:

- `native-messaging smoke` was red for 85 runs in a row, from 2026-12-27 07:06Z to 2026-12-28 08:38Z.
- `issue-tests` has not been green in its last 200 scheduled runs, since 2026-10-10 (137 failed, 63 cancelled).

## Implementation Plan

- `.github/workflows/main-red-alarm.yml` listens to the end of the workflows that run on `main` and calls
  `scripts/main-red-alarm.mjs` for a red one.
- The script (`greenBefore`) raises the alarm only for the first red run after a green one, and not again until the
  workflow has been without a red run for three hours. It starts a Claude task through its API trigger and passes the
  link to the run, the failed jobs and the commits since the last green run.
- It reuses `ghWithRetry` from `scripts/lib/gh-api-retry.mjs`.
- Acceptance: one alarm for a row of red runs, also when they overlap; a missing token or a refused start fails the
  job; every workflow named in the trigger exists.

## Result

`greenBefore` replayed over the finished runs on `main` that the API returned on 2026-12-28 (at most 300 for each
workflow):

| Workflow | Days | Red runs | Alarms |
| --- | ---: | ---: | ---: |
| CI | 3.9 | 35 | 8 |
| Refresh Benchmarks | 4.1 | 94 | 3 |
| Refresh npm-compat | 4.1 | 11 | 4 |
| Deploy GitHub Pages | 1.3 | 45 | 4 |
| native-messaging smoke | 3.9 | 150 | 1 |
| npm-compat staleness guard | 90.8 | 122 | 19 |
| issue-tests | 11.8 | 74 | 0 |

`issue-tests` raises none because it has not been green in that time. Such a run can be handed over by hand: start the
workflow with its `run_id`.

The alarm needs the repository secret `MAIN_ALARM_TOKEN`. Without it, the alarm job fails.
