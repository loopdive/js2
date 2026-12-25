---
id: 9507
title: "The website shows no test262 figures for linear memory although CI measures them"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ci
goal: ci-hardening
related: [9211, 9212]
---

# #9507 — publish the linear memory measurement

## Problem

The website's linear memory view says "Not measured yet". Two complete measurements exist (Test262 Sharded runs
51703159219 and 51724643980 of 2026-12-25; the second, on main 214fdac77a, passes 8,715 of 8,987 ES5 files). The deploy
at 2026-12-25 19:01 UTC published only the status file of the lane, `unavailable`, and logged no warning.

`producingRun` in `scripts/test262-ir-site-measurements.mjs` accepts a run whose `name` is "Test262 Sharded". The
API's `name` is the title of the run. #9211 gave linear measurements a title of their own (`run-name`), so each one was
passed over. The unit test did not see it because its simulated run had the default title.

## Implementation Plan

- `producingRun` identifies the workflow by `path`, which no title changes.
- A lane that has artifacts on main and publishes none of them leaves a warning in the deploy log.
- The producer job and the workflow file are named once, in `scripts/test262-ir-site-refresh.mjs`.

Acceptance: a run with the linear title is published; the WasmGC files stay as they are.

## Result

With the real API answers, the publisher selects run 51724643980 (its download was replaced by a stand-in). The schedule
stays at one linear measurement a day.

Tests: `scripts/test262-ir-pages-artifacts.test.mjs`; its test of the linear lane fails with the old check. `tests/issue-9212.test.ts` covers the page that shows the files.
