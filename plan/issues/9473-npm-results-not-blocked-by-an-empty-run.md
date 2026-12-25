---
id: 9473
title: "The npm results of a run are not blocked by a nearly empty one"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ci
goal: performance
related: [9435]
---

# #9473: the npm results of a run are not blocked by a nearly empty one

## Problem

The cold times of the npm packages (#9435) were measured by two runs on 2026-12-25 (51800579137 and 51802402660) and
published by neither. Both times the slow lane (react-dom and lit) published first and its pull request (9286, 9295)
blocked the fast lane with the 22 other packages, whose result was dropped.

The slow lane should take hours. But nearly every merge supersedes its waiting react-dom row. The lane then holds only
lit, which finished in 10 minutes, before the fast lane's typescript (13 minutes).

## Implementation Plan

- lit loses `longPole` in `tests/dogfood/npm-compat-catalog.json` and runs in the fast lane. It took about 40 minutes
  when the lanes were split and takes about 10 now.
- The slow lane is react-dom alone. When its row is superseded the lane has no report and publishes nothing, which
  `npm-compat-promote.yml` already handles.
- A gate on the result of the measure job is no option: it once dropped a finished lit result (see the comment above
  `refresh-fast`).

## Result

`node scripts/list-npm-compat-packages.mjs` lists lit as fast and react-dom as the only slow package.
Test: `tests/npm-compat-partials.test.ts`.
