---
id: 8636
title: "Refresh the site's IR test262 figures every six hours instead of after every merge"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: dev-velocity
related: [8155, 8546]
---

# #8636: refresh the site's IR figures every six hours

## Problem

Since #8155 the site's full IR measurement runs again as soon as one has finished and main has moved. It holds up to 20
runners for over an hour and gates no merge. Of the runs created on 2026-12-22 between 15:40 and 16:55 UTC it used 9.7
of 93 runner hours (jobs API, finished jobs), while the merge queue waited for runners.

Project-lead decision, 2026-12-22: every six hours. The figures on the site may be about that old.

## Implementation Plan

- `decide` in `scripts/test262-ir-site-refresh.mjs` measures a new tip only when the last full measurement, dispatched or
  daily, started at least six hours ago. A failed attempt counts, so a broken main does not loop.
- The deploy step no longer asks whether the measured commit is still the tip. With one measurement in six hours it
  usually is not, and the result would otherwise wait for the next push deploy.
- The workflow drops its push trigger and ignores completed push runs. The 20-minute schedule starts the measurement.
- `readState` asks for dispatched and scheduled runs by event, because six hours of push runs do not fit into one page.
  It reads every page of jobs, since a full run has more than 100.

Acceptance: the unit tests cover the interval, failures and a deploy after main moved; a read-only run against the live
repository names a plausible step.
