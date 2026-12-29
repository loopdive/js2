---
id: 10416
title: Keep numeric typed array tables when the surrounding objects use general storage
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [10028, 10098, 10261]
---

## Problem

The analysis rejects a typed array if an unknown object could change an inherited
`length` or `undefined` property, even when only numeric element keys reach it.
The typed array's integer-indexed operations answer numeric keys, including
out-of-range keys, without looking up those two names on a prototype.
Separately, the cost of specializing unrelated classes can discard all the
array proofs. Raising the class threshold would affect programs that gain
little from changing how they represent objects.

## Implementation Plan

- On 2026-12-28 compare the unchanged entities 9.0.0 runtime-input driver
  against main at `33a4c3c0` with Node 25.9.0 arm64. Check both raw and O4
  module hashes, dynamic inputs and the same answers as Node. Alternate the
  module order over eight processes of 144 timed groups. Track CPU, elapsed
  time and size independently.
- In `analysis/object-flow/number-memory-uses.ts` defer the prototype requirement
  to uses that can depend on named members. Keep existing refusals for unknown
  keys, escapes, mutation, calls, and observations through aliases. Preserve
  the ordinary analysis of missing elements and the property they may name.
  In `proven-arrays.ts` report whether typed memory survives the fixed point.
- In `classes/sealed-facts.ts` and `sealed-program.ts` retain the typed memory
  query alone if the cost heuristic declines whole-class specialization and
  uses are known. Pass it through the dynamic contracts and provenance with the
  existing storage implementation. In `arrays/number-memory-access.ts` and
  `typed-array-allocation-lowering.ts` use the same representation for allocation
  and access. Leave receiver proofs, ordinary arrays and the cost limits alone.
- Add controls in `tests/issue-10416-numeric-table-storage.test.ts` for direct
  numeric reads, a table passed through an object, inherited properties,
  missing keys, aliases, side effects and untracked uses. Check emitted
  operations, results on WasmGC and Linear, existing typed array cases and
  compiler checks. Reject any approach that trades correctness for speed.

## Initial measurement

A local diagnostic on this main found two numeric tables. The ordinary
cost test sees 111 general accesses against a limit of 26. With an isolated
typed storage proof, the paired median elapsed time improved by 6.11%
(909 of 1,152 groups), with 138.60 ns for main, 130.26 ns for the experiment
and 33.38 ns for Node. Both benchmarks received inputs only after compilation.
The O4 binaries measured 545,637 and 542,380 bytes. This was an experiment.
The final implementation must be measured independently.

## Implementation Summary

Numeric element uses no longer need a proof about unrelated named
properties. The existing fixed point still rejects observable named accesses
and escapes when their safety is unknown. A single array shape builder and
storage choice serve allocation and access, even if the cost rule declines
class specialization. The thresholds are unchanged.

On 2026-12-28 the final patch and main at `6babacd8` both matched the native
`entities` 9.0.0 answers for 35 seed and length combinations per process and
all warm and measured groups. Both O4 WasmGC modules have zero imports.
Node 25.9.0 on arm64 supplied the inputs at runtime. Eight processes alternated
module order, each with 36 warmup and 144 measured groups. Order within
groups rotated across all three implementations.

| Median per operation | main | This change | Node |
| --- | ---: | ---: | ---: |
| Warm elapsed time (ns) | 137.443 | 129.666 | 33.469 |
| Thread CPU time (ns) | 137.667 | 130.000 | 33.667 |
| O4 module (bytes) | 545,637 | 542,380 | n/a |

The paired median elapsed time decreased by 5.66%. The change won 1,026 of
1,152 groups and all eight process medians. CPU time fell by 5.65%. The
module shrank by 3,257 bytes at O4 and 3,438 bytes before optimization.
The warm benchmark excludes compilation, instantiation and initialization.
The result is specific to this workload and reaches 0.258 times Node speed.

Six regression tests compare both WasmGC and Linear with Node and inspect
the IR. The 195 related typed array and cost heuristic tests passed before
the main update. The new cases and 33 related cases passed again on the
updated base. Type checking, formatting and lint passed. The full Test262
suite was not run locally.
