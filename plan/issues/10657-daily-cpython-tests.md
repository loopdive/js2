---
id: 10657
title: "CPython's tests run every day on GitHub, for the pass rate graph of /python/"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: website, ci
language_feature: python
goal: npm-library-support
related: [10323, 10567]
---

# #10657: CPython's tests run every day on GitHub

## Problem

The page `/python/` shows the pass rate of CPython's own tests over time (#10567), but somebody has to run the suite by hand
for each new point. The project lead, 2026-12-30: run it daily.

## Implementation Plan

- `.github/workflows/cpython-tests.yml`: once a day on main, one job, in WebAssembly, with 300 seconds for each module. The
  suite took 24 to 31 minutes on 4 cores at 2.1 GHz with three others beside it (2026-12-30).
- Nothing is pushed to main. The results are an artifact, as with the benchmarks (#9171), and `scripts/cpython-site-results.mjs`
  puts the newest one in place of the committed files: in the website's build, and before the next run, which adds a point.
- `scripts/cpython-case-counts.json` has the number of cases of each module in regular Python, so the daily run needs no
  build of CPython. It replaces the list of all names that `cpython-results.mjs` took before.

Acceptance criteria:

- [x] The converted report of `7c947d443` gives the same results as with the list of names.
- [x] The history keeps all its points when an artifact is gone, and takes only runs of main.
- [x] Red only when the suite could not be measured, and then the alarm for main (#10391) hears of it.
- [x] Quality: one script fetches the results for both places, and the conversion stays in `cpython-results.mjs`.
