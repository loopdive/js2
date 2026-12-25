---
id: 9291
title: "The npm packages page no longer offers the retired JS host"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
task_type: feature
area: website
goal: developer-experience
---

# #9291 — remove the JS host toggle from the npm packages page

## Problem

The performance history had a switch between "JS host (ended)" and "Standalone". The JS host was retired on
2026-10-12 (#6979). Project lead, 2026-12-25: remove the JS host toggle on the website. The test262 pages lose theirs
with #9212.

## Implementation Plan

- `website/components/npm-compat-chart.js`: remove the switch, the hidden JS host chart and speed figure of each card,
  and the `target` parameter that chose between them. The page draws what the Standalone view drew.
- `website/public/npm-compat.html`: the explanation no longer mentions the switch.
- The published history file keeps its old JS host points.
