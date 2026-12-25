---
id: 9481
title: "The benchmark page shows every series in one table form, with the trend in each row"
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
related: [9435, 9456, 9457]
---

# #9481: the benchmark page shows every series in one table form

## Problem

`website/public/benchmarks/performance.html` showed its series in four different forms: tables, animated charts, columns
of source code and a separate grid of trends. The trend of a program stood far from its figures, sections had boxes, and
the page did not look like the homepage. Each table and chart had its own scale, so equal bars meant different speeds.

## Implementation Plan

- `benchmark-programs.js` turns every published file into the same shape: groups of programs with lanes
  `{ build, cold, warm, size, trend, problem }`. It reuses the rows of `benchmark-speed-data.js`.
- `<benchmark-table>` (`benchmark-table.js`, `.css`) draws every section: cold left, warm right, a small trend line and
  the change since the first run. A program opens to show its source and a larger trend.
- `benchmark-trend.js` draws both trends as monotone cubic splines, which never pass beyond a measured value. It replaces
  `benchmark-trends.js`. Only runs of today's compiler path count (#9456).
- `benchmark-bar.js` holds the bar, its scale and its colours, for the homepage (`<benchmark-speeds>`) and the benchmark
  page. The scale is linear up to V8, and beyond it every doubling adds the same length, up to 64 times. So no bar is cut
  and the line for V8 stands at the same place in every table.
- The source is read from the file that is timed, instead of a copy in the page.
- Removed, because nothing uses them any more: `perf-benchmark-chart.js`, `wasmtime-benchmarks.js`, `benchmark-tints.js`
  (now in `benchmark-bar.js`) and the view `all` of `<benchmark-speeds>`. With the old chart goes its button "Run Browser
  Benchmark".

Acceptance: every series of the old page is on the new one, with warm and cold; links from the homepage still work; no
horizontal scrolling at 390 px.

## Result

The page is less than half as high as before (7,954 instead of 20,074 px at 1280 px width). Octane, the optimizer
comparison, Wasmtime and eval have no trend, because CI keeps no history for them.

Tests: `tests/issue-9457.test.ts`, `tests/issue-9456-benchmark-trends.test.ts`, `tests/issue-1764.test.ts`,
`tests/performance-page-benchmark-sources.test.ts`, `tests/issue-9435.test.ts`.
