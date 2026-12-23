---
id: 8155
title: "Refresh the site's IR standalone test262 figures after every merge to main"
status: done
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: infrastructure
area: ci
language_feature: compiler-internals
goal: architecture
sprint: current
related: [7551, 7616, 3788]
assignee: "ttraenkler/claude"
---

# Refresh the site's IR standalone test262 figures after every merge

## Problem

The site's test262 headline and edition rows (ES5, ES2015, …) come from the newest
**full-corpus** IR standalone measurement (`scripts/test262-ir-site-measurements.mjs`, #7616).
Since #7551 only the daily schedule (21:17 UTC) produces one. The merge queue measures only the
current edition (ES5), which the site shows as a side note. So on 2026-12-18 at 22:29 UTC the
headline was from the 01:12 UTC run (artifact 17181454475) and every merge of the day was missing.
Project lead (2026-12-18): update the figure after every merge.

## Implementation Plan

- **New workflow** `.github/workflows/test262-ir-site-refresh.yml`: on push to main, on completion
  of a Test262 Sharded run on main, every 20 minutes as a fallback, and on dispatch. One serialized
  job of a few seconds runs `scripts/test262-ir-site-refresh.mjs`.
- **New script** `scripts/test262-ir-site-refresh.mjs`: a pure `decide()` over the Actions API
  state names one step:
  - `wait`: a dispatched Test262 Sharded run, or the tip's scheduled run, is in flight;
  - `measure`: dispatch `test262-sharded.yml` with `compiler_path_measurement=true` (IR only,
    full corpus, never promotes a baseline) and `measurement_max_parallel=20`;
  - `deploy`: the tip's measurement succeeded and no Pages deploy started after it;
  - `none`: measured and deployed, or the tip's attempt failed (the next merge retries, so a real
    failure does not loop).
  At most one refresh measurement runs, so a burst of merges is covered by one run of the newest
  tip, not one run per merge.
- **`test262-sharded.yml`**: new dispatch input `measurement_max_parallel`; the plan uses it to
  lower (never raise) a dispatched full run's shard concurrency below 40. Schedule, queue and push
  are unchanged.
- Reuses: the existing full-measurement path, artifact name and the site publisher; nothing in
  `deploy-pages.yml` or the website changes.
- Tests: `scripts/test262-ir-site-refresh.test.mjs` (decision table, dispatch arguments, producer
  job name in the workflow) and one plan case in `scripts/test262-ir-pages-artifacts.test.mjs`.
  Both run in ci.yml's "Verify Test262 compiler-path and website IR controls" step.

Cost estimate (not measured): one full IR run is ~300 runner-minutes (#7551 comment in
`test262-sharded.yml`); at 20 shards in parallel it takes about 20–30 minutes, so during a busy
day the site lags main by at most one run.

## Result

Local: `node --test scripts/test262-ir-site-refresh.test.mjs scripts/test262-ir-pages-artifacts.test.mjs`
passes (79 tests). The workflow itself is first exercised on main after merge.
