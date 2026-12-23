---
id: 8563
title: "Compile time of constant chains and long sums grows out of hand in the range analysis"
status: ready
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [3760]
---

# Compile time of constant chains and long sums grows out of hand in the range analysis

Measured on main 6609241946 with `target: "standalone"`. "Ordinary" is `compile(...)`, "legacy" is the same with
`experimentalIR: false`, "Prepared" is `compilePreparedBenchmark(...)`. Compile times on a busy machine, so only their growth counts.

## Problem

| Function | Ordinary | Legacy |
| --- | --- | --- |
| `const c0 = 1; const c1 = c0 + c0; … ` up to `c19`, then `a[c19]` | 0.1 s | 10.4 s |
| the same up to `c16` | 0.7 s (first compile) | 1.2 s |
| a loop up to a sum of 100 constants | 2.4 s | 0.6 s |
| a loop up to a sum of 200 constants | 16.1 s | 2.1 s |

On the legacy path each constant more doubles the time. On the ordinary path, twice the summands take seven times as long.

## Cause

`staticIntegerRange` keeps no results where its caller passes no `known`, so it computes the range of `c0` once for every way
that leads to it. Two callers do that: `src/codegen/array-element-typing.ts:48` and `src/ir/numeric/fmod-selection.ts:38`.
The cause of the slow sums on the ordinary path is not known yet; #3760 does not change it.

## Implementation Plan

- Give both callers a memory for the length of one compilation of a function.
- Profile the sum of 200 names and fix what is asked again for every summand.

Done when a chain of 100 and a sum of 400 names each compile in less than a second on both paths.
