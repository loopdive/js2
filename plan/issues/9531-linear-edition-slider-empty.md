---
id: 9531
title: "The homepage's edition slider is empty for linear memory although its figures are published"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
task_type: bug
area: website
goal: test-infrastructure
sprint: current
related: [9212, 9507]
---

# #9531 — the edition slider for linear memory

## Problem

`/?backend=linear` shows the total for linear memory, but the slider below it says "No measurement by ECMAScript edition
is available yet". The edition file is published, and the report page shows it.

The homepage names the slider's file only after the report has loaded. Until then the slider loads its default,
`test262-editions.json`, which no longer exists for the new compiler path. When that 404 arrives after the real file,
its error handling erases the slider. WasmGC has the same race and usually wins it.

On the report page, the label "All of test262" at the end of the slider is cut off at the window's edge.

## Implementation Plan

- `t262-charts.js`, `T262EditionTimeline`: it loads nothing without `src`, and a load whose `src` was replaced draws
  nothing. The default file goes; the slider's two users both name one.
- The last label ends at its line instead of being centred on it.

Acceptance: `tests/issue-9531.test.ts`; both pages with both backends in a browser at 1200 px and 390 px.
