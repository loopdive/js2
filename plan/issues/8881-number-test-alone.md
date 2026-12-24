---
id: 8881
title: "Prepared path: ToNumber of an untyped value tests for a Number alone at the site"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-24
assignee: ttraenkler/claude-octane
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [7777, 8474, 8835, 8882]
---

# #8881 — ToNumber tests for a Number alone

`x & 255` on an untyped `x` tested five kinds in one condition (string, Number, Boolean, undefined, null) to take the
primitive unboxer, which then tested for a Number again, and called the shared conversion for objects and functions. Every
arithmetic and bitwise operand on untyped values paid for that.

## Implementation Plan

`toNumber` in `dynamic-value-chains.ts`: the site tests for a Number alone and unboxes it. The shared function
(`__to_number_slow`) converts every other kind, the primitives included. Where the program cannot share the conversion (it
holds Symbols), the other kinds are converted at the site, after the test for a Number.

**Acceptance:** node's answers for every pair of kinds, the left operand converted first; one test and one call at a site.

## Result

Bytes, main 685d94bc61 to this change: crypto 436,431 to 423,488, richards 214,119 to 212,886, deltablue 246,819 to 244,382.
CPU time per run, 2026-12-24, load 20 to 50: crypto 197.9 to 197.6 ms, richards 3,861 to 2,815 us (best of 4 processes), deltablue
5,028 to 5,406 us (best of 3). Two runs of one binary differ by up to 40 % here, so none of these is a proven gain in time.

Every program that converts an untyped value to a Number changes.
