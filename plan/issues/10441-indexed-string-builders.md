---
id: 10441
title: Avoid intermediate strings for indexed string builders
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

A word built by appending indexed units of a string can cost one substring
and one concatenation per turn, even when only one unit is read. In the
12-unit control, 100,000 calls took about 14 ms native, 7.6 ms on V8 and
2.2 ms on Bun AOT. JS indices outside the own string properties can invoke
arbitrary code.

## Implementation Plan

Use the neutral IR before dynamic property reads expand. Keep the loop
proof in src/ir/analysis and the guarded rewrite beside the existing loop
transforms in src/ir/program or src/ir/passes. Share the slot and counted
loop checks with existing code, reuse the numeric IR builders and the
normal read operations. Remove duplicate proof or construction logic at
the integration point. Avoid any new backend-specific implementation.
Apply only to a private accumulator and proven own units with no other
observable work. Keep the original program for any unknown case.

Compare output with Node for changing inputs, UTF-16, invalid positions,
non-integers and extra uses. Measure a second unseen variant, code size
and a negative control alongside the original loop. Require focused
modules, no new budget grants, type and allocation checks and a fresh
review.

For an index of the form (offsets + i) % period, use a single slice
of the repeated prefix of the string literal. The largest possible
start is period - 1. Cap both period and word length at 1024 units.
The guard checks each numeric offset independently to keep every
intermediate addition exact, regardless of grouping. Use the existing
memberBuffers integration point and the ordinary read loop on a miss.

## Result

Shared the initial-value and increment checks in loop-slots, and
the fallback predicate in integer-divisions with invariant hoisting.
cyclic-index proves the additive form and sums literal terms.
indexed-word emits the conditional slice through memberBuffers.
Independent review requested those shared checks, constant folding
and repeated calls on both sides of the guard. Re-review passed.

On macOS arm64, each row compares native executables built with the js2 CLI at 0df847d888 and the same compiler with the change, Bun 1.5.0 build --compile, and Node 24.24.0 running the same JS source. Median loop time in ms for 100,000 calls after 1,000 warm-up calls. The four engines rotate across 24 rounds in fresh processes. One preliminary round is discarded. Seeds come from argv and change each round. Build and startup are outside the timed interval.

| Workload | main | Change | Bun AOT | Node/V8 | Wins vs main | vs Bun | vs Node | File Δ (B) | Code Δ (B) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 12 letters | 12.213 | 0.438 | 1.886 | 6.323 | 24/24 | 24/24 | 24/24 | +320 | +3340 |
| 19 UTF-16 units | 21.678 | 0.413 | 11.960 | 31.298 | 24/24 | 24/24 | 24/24 | -16 | +3100 |
| Control with joined slices | 1.909 | 1.906 | 3.269 | 5.449 | 17/24 | 24/24 | 24/24 | +0 | +0 |

Every measured process matched both predicted checksums (352/352). A separate Python calculation uses UTF-16 units. The first loop appends 12 units from an 11-letter alphabet and reads a varying position. The second appends 19 units from the first seven units of a longer Unicode alphabet and reads positions 1 and 17. The control joins two slices and reads a varying unit. Its native text section was byte-identical across builds.

The two changed programs grew by about 3 KiB of machine code. A second run of 500,000 iterations in eight rounds confirmed both gains in all pairs. The 12-unit change took 2.182 ms against 62.233 ms on the base, 9.528 ms with Bun and 29.561 ms with Node. The 19-unit change took 2.163 ms against 110.883, 57.012 and 155.925 ms respectively. These are synthetic inputs. They do not measure npm package performance or build latency.
