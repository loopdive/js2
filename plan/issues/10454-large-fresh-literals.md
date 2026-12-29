---
id: 10454
title: Build large fresh object literal tables without a tail of individual definitions
status: done
sprint: current
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [9860, 10433, 10443]
---

## Problem

The TypeScript 5.9.3 program in the [December 29 npm experiment](https://github.com/loopdive/js2/pull/10241)
constructs a checker with 174 unique keys and a program with 80.
A comparison of the source and raw Wasm from `eb25f229f05c` found
the first 32 keys of each in a precomputed table. The remaining
142 and 48 compiled as individual data property definitions.
The counts belong to that revision and require a new measurement
after the recent closure and array changes.

## Implementation Plan

1. Give fresh literals a bounded table budget independent of class
   field runs. Keep the existing limit for class fields, which also
   emit a fallback copy. Use the existing table growth rule in
   `src/backend/wasmgc/program/literal-tables.ts` to choose a bound of
   256 slots (179 properties). Derive capacity once at emission and
   remove the intermediate table wrapper shared by literals and fields.
2. In `src/backend/wasmgc/program/fresh-literal-definitions.ts`,
   keep duplicate detection efficient for long sequences. Preserve
   receiver ownership checks, property order, hash collisions, calls,
   overwrites and exceptional exits. Keep short runs free of extra
   allocations and index the names only when the prefix gets long.
3. Extend `tests/issue-9860-literal-call-values.test.ts` to verify that the
   optimized path fires past 32 keys and stops safely at the new
   bound or a disqualifying operation. Compare observed results
   against Node with a setter, an exception and duplicate keys.
4. Measure the large and ordinary cases with the same compiler options
   before and after the change. Verify the affected Test262 cases,
   TypeScript output, code size and end-to-end execution separately.

## Isolated measurements

On December 29, Node 25.9.0, standalone WasmGC without wasm-opt,
compared with `058b64bec997`. The two large factories use the names
in source order from TypeScript 5.9.3. Each call creates an object from
three rotating numeric values, retains it and reads three fields.
`Object.keys` checks its width outside timing and makes the ordinary
property table observable. Without that check the compiler emitted
structs on both revisions. This measures the factories in isolation.

| Keys | Individual definitions before → after | Median ns before → after | Paired time change | Faster batches |
| --- | ---: | ---: | ---: | ---: |
| Checker (174) | 142 → 0 | 2,982 → 741 | −75.72% | 64/64 |
| Program (80) | 48 → 0 | 965 → 303 | −69.13% | 63/64 |

Two processes alternated execution order. Each ran eight warmup and
32 measured batches of 1,024 checker or 2,048 program operations.
Every batch matched the native JavaScript checksum. Their combined
raw Wasm module grew from 92,160 to 93,161 bytes (+1,001). A separate
three-key control stayed byte-identical at 63,231 bytes.

The matcher reuses `PackedCode.isLocalAccess` to check the owner and
indexes key text only from the 33rd definition. In 32 paired batches
per length (1, 3, 8, 16, 24 and 32), the median matching time changed
by −3.8% to −1.0%. An earlier cutoff after 16 increased the median at
24 by 3.6%. Both class runs and literal prefixes now pass their entries
directly to the emitter, which doubles capacity only as needed.

## Validation

All 13 tests in the four focused suites passed on Node 25.9.0 after
integrating `8a85a4a912da`. WasmGC and Linear matched Node on key
order, collisions, an inherited setter, a late throw, overwrites and
adding another key after construction. In the emitted WasmGC code,
179 unique keys filled one 256-slot table. At 180 keys just the last
definition used the ordinary helper. Repeating the first of 33 keys
left one ordinary definition. A duplicate after 80 keys and its
successor left two. The class initializer still used a 64-slot table.

On `b90661da2593`, the same selection of 31 Test262 object and
property cases passed before and after the patch on each backend.
Each run verified 29 IR executions and two expected parse errors.
No binary size changed in that selection. The generated-code tests
above exercise the larger tables directly.

## End-to-end TypeScript experiment

The isolated compiler snapshots both used `058b64bec997` plus the
[direct read change](https://github.com/loopdive/js2/pull/10241)
at `19d8d548ba4f`. Only the two literal lowering files changed.
The candidate used the same source patch as this branch. Neither
snapshot contained the grouped constructor write experiment.

The dynamic npm workload transpiles a short program with a varying
comment via TypeScript 5.9.3. All 49 warm processes returned matching
batch checksums. On instrumented copies of the unoptimized modules,
all 143 full outputs agreed with Node. Over a further 700 calls each,
ordinary data definitions fell from 245 to 47 per transpilation.

| Engine | Warm µs per call | Cold process ms |
| --- | ---: | ---: |
| Standalone WasmGC O1, before | 258.35 | 259.39 |
| Standalone WasmGC O1, after | 241.51 | 256.82 |
| Node 25.9.0 | 122.28 | 143.13 |
| Bun 1.5.0 | 62.25 | 171.17 |
| Executable built with Bun 1.5.0 | 36.29 | 14.61 |

Warm values are the medians of seven process means, each with 8,000
warmup and 6,000 timed calls. Execution order rotated across those
five arms and both O0 modules. The candidate won 5/7 O1 pairs, with
high variation (−14.93% to +45.62% in elapsed time). To control for
concurrent machine load, two more processes each loaded both O1
modules, reversing the load order and alternating which ran first.
After 12,000 warmups per module, the candidate won 16/20 blocks of
800 calls in each process. The median paired time fell 2.75% and
2.51% respectively. These results apply to the short npm workload.

Cold values are medians of three fresh processes. Candidate medians
were 43.13 ms for Wasm compilation, 54.70 ms for instantiation,
0.001 ms for explicit init, 122.76 ms for the first transpile and
37.26 ms for the remaining process and harness work. The medians
are independent. O1 size fell from 54,299,618 to 54,289,735 bytes.
One compiler invocation per variant took 1,030.34 and 1,056.24 s
including 42.41 and 42.21 s in wasm-opt. That single comparison
cannot establish a compile-time trend.
