---
id: 10356
title: "Check application outputs before measuring JS2 against Node"
status: in-progress
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: testing
area: compiler
goal: performance
related: [9322, 10244]
---

## Problem

The existing Hono and React DOM performance probes cover registration and package loading. They do not measure route lookup or server rendering.

## Implementation Plan

Use one driver per application in Node and both standalone JS2 backends. Compare outputs before timing, retain failures, and publish the checked input counts with links to the raw data. Keep expensive timing runs independent of the merge queue.

## Results

See the application benchmark report and reproduction commands under `benchmarks/applications/`.
