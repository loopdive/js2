---
id: 9578
title: "The npm page gets every result of a measuring run"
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
goal: npm-library-support
related: [9473, 3988]
---

# #9578: the npm page gets every result of a measuring run

## Problem

On 2026-12-25 the page showed measurements of 16:52 to 17:09 UTC for 23 of 24 packages, although three later runs had
measured all of them (51827313535, 51828569259, 51837736392). Only react-dom was new.

Two lanes publish on their own: react-dom, and the other 23. An open publishing PR blocks the next one. Since #9473
react-dom needs 26 to 44 minutes and the other lane 43 to 82, because axios waits for the row of the run before. So
react-dom opened the PR first each time (9347, 9354, 9360), and the other lane's result was dropped.

## Implementation Plan

- `npm-compat-promote.yml` takes all reports the run has so far (`npm-compat-partial-*`), whichever lane calls it. The
  input that named one lane's reports goes away.
- A lane that publishes second carries rows that are on the page already. They add no point to the history
  (`scripts/lib/npm-compat-partials.mjs`).
- Touched on the way: that file had its own list of the seven packages outside the catalog; it uses
  `NPM_COMPAT_ALL_PACKAGE_NAMES`.

Quality: no second mechanism beside the two lanes, one parameter less.

## Result

With the times of run 51837736392, the first publication would have held 19 of 24 packages instead of one.
Tests: `tests/npm-compat-partials.test.ts`.
