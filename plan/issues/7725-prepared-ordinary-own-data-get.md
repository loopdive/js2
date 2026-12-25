---
id: 7725
title: "Read a verified own data entry directly in the standalone realm"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-03
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
goal: ir-full-coverage
related: [7721]
---

# Read a verified own data entry directly in the standalone realm

## Source and verification

Session B measured the original Prepared Standalone change on 3 December 2026.
Of 6,631,948 realm Get calls in one warm Acorn self-parse, 5,138,950 hit
an own data entry at the slot hinted by the input key. Against the local
stack through #7723, the O4 warm medians changed from 419.38 to 364.04 ms
and from 434.99 to 375.55 ms in the reverse run.

The standalone change builds directly on PR #7788 (`2910a443ba17`),
which provides the exact-key and slot-mask helpers used in the guard. A fully initialized realm can return a live own data
entry from the receiver's current table. On a miss, the existing Get retains
its original receiver. String wrappers and identity-only objects take that
same lookup. The December 3 timings apply to the historical compiler.

The kernel tests exercise displaced types, first-use initialization,
distinct equal-text keys, collisions, table growth, collection, descriptor
replacement, deletion, and data set to undefined. A diagnostic copy with
a trapping general lookup distinguishes fast hits from misses. A Prepared
source test compares an inherited getter's receiver with Node after an
own data property is deleted.

## Matched measurement on the current integration

On 4 December 2026 the control used source tree `8dc7237df232`, including #7788.
The candidate applied the same three production-file changes from
`4ec3ed03c5a9`, originally developed on integration commit `e697b77b4c81`.
Both compilers ran the same checked-in driver on Acorn 8.16.0. All 23 ASTs
matched the native parser in raw and optimized Wasm. Each module imported
nothing, and neither compiler reported an abort body.

| Warm self-parse median (ms) | Forward | Reverse |
| --- | ---: | ---: |
| Prepared control | 340.392 | 459.313 |
| Prepared with the own-data guard | 310.995 | 416.940 |
| Direct Wasm | 82.604 | 115.377 |
| Native JavaScript on V8 | 4.714 | 5.577 |

Node 25.9.0 ran four lanes in opposite starting orders, each with 22 warmups
and 20 balanced blocks of two self-parses per lane. All lanes took longer in
the reverse run. Over the 40 paired blocks the guard reduced median elapsed
time by 9.14% (95% bootstrap interval 3.66–11.16%) and parser-thread CPU
time by 9.21% (5.86–10.69%). The intervals resample paired blocks separately
within each run. These figures describe this machine and benchmark.

| Build or startup phase | Control | With guard |
| --- | ---: | ---: |
| Source compilation (s, one build) | 562.99 | 517.13 |
| Binaryen O4 (s, one build) | 158.25 | 158.80 |
| Process/harness startup (ms, forward / reverse) | 32.07 / 29.17 | 26.33 / 34.20 |
| Wasm module compilation (ms) | 15.22 / 18.72 | 13.98 / 16.19 |
| Instance initialization (ms) | 36.26 / 32.50 | 28.36 / 43.74 |
| First parse (ms) | 1143.32 / 1423.72 | 895.19 / 1205.11 |

Raw size increased from 7,081,662 to 7,081,809 bytes. Only one of 1,081
function bodies changed. The optimized module grew by 135 bytes, from
6,533,665 to 6,533,800. Both builds used the project's O4 profile with
names preserved and Binaryen's unsupported flatten pass omitted for
standardized try_table. Their SHA-256 values were
`00615290c8fbfc726ca26888e372b9e495da0f4e10b5abba61e7a249c7e157f2` and
`95646965dccdc2f97a383e151772bc8dcf40ee5b18240f14c2b3e311a3ef7e4a`.

An additional raw/O4 witness replaced a warmed method with another
function and then a throwing accessor. It deleted the shadow and changed
the inherited getter. Both versions returned the same result as Node and
preserved the exception object. Replacing the fixed `Object.keys` and
reading an unmodelled RegExp prototype property both reached the
existing refusal in raw and O4.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7822 (`c928313f3d`, 2026-12-04).
