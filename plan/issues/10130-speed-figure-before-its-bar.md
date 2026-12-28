---
id: 10130
title: "The speed figure of a benchmark stands before its bar"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: xs
feasibility: easy
reasoning_effort: low
task_type: bug
area: website
goal: performance
related: [9457, 10056]
---

# #10130: the speed figure stands before its bar

## Problem

The figure stands behind its bar. The figure of the cold run is then next to the bar of the warm run and looks as if it
belonged to that one.

## Implementation Plan

- `website/components/benchmark-bar.js` draws every bar of both pages, so the order changes there alone: figure, bar.
  The scale above moves with the bars, and the figure starts where the title of its column starts.
- On a phone, the change over time of a middle row stood further left than in the other rows, because its cell kept the
  width of the wide layout (`benchmark-table.css`).

## Result

Checked in Chromium on the homepage and the benchmark page, 1300 and 390 pixels wide. Test: `tests/issue-9457.test.ts`.
