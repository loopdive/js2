---
id: 9620
title: "The report of a full test262 run accepts programs without a statement"
status: done
completed: 2026-12-26
assignee: ttraenkler/session-failure-causes
created: 2026-12-26
updated: 2026-12-26
priority: critical
horizon: xs
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: testing
goal: ir-full-coverage
sprint: current
related: [9215, 9509, 9521]
---

# #9620 — The report of a full run accepts programs without a statement

## Problem

Since #9215 a source without a statement runs as an empty module: no units, 8 bytes. The worker accepts that. The report
checks each row again by its own copy of the rule, which demands units, and stops with "Missing same-job Prepared
execution report". Run 51857799888 (9899689e99, 2026-12-25) measured every test and lost its report, one check after the
one that #9521 repaired. The website keeps its old figures until a full run writes its report.

## Implementation Plan

As in #9521: one rule in `scripts/test262-prepared-request.mjs`, `unitsMatchBinary`, asked by the worker and by the
report. The worker also asks whether the source is empty, which the report cannot see. The copy in
`scripts/test262-compiler-path.mjs` goes away. Both errors of the report name the row's file, so the next such stop does
not need a search.

Accepted when a row with no units and an 8-byte module counts as a verified execution, units without sections and
sections without units are still refused, and a full run writes its report.

## Result

Test: "a program without a statement is a verified execution" in `scripts/test262-compiler-path.test.mjs`; `tests/issue-9215-lost-syntax-files.test.ts`
runs such programs through the worker. I compared
the report's other conditions on execution and frontend rows with those of the worker: no further one is stricter. The
first full run on main after the merge shows the rest.
