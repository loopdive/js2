---
id: 11079
title: "Website: the message of a failed benchmark is collapsed"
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
goal: performance
related: [11024, 11077, 11080]
---

# #11079: collapsed messages of failed benchmarks

## Problem

"If one does not succeed the error message should be collapsed by default" (Thomas, 2027-01-02). The Octane table printed
clang's whole stack dump, some forty lines, in ten rows.

## Implementation Plan

- `benchmark-speed-data.js`: a failed row has a `problem` of a few words and the message in `error`.
- `benchmark-bar.js`: `problemCell`, the one cell for every lane without a speed. With an `error` the few words open to it.
- `benchmark-rows.js`, `benchmark-speeds.js` and `benchmark-applications.js` use it in place of a cell of their own.
- Acceptance: on the benchmark page and the homepage no message is open at first, and a click shows the whole message. A
  short reason ("No program was measured in every build shown", "15 min limit") stays as it is.

Test: `tests/issue-11079-collapsed-errors.test.ts`. Viewed in Chromium at 1300 and 390 px.
