---
id: 9154
title: "The test262 trend graph shows the JS host and direct codegen behind the IR path by default"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: website, test262
goal: developer-experience
sprint: current
horizon: s
es_edition: n/a
related: [6979, 7656, 8924]
origin: "2026-12-24, project lead: show the other paths in the background still and remove the redundant pass-rate section"
---
# #9154 — Every path on the trend graph

## Problem

- On the default (IR) view the graph has no JS-host line: its history is asked for
  under `results/ir/`, where no such file exists (404), so the legend says "no
  history yet". March to August is a line at zero, which no run measured.
- "Test262 pass rate by compiler path" above the graph repeats the donut and the
  graph, and names a development build of 3 December.

## Implementation Plan

- `website/components/t262-conformance-trend.js`: read the JS-host history from
  the direct path's files in every view; start each standalone line at its first
  measured run; name each lane's newest figure, commit and date in the legend and
  link the other path's entry to its detailed view.
- Remove `t262-path-comparison.js`, its uses on both pages, its tests and
  `t262ViewState.selectIr`, which only it used.

## Acceptance criteria

- The default view of the homepage and of the report draws all three lanes.
- Each lane's commit and date stay visible.
- `tests/issue-9154.test.ts` renders the default view with all three lanes;
  `scripts/website-ir-view-state.test.mjs` and the trend tests pass.
