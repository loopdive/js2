---
id: 10540
title: Share allocation checks in large straight-line groups of fixed records
status: done
sprint: current
assignee: ttraenkler/codex
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

A saved linear module for TypeScript's createTypeChecker contains 3,329
ordinary constructor calls outside loops. In its final instruction stream
508 groups contain at least two adjacent constructors, including 340 pairs.
At most 870 space checks in those groups could be shared. This is a static
count. It does not show how often those instructions run.

Extend the existing adjacent-block pass from #10490 to straight-line code
that repeatedly allocates fixed records. Keep small sequences unchanged.
Use the same constructor registration, size calculation, address placement,
allowed instructions and page limit as loops. Preserve the order of stores,
headers, tags and source positions. Do not group through possible effects,
traps, calls, releases, branches or memory observations.

Measure the lowered code, native executable and run time of a closure factory
against the unmodified compiler. Compare a small control. Exercise both
backends, memory growth, a size limit and effect barriers. Only keep the
extension if it improves the target case.

## Implementation

Only fuse a fixed record creation, a local tee and an enclosing fixed
record creation where the address supplies the last field. Require eight
non-overlapping uses of the same pair in a sequence and cap the combined
signature at 32 parameters. The shared constructor returns both addresses.
It initializes the same headers and fields in the same order. If either
record might need memory growth, run the two original constructors so the
first write survives even when the second allocation traps.

The existing registry now computes fixed block sizes once. The allocator
shares the available-space test with reserve. Function lowering finishes
each sequence in one place. Loops keep the existing grouping rule.

Replaying the matching rule over the saved TypeScript module's final
instruction stream found 73 sites in five constructor pairs inside
`createTypeChecker`. This is a conservative slice of the 870 potential
checks. There is no end-to-end TypeScript timing for this change in isolation.

## Verification

62 tests passed with `IR_VERIFY_ALLOC=1` across #8381, #9205, #10490 and
#10540. New cases cover writes through aliases, nested branches, overlapping
triples, a call barrier, short runs, memory growth and the bytes left after
a failed second allocation. Scoped TypeScript 7, Prettier and Biome lint
passed. No Test262 run.

## Measurements

Compared with `94a46f0ef3149f79b0cc4a5e352afe3d1af589d2` on Apple Silicon.
A JavaScript factory creates 96 functions, each incrementing its own captured
variable initialized with the argument plus its index. An array holds the
functions and the argument selects which one to call. The Prepared IR
benchmark compiler used linear memory and open lane width. All calls with
arguments 0 through 299 returned the expected result. A four-function control
produced identical Wasm.

| 96 closures | Before | After |
| --- | ---: | ---: |
| Raw Wasm bytes | 125,445 | 125,384 |
| ARM64 executable text bytes | 182,020 | 165,832 |
| Native warm call, first series | 2.082 µs | 1.855 µs |
| Native warm call, reverse series | 1.357 µs | 1.174 µs |
| Linear Wasm warm call on Node 25.9.0 | 2.019 µs | 1.759 µs |

For native execution the same process loaded both LLVM builds as libraries
and alternated their calls in batches of 1,200 after 4,800 warm-up calls.
Each batch checked its checksum. Reversing library order gave two series
of 96 pairs each. The new code won 131 of 192 pairs with a median time
reduction of 11.51%. The host was shared and absolute times varied.
Linear Wasm won 21 of 24 process pairs with a median time reduction of 12.74%.
That run used 5,000 warm-up calls followed by eleven batches of 500 calls.

A broader attempt to apply the loop rule added 1,120 Wasm bytes in the
same factory. The shared constructor avoids that increase and preserves
partial writes on allocation failure. Single build times under varying
load were inconclusive. The Prepared compile took 1.83 then 3.76 seconds,
and the native build 2.96 then 4.18 seconds. The identical small control
also varied from 1.32 to 2.85 seconds for the Prepared compile.
