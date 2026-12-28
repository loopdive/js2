---
id: 10296
title: Keep saved literal keys across branches that leave them unchanged
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: compiler
goal: performance
related: [9685, 9597, 9496]
---

## Problem

The fixed-field test on main 5bf1e38372d14e fails at the inspection of
constructor fills. The generated program saves the keys before a group
of conditional writes. The first fallback can see its literal. Later
fallbacks lose the same evidence at every preceding conditional. That
prevents the compiler from recognizing the complete group.

## Implementation Plan

In literalKeyRows in src/backend/wasmgc/program/literal-property-key.ts,
allow a preceding if only when neither arm assigns the key local.
Reuse writtenLocal and the packed traversal to catch both set and tee
at any nesting depth. Charge all inspected rows to the same 64-row
budget. Keep the unique parent rule and refuse to infer across a loop
header or exception handler. Do not duplicate the layout or fill analysis.

Extend the existing packed key tests with a preserved local, overwrites
in both arms, nested writes, a shared read and an oversized arm.
The original fixed-field test must pass without changes.


## Verification

The original main failure reproduced in a clean source tree. The new
positive control also failed on that tree. Review found that the previous
scan could peek past its limit and climb uncharged parent instructions.
Strictly counting 64 rows lost the mixed fixed/array constructor fill.
The final walk uses the same limit as operandPlace (96), including
parent hops, the literal producer and nested instructions. Tests cover
96 versus 97 rows, loops, handlers and a write inside a nested else.
All 49 tests across seven suites passed, including the original inspection
of both kinds of fills and the 18 fixed readers. With the wide receiver
change (#10293) applied too, all 21 tests across the three overlapping
suites passed.

## Interaction with wide receiver selection

On 2026-12-28 with Node 25.9.0, replayed the four standalone O4 builds
and native Node in the same process. The source on main 6f74b49b233cdb
is identical to 5bf1e38372d14e for this experiment. Used the unmodified
MagicString 1.5.3 dynamic length operation. All builds passed the three
original API inputs, seven extra seed checks with four batch sizes and
the timed checksums. Ten warmup groups preceded 20 measured groups of
150,000 operations. Each group rotated or reversed the execution order.
Compilation, instantiation, initialization and first calls were outside
the timed batches.

| Variant | Median warm ns/op | Bytes |
| --- | ---: | ---: |
| Main | 464.37 | 414675 |
| Saved keys | 457.83 | 414651 |
| Wide receivers | 209.60 | 429824 |
| Both | 159.70 | 430496 |
| Native Node | 2.15 | |

The combination won all 20 pairs against each individual change.
Median paired speedups were 2.90× against main and 1.32× against
wide receivers. The saved keys alone had little effect. The joint
module costs 672 bytes more than wide receivers alone. This is a
short-input length measurement, with no speed claim for other APIs.

Single CLI build observations in ms, separate from the warm replay.

| Variant | Prepared | wasm-opt | Wasm compilation | Instantiation | First batch |
| --- | ---: | ---: | ---: | ---: | ---: |
| Saved keys | 3954.55 | 2506 | 5.87 | 1.55 | 1.29 |
| Both | 4155.00 | 2762 | 34.29 | 2.81 | 2.75 |

## Regression coverage

Run `pnpm exec vitest run tests/prepared-descriptor-store-keys.test.ts tests/issue-9685-fixed-record-fields.test.ts`
to check the bounded lookup and the recovered constructor fills together.
