---
id: 9457
title: "Cold bars are blue on the left, warm bars red on the right"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
goal: performance
related: [9435]
---

# #9457: cold bars are blue on the left, warm bars red on the right

## Problem

#9435 replaced the coloured bars of the homepage with thin white ones and put warm before cold.

## Implementation Plan

- `<benchmark-speeds>` draws the bars of the earlier charts: 28 px high, rounded, a gradient in blue (cold, left) or red
  (warm, right), one line for JavaScript through all rows, the figure right of the bar.
- The colours move to `website/components/benchmark-tints.js`. `perf-benchmark-chart.js` reads them there instead of
  holding its own copy, so both elements stay alike.
- All bars of a table share one scale, so that cold and warm can be compared.
- The homepage groups are full-width boxes again.

## Result

The homepage and the tables and Wasmtime charts of the benchmark page show cold left and warm right. On a phone the
name of a program is above its two bars.

Test: `tests/issue-9457.test.ts`.
