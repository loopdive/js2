---
id: 9404
title: "The speed guard takes the Octane sources from a cache"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: performance
related: [9322, 9012]
---

# #9404: the speed guard takes the Octane sources from a cache

## Problem

The speed guard (#9322) downloads Octane in every run. Between 08:36Z and 09:35Z on 2026-12-25 two of its runs in the
merge queue (PRs 8905 and 9232) got `HTTP 503 Backend.max_conn reached` from raw.githubusercontent.com three times in a
row and measured Acorn only.

## Implementation Plan

- `ci.yml`: the push job that fills main's dependency cache (now `main-caches`) also stores `.octane-cache`; the lane
  `speed` restores it. The queue reads main's caches, not those of other entries.
- `benchmarks/speed-guard/run.mjs`: wait 5 and 20 seconds before the second and third download. `fetch.mjs` still checks
  every file against its SHA-256, cached or not.

Acceptance: `tests/issue-9322-speed-guard.test.ts` pins that both steps use the same path and key.
