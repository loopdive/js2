---
id: 8566
title: "Compile time grows with the square of the number of element reads in a function"
status: ready
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [8369, 8563]
---

# Compile time grows with the square of the number of element reads in a function

Measured on main 6609241946 with `target: "standalone"`. "Ordinary" is `compile(...)`, "legacy" is the same with
`experimentalIR: false`, "Prepared" is `compilePreparedBenchmark(...)`. Compile times on a busy machine, so only their growth counts.

## Problem

A function of nothing but `s += a[0]; s += a[1]; …`:

| Reads | Ordinary | Legacy |
| --- | --- | --- |
| 200 | 0.8 s | 0.5 s |
| 400 | 1.6 s | 1.2 s |
| 800 | 5.9 s | 4.0 s |

From 400 reads on, twice the reads take more than three times as long. Generated code reaches such sizes. #8369 measured the
same on Prepared: 400 reads in one expression took 3.4 s before it and 7.5 s with it.

## Implementation Plan

Profile 800 reads on the ordinary and the legacy path, and 400 in one expression on Prepared. Look for proofs that walk the
whole function again for every read. Done when twice the reads take about twice the time up to 1600.
