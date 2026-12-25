---
id: 9456
title: "the performance trends on the benchmark page look frozen"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: bug
area: website
goal: performance
sprint: current
related: [9171, 9435, 8054]
---

# Performance trends that do not move

Reported on 2026-12-25: the trends at the end of `benchmarks/performance.html` no longer update.

`benchmarks/results/history.json` (main, 12:25Z) does get new points: five on 2026-12-25, after a gap since 2026-11-13
(#9171). The page hid them. It placed a run by its position in the list, so five new runs behind 517 old ones took the
last 1 % of the width. The old runs also measured the former compiler path, which cannot be compared with today's.

A run is published at most every 6 hours while the merge queue is busy (`main-push-queue-gate.mjs`). That stays.

## Implementation Plan

1. `website/components/benchmark-trends.js` picks the runs of today's compiler path, builds the series and draws them.
   The page keeps only the layout.
2. The code for the former path goes: the host-call lane, the segments per path and the markers between them.
3. The change of a program is that of its time relative to V8 in the same run. In absolute times it showed the runner:
   the same JavaScript took 0.24 to 0.33 ms in the five runs.
4. The scale starts at zero, so noise does not fill the chart, and a change under 10 % is grey.
5. The legend gets its colors back: `Object.assign` on a style sets no custom property.

Quality criterion: the page loses more lines than the module gains, and the series are tested without a browser.

## Result

The page shows the five comparable runs over the full width and names the first and the last. It has about 210 lines less.
Checked in Chromium with the published data.
