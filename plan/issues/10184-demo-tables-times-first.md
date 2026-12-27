---
id: 10184
title: "Demo pages: the tables start with the times, the number of files comes last"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: low
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
goal: maintainability
---

# The tables of the demo pages start with the times

The number of files was the first figure of each build, although the times and the size say more. On a phone only the
first figure is visible without scrolling.

## Implementation Plan

`figuresTable` in `website/public/shared/demo.js` makes the tables of the Python, edge and module-sandbox pages. Its
columns become Cold, Warm, Size, Files.

Acceptance: each figure stands below its own heading on all three pages, also for builds without files.

## Result

Checked in Chromium at 1280 and 390 pixels on the three pages. `tests/issue-9518-python-import-page.test.ts` checks the
figures that the table shows.
