---
id: 8971
title: "The protected test262 lane needs shards for the Temporal tests"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: ci-hardening
related: [8864, 8908]
---

# #8971: the protected test262 lane needs shards for the Temporal tests

## Problem

The first run of the lane after the merge (#8864, run 51543089767, 2026-12-24, main abbc5638d1) measured 20,222 tests,
not the 9,500 estimated in #8864: more later-edition tests are green by now. 12 shards took 338 runner-minutes. The
slowest needed 38.3 of its 40 minutes.

#8908 turns about 4,600 Temporal tests green. The full IR run with it (run 51537882920) took 1,414 runner-minutes; the
full runs before took about 670. Once one full run of main has seen those passes, the lane measures them too:
about 340 + 740 = 1,080 runner-minutes (estimate), 90 minutes for each of 12 shards. Every run would time out.

## Implementation Plan

- `.github/workflows/test262-protected.yml`: 48 shards, 8 at once. Estimate with Temporal: 23 minutes for a shard on
  average, about 31 for the slowest (the first run's ratio of slowest to average), 2 to 2.5 hours for a run.
- `docs/ci-policy.md` and `tests/issue-8864-protected-test262.test.ts` name the new numbers.

Acceptance: a run of the lane on main finishes with no shard at its time limit, before and after #8908.
