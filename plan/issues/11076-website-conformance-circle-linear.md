---
id: 11076
title: "Website: the conformance circle shows linear memory, the other targets are a line below"
status: done
sprint: current
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
goal: npm-library-support
related: [11021, 9212, 9303]
---

# #11076: one conformance circle

## Problem

The project lead on 2027-01-02: "The conformance circle percentage should only show the wasm linear target and a brief
footer clarifying the numbers for the other targets." While all targets are shown, the homepage, the conformance report and
the blog had a circle for each of the three.

## Implementation Plan

- `t262-target-donut.js` (before: `t262-target-donuts.js`): one circle. It shows linear memory, or the target that the
  visitor chose for the website. A line below gives the other shown targets for the same selection (edition, strict mode,
  Annex B), with the counts, because the shares alone can round to the same figure.
- Left as they are: WasmGC has the longest history and stays the thick line of the trend, the details below the circle on the report page start with WasmGC, and the circle rounds 99.998% to
  100.0%, with the counts beside it.
- The layout for several circles beside each other goes from the homepage and the report.

Acceptance criteria:

- [x] One circle on all three pages, linear memory unless another target is chosen, and the line for the others.
- [x] Quality: one rule for which counts belong to a selection (`summaryOf`), for the circle and the line.

## Verification

`tests/issue-9212.test.ts` (homepage), `tests/issue-9303.test.ts` (blog). Looked at in Chromium at 1300 and 390 px with the
published figures.
