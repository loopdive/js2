---
id: 9608
title: "One npm measurement runs at a time"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ci
goal: ci-hardening
related: [9578, 8913]
---

# #9608: one npm measurement runs at a time

## Problem

Every merge starts "Refresh npm-compat". Each package had its own concurrency group, so a new run started every package
that the run before had not reached. On 2026-12-25 five runs (51855475691 to 51857904289) held about 15 runners that
the merge queue needed; all five were cancelled by hand at 22:48 UTC.

The groups per package come from 2026-08-23, when react-dom took 3 to 4 hours and must not delay the others. It took 26
to 44 minutes on 2026-12-25. The same groups made axios wait in each run for its row of the run before.

The history of the speed charts also got a point without any package each time react-dom was published alone, since it
has no speed measurement. `tests/npm-compat-history-retention.test.ts` fails on main for four such points of that day.

## Implementation Plan

- `.github/workflows/npm-compat-refresh.yml`: one concurrency group for the workflow, `cancel-in-progress: false`.
  GitHub keeps one waiting run, the newest. The groups of the packages go away.
- `mergeNpmPerfHistory` drops points without a package, also those already committed. The next measurement writes the
  file without them.
- Acceptance: `tests/npm-compat-partials.test.ts` checks that there is exactly this group.

## Result

At most one run measures, with at most eight fast rows and react-dom (`max-parallel`, #8913). A merge during a run is
measured by the next run, together with every merge after it.
