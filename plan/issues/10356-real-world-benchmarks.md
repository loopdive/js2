---
id: 10356
title: "Check application outputs before measuring JS2 against Node"
status: done
completed: 2026-12-28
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

The 28 December 2026 verification snapshot at `website/public/benchmarks/results/applications.json` covers all seven workloads. Acorn, Hono, both JSON cases and 128 React renders agreed with Node on both targets. Both builds of Zod and the combined API threw at module initialization. The website retains those four failures. No speed claims are based on this run.

Reproduction commands and measurement boundaries are in `benchmarks/applications/README.md`. The manual workflow retains the report even if a program fails.
