---
id: 9060
title: "New IR test262 scores reach the site sooner, and unchanged code is not measured again"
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
related: [7616, 8155, 8636, 8913, 9061]
---

# #9060: the site shows new IR test262 scores sooner after a merge

## Problem

Measured on 2026-12-24, 12:51Z (merge of PR 8806) to 15:30Z:

| Step | Time | Why |
| --- | --- | --- |
| Until a measurement starts | 6 to 13 hours | An interval of six hours, checked by a `*/20` schedule that GitHub starts every 4 to 7 hours |
| Measuring | about 75 minutes | 1,414 runner-minutes on 20 runners (issue 9061) |
| Deploying | 14 minutes, plus the deploy in front | 7.5 to 9 minutes read every retained measurement again, one after another |

## Implementation Plan

- `scripts/test262-ir-site-refresh.mjs`: the interval is two hours (project-lead decision, 2026-12-24). It reads no jobs
  of runs older than the newest measured one, because it now runs more often.
- `test262-ir-site-refresh.yml`: also after the Test262 Sharded run of every merge. The schedule stays as a fallback.
- `scripts/test262-ir-site-measurements.mjs`: what it reads from an artifact splits into the files of the newest full
  measurement and a small summary. Summaries are kept between deploys (`deploy-pages.yml`, `actions/cache`), so a deploy
  downloads the newest full measurement and what is new. The cache key holds the reader's hash.
- `scripts/test262-unchanged-since.mjs` (project-lead decision, 2026-12-24: no scheduled test262 run when nothing changed):
  the refresh and the daily run skip a measurement when `test262-paths-match.sh` finds no path since the last one that can
  change a result. Docs, issue files and the website are no change. Any doubt measures. The daily run cancels itself,
  because most of its jobs run under `always()`. The stale-floor alert does not fire when nothing is left to measure.

## Acceptance criteria

- [x] A second deploy downloads one measurement and publishes the same files
      (`scripts/test262-ir-pages-artifacts.test.mjs`).
- [x] The refresh decides as before and reads fewer runs (`scripts/test262-ir-site-refresh.test.mjs`).
- [x] A docs-only difference is not measured, an uncertain one is (`scripts/test262-unchanged-since.test.mjs`).
- [ ] After landing: the second deploy's fetch step takes less than a minute.

## Result

As planned.
