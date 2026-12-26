---
id: 9521
title: "The report of a full test262 run accepts link errors"
status: done
completed: 2026-12-25
assignee: ttraenkler/session-failure-causes
created: 2026-12-25
updated: 2026-12-25
priority: critical
horizon: xs
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: testing
goal: ir-full-coverage
sprint: current
related: [9199, 9509]
---

# #9521 — The report of a full run accepts link errors

## Problem

Since #9199 the Prepared path reports a link error of a module as a verdict (`phase: resolution`). The worker accepts
it. The report checks each row again, by a copy of the rule that knows only `parse` and `early`, and stops with
"Missing distinct same-job Prepared frontend report". Run 51840211610 (2d8ee2488b, 2026-12-25) measured all 53,575 tests
and then lost its report. Every full run on main would, so the website would keep its old figures.

## Implementation Plan

One rule in `scripts/test262-prepared-request.mjs`, `frontendPhaseMatches`, asked by the worker and by the report. The
copy in `scripts/test262-compiler-path.mjs` goes away.

Accepted when a row with a link error, such as that of `test262/test/language/module-code/ambiguous-export-bindings/error-export-from-named-as.js`, counts as a verified frontend case, a mismatched phase is still refused, and a
full run writes its report.

## Result

Test: `scripts/test262-compiler-path.test.mjs` has a row with a link error, `scripts/test262-prepared-frontend-report.test.mjs`
the worker's side. All 55 tests of these scripts pass. The first full run on main after the merge shows the rest.
