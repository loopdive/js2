---
id: 10355
title: Use single-unit RegExp proofs to avoid redundant VM entries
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
related: [9744, 10135, 10315]
---

## Problem

The standalone dynamic lodash-es workload on ea111ca3 enters the RegExp
interpreter 708 times for 11 operations. Of those entries, 312 check one
character class in a lookaround. The interpreter already knows how to test
one UTF-16 code unit without entering a nested frame for literal characters.

## Implementation Plan

Use the same unit predicate as the split path for dot, exact characters
and classes. Read the correct neighbour within the slice. Keep captures,
position and both assertion operands untouched for the recursive path.

Also reuse the existing search masks. Both prove every branch requires a
unit and bound the prefix work. Check whether stopping at the end of
the slice avoids unsuccessful VM attempts. Preserve empty matches for
nullable branches, sticky searches and programs without such a proof.

## Acceptance Criteria

- Compare positive and negative assertions in both directions with Node,
  including boundaries, newline rules, nested groups and backtracking.
- Exercise literal and dynamic patterns on both backends.
- Check emitted VM entries, complete workload results, warm time and size.

## Result

CHAR, ANY and CLASS reuse the split predicate and its opcode guard. A miss decides the
assertion before any effects. A hit decides it only immediately before
MATCH. All other cases enter the original VM at the original position.
The two search masks already rule out empty matches within a bounded
prefix, so a masked search can return failure when it reaches the end.
The literal-only scan retains its previous end behaviour.

## Local measurements on 2026-12-28

The dynamic npm workloads used Node 25.9.0, Prepared IR, standalone
WasmGC, O4 and preserved debug names on ea111ca3. The trace used separate
instrumented copies of the measured modules, 11 operations and seed 4381.
The checksums were 595 for lodash-es 4.18.1 and 826 for marked 18.0.2.
Each tested module also matched Node on 84 prefix and seed combinations.

| Workload | Variant | VM entries | Dispatches | Module bytes |
| --- | --- | ---: | ---: | ---: |
| lodash-es | main | 708 | 5,968 | 271,149 |
| lodash-es | assertions | 396 | 5,640 | 271,339 |
| lodash-es | both | 352 | 4,936 | 271,331 |
| marked | main | 1,167 | 13,679 | 978,543 |
| marked | assertions | 1,145 | 13,657 | 978,734 |
| marked | both | 1,101 | 13,415 | 978,726 |

Two processes ran in opposite orders, with two copies of each module
and Node in balanced blocks of ten. Each discarded 120 warm-up batches,
then timed 480 batches of 286 lodash-es or 77 marked operations per
variant. Times below are medians of batch times per operation, averaging
duplicates within each batch. Percentages use median paired changes by
block, with 95% resampling intervals across blocks within each process.
The shared host was busy.

| Workload | Main µs | Both µs | Node µs | Paired time saved | Main-thread CPU saved |
| --- | ---: | ---: | ---: | --- | --- |
| lodash-es | 8.76 | 7.53 | 0.756 | 15.95% (14.83 to 17.03) | 15.60% (14.49 to 16.81) |
| marked | 32.56 | 32.97 | 4.655 | 1.85% (−0.71 to 4.26) | 0.98% (−0.84 to 1.53) |

Before sharing the opcode guard, adding the end check to the assertion change alone saved 8.7% wall
time in a separate 600-batch lodash-es comparison. There is no clear
speedup for marked. An early marked comparison mixed unoptimized and
optimized binaries during a build. The hash check rejected that pair.
The warm table uses the final O4 binaries (SHA-256 prefixes 26f45f1572f6
and d1956546c2d8) against b0009c8c4c5f and bd4972fc9522 respectively.

The following cold medians in milliseconds use six fresh processes per
variant. Setup covers harness imports and fixture lookup. Module covers
synchronous Wasm compilation or native package import. Initialization
includes instance creation and any module initializer. Process launch,
file reads and shutdown are outside these times.

| Workload | Variant | Setup | Module | Initialization | First 11 operations |
| --- | --- | ---: | ---: | ---: | ---: |
| lodash-es | main | 8.37 | 1.21 | 0.98 | 3.93 |
| lodash-es | both | 9.14 | 1.39 | 1.76 | 6.94 |
| lodash-es | Node | 8.30 | 179.55 | — | 0.52 |
| marked | main | 4.29 | 2.31 | 3.80 | 28.78 |
| marked | both | 4.10 | 2.77 | 3.38 | 27.27 |
| marked | Node | 3.84 | 6.33 | — | 12.11 |

Separate one-off compiler timings including optimization were 16.04 s
and 4.86 s for lodash-es, 116.14 s and 27.17 s for marked (main and
both). No compiler speed claim follows from those single observations.

Both cold and warm runs matched the expected checksums. The first
lodash-es batch took longer in this series despite the warm improvement.

A local differential probe compared all capture bounds with Node in
931,840 searches, including 264,254 matches. It varied direction, flags,
sticky starts, offsets, lone surrogates, class polarity and alternatives.
There were no differences. The committed regression cases include
literal and dynamic patterns, both backends and bounded slices.
