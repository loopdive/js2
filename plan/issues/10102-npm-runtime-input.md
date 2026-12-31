---
id: 10102
title: "Explain unavailable npm measurements and omit incompatible static history"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: website
goal: npm-library-support
related: [10067, 8054]
---

## Problem

The December 27 report disables static evaluation of Acorn's self-parse.
The chart still includes an older static result in its legend and axis.
That result used a different input contract. It obscures the two current
dynamic comparisons. A second issue affects benchmarks that failed
Wasm validation or required host imports. They show no specific reason.

## Implementation Plan

1. In `website/components/npm-compat-chart.js` recognize the skipped
   lane with the generator's explicit runtime input requirement. Omit
   that static series from the combined chart, keep the reason in the
   details and retain both dynamic series. Ordinary skipped or failed
   measurements still allow dated history.
2. Give host import and validation failures distinct labels. Only render
   fixed strings. Ignore stale ratios on unmeasured records.
3. Exercise card labels, SVG, legend and counts with the real component
   in `tests/issue-10067-npm-coverage-view.test.ts`. Check that ordinary
   skips remain neutral and raw process details never become markup.

## Acceptance

The report and history stay unchanged. When runtime input is required,
the static card explains the missing result and the comparison chart
shows the dynamic series on their own scale. Other skipped measurements
and existing compilation path markers retain their previous behavior.
