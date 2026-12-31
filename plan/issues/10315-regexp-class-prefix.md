---
id: 10315
title: Shorten repeated matching of sorted character classes in the Wasm RegExp VM
status: done
completed: 2026-12-28
updated: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
goal: npm-library-support
related: [10038, 10135]
---

## Problem

The published dynamic lodash, lodash-es and marked operations take
more time in standalone Wasm than on Node. A previous profile identified
the RegExp VM as a substantial cost. Native expression counts alone
do not establish which Wasm arm these operations use.

## Implementation Plan

Count actual class probes in emitted Wasm. Compare a check beside the
single-interval fast path, a shared early return in
src/runtime/wasmgc/values/regexp-vm-bodies.ts and an optional ASCII
bitmap. Check literal and dynamic tables against Node in
tests/issue-10315-regexp-class-prefix.test.ts. Measure warm time and
module size separately on unchanged npm operations.

## Implementation

Both `addClass` in the literal compiler and `classNode` in the dynamic
compiler sort and merge intervals. Keep the existing binary search
and its immediate return on a hit. When it pivots at interval one
(zero based) and the unit is below that interval, the only possible
match is in the first interval. Test both ends there and apply
negation. An empty table falls through without reading any interval.
The VM's one-interval arm, step accounting and table format stay
unchanged. A second class in the same pattern tests the offset for
literals, dynamic patterns and the separately linked engine.

The helper now uses the RegExp compiler's instruction builders for
locals, labels, loops and comparisons. A first experiment located
the last lower bound before testing the upper bound. An independent
review found that losing the early midpoint hit could make that
version 4.8 times slower on a synthetic 127-range table. I discarded
it. I also rejected a bitmap that added 20 bytes per multi-interval
class and a duplicate fast path at the call site.

## Local evidence on de20a6bef8b813, Node 25.9.0, 28 December 2026

Copies of the O4 WasmGC modules counted entries to the search loop,
including its terminating test. Counts cover eleven changing inputs at
seed 4381. Both builds returned 595 for lodash-es and 826 for marked.

| Workload | Multi-interval probes | Below second lower bound | Loop entries before | After |
| --- | ---: | ---: | ---: | ---: |
| lodash-es 4.18.1 | 2,024 | 2,002 | 5,214 | 2,618 |
| marked 18.0.2 | 2,238 | 673 | 7,589 | 7,138 |

The marked loop counts include 11 calls with a single interval in addition
to the multi-interval probes. The shared firstIntervalMatches predicate
in regexp-vm-arms.ts supplies the same bounds and polarity checks for
the one-interval arm and the pivot. Both O4 package binaries matched
the measured candidates byte for byte after this refactoring.

Warm timings used uninstrumented `standalone-dynamic` modules from
`scripts/generate-npm-compat-report.mjs`. For each package two sets of
six processes rotated two instances of each build and native Node in
balanced orders, alternating the initial order. Each discarded 120
batches and measured 500. A batch ran 440 lodash-es words and kebabCase
operations or 165 marked renders. Each instance also passed 84 prefix
checks over seven seeds. The oracle checks the published length
checksums. The timing runs do not compare rendered content.

| Workload | Base µs/op | Candidate µs/op | Node µs/op | Paired time saved | O4 bytes before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| lodash-es | 9.639 | 9.446 | 0.712 | 1.80% | 267,551 → 267,582 |
| marked | 20.947 | 20.970 | 2.710 | −0.60% | 968,707 → 968,738 |

Times are medians after averaging the two Wasm instances per batch.
Savings are medians of ten-pair group medians across the twelve
processes. Times varied significantly under concurrent compilation.
For marked the two identical-build controls differed by −0.68% and
+0.51%. The candidate gave a small overall slowdown on marked even
though it executed fewer loop iterations. It is still far behind Node.

An independent check resampled whole processes in 2,000 replicates.
The approximate 95% intervals for time saved were +0.75% to +2.26%
for lodash-es and −1.35% to +0.17% for marked. Reversing the initial
order produced two markedly different estimates for marked (−0.06%
and −1.31%). There is no reliable speedup for that package.

In a separate control I extracted both helper bodies by index and
verified the hashes against the counters. Across 31 alternating pairs,
a midpoint hit in 127 ranges cost 0.99× the base time, versus 1.09×
and 1.12× in three and four ranges. These are isolated hits. They do
not represent the distribution of units in the package workloads.

Thirteen focused Vitest files passed all 77 tests on the candidate,
covering WasmGC, Linear, separate linkage, Unicode, backtracking and
the step limit. A sticky slice sweep compared 104 literal programs
with Node across all BMP values and sampled astral values. All
7,835,568 match spans or misses agreed.
