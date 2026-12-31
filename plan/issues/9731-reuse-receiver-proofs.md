---
id: 9731
title: "Reuse receiver guards and forward stores into typed calls"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 8102]
---

## Implementation Plan

In cursor-method-tags.ts and method-region.ts, share the live method guard and
check the current bag when replacement can install a disjoint record. Only plan
markers for helpers that can share inherited probes. In passReceiverWrittenValues
keep harmless local copies and reject parameter writes and scratch uses. In
planTypedContextCall accept a projected code test with a separate carrier guard.
Require exact parser results and exercise fallback after prototype replacement.

## Results

Warm Acorn 8.16.0 self-parse on Node 24.24.0, standalone Prepared IR O3,
source loaded separately, no PGO. Six rotated processes, 100 warmups per lane,
48 alternating blocks of two parses per lane per process. Median wall / thread
CPU in ms for V8 3.372 / 3.363, main 8.503 / 8.478, shared guards 8.435 / 8.408,
plus forwarding 8.418 / 8.396, combined 8.367 / 8.348. Paired wall −1.99%
(5/6 groups, −3.61% to +0.53%), CPU −1.87%, duplicate control +0.38% wall.
Combined wall IQR 8.175–8.652 ms, paired 2.494× V8. Module 1,594,289 → 1,594,609 bytes.

Separate instrumentation in updateContext, shared guards to combined, counted
41,886 → 0 literal field reads via helper and 21,206 → 0 general gets.
TurboFan instructions grew from 7,768 to 9,608 bytes in this function.
Both timed modules rebuilt byte-identically after syncing main.

Raw and O3 passed 23 exact ASTs, 41,890 tokens including EOF, two API checks
and 522 mutation cases. Twelve focused suites had the same five failures on
both branches (cursor guards, inherited pairs, receiver arguments, ASCII token
region and nested receiver fields). 90 passed here and 88 on main.
