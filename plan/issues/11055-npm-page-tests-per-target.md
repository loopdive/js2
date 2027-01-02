---
id: 11055
title: "Website: the npm page shows a package's test results for each compile target"
status: done
sprint: current
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
goal: npm-library-support
related: [11020, 11021, 11027, 11048]
---

# #11055: test results for each compile target on the npm page

## Problem

"The page should not be limited to one target" (Thomas, 2027-01-01). Each package has a line of speeds for each target, but
one test score, for WasmGC. #11048 adds `tests.targets.linear` and `tests.targets.native` to the report.

## Implementation Plan

- `npm-compat-data.js`: a lane of a package gets the `tests` of its build. Nothing changes for a report without `targets`.
- `benchmark-rows.js`: a lane can have `tests` of its own, which stand in its row. Otherwise the program's stand once.
- `npm-compat-details.js`: a score for each build, and a row for each other build in the opened package.
- What is known for WasmGC only says so: single scores and the totals.

Acceptance: the target switch shows the score of the chosen target; a build that was not tested says so; a report without
`targets` loses nothing.

## Result

As planned. Checked in Chromium at 1300 and 390 px with the live report and made-up scores for the two other targets, because
no published report has them yet. The real ones come with the first refresh of the npm page after #11048.

The totals above the table stay about WasmGC: the other targets are only measured for the popular packages.

Test: `tests/issue-10067-npm-coverage-view.test.ts` ("shows the tests of each build beside its speed").
