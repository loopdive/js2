---
id: 10875
title: Share the append proof and separate full search from literal record writes
status: done
completed: 2027-01-01
sprint: current
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [9525, 9685, 10549, 10647]
layer-budget-allow-output:
  count: 29
  reason: "2027-01-01: A separate typed function and its smaller local frame keep the search, array and ordinary paths out of the hit path. Both append candidates share one guard sequence. Reusing the existing placeAccess avoids a second search builder. The two functions together save 60 ARM64 bytes on both local probes."
---

## Problem

The literal writer repeats the extensibility and prototype checks for
two transition predictions, then carries a full lookup and shape builder
in the same function. The second full TypeScript 5.9.3 check and emit on
a counter-instrumented copy of fa140b988e28 ranked Linear (original SHA-256
e7fadc066825e17836677c0902f1f31670c846253c340549b001ba853e82b3cf)
took the following paths out of 163,020 writes.

| Path | Writes |
| --- | ---: |
| Last transition of this shape | 101,070 |
| Remembered transition of this key | 19,253 |
| Last row / previous row | 10,177 / 5,567 |
| Full lookup | 3,110 |
| Array / ordinary | 17,084 / 6,759 |

Three invocations matched all 21,738 reference UTF-16 units. The first
and third made 3,664 and 3,182 full searches. Counts are not timings.

## Implementation Plan

- In `src/backend/wasmgc/program/wide-record-key-writes.ts`, select one
  candidate by matching key and parent before sharing the append proof.
  Keep both cached rows and the ordinary/array path. Preserve the evaluated
  operands and perform each update once.
- In `src/backend/wasmgc/program/wide-records.ts`, register a same-signature
  continuation for full search. Reuse the slot, descriptor and prototype
  checks and the existing general setter. Avoid any new representation or
  backend-specific behavior. Measure the combined code size.
- Assert emitted structure, compare with Node on both targets including
  invalidation and setters, and check the native path. Report size and
  execution counts separately from the end-to-end checker result.


## Implementation and measurements

An initial split moved only the search. LLVM still embedded much of the
ordinary setter. The hot function was 3,100 bytes, down from 3,496, but
including the search grew native text by 64 bytes. The paired CPU time
ratio was 0.9974, with a 95% bootstrap interval of 0.9914 to 1.0053.

The chosen boundary puts both the array and ordinary cases with search.
Only a miss rechecks the shape. No operand is evaluated twice and a
successful write returns immediately. The hot writer falls to 608 bytes
and the continuation takes 2,828. The output layer adds 29 source lines
for the function boundary, typed local frame and common transition.
The first version needed 49.

On Apple M4 with Node 25.9.0, clang 22.1.8, compared with c264bca38cd7,
the two local loops each made 11,029 writer calls. Construct 8,000 rows
with 18 fields, assign an extra key every fourth iteration, write late
and overwrite it every eighth iteration. The mixed case substitutes an
array when j % 9 == 1 and otherwise a plain object when j % 19 == 1.
Both finish with the setter and row assertions in
`tests/issue-10875.test.ts`.

| Probe | Fallback calls | Linear bytes | WasmGC bytes | Native text bytes | Paired CPU time ratio |
| --- | ---: | ---: | ---: | ---: | ---: |
| Rows | 24 | 124761 → 124694 | 91677 → 91605 | 144840 → 144780 | 0.9550 (0.9504–0.9586) |
| Mixed | 1759 | 124973 → 124906 | 91842 → 91770 | 145592 → 145532 | 0.9801 (0.9664–0.9971) |

Count calls on instrumented copies. Time the original native builds
using process CPU time around module initialization and the loop, excluding
process launch. Alternate ABBA and BAAB, discard two groups, take the
median of 48 paired mean ratios, bootstrap 5,000 times. These short probes
ran under load. The intervals describe those samples only. They are not
a full TypeScript or npm speed estimate. No new memory measurement.

On 563c37da6419 the mixed probe reproduced the same Wasm hashes per
variant and the same native text sizes. With higher machine load its
paired CPU ratio was 0.9732 (0.9184–1.1042), inconclusive. The native
probe uses clang without training, so this does not evaluate ThinLTO.

## Verification

- 28/28 tests on the first base across `tests/issue-10875.test.ts`,
  `tests/issue-9525-wide-record-key-writes.test.ts`,
  `tests/issue-9683-array-keys.test.ts` and
  `tests/issue-9685-fixed-record-fields.test.ts`.
- 16/16 IR test262 assignments per backend on that base. Checked path,
  execution and verdict of every result in the 11.13.1- and 8. subsets
  of language/expressions/assignment. No full edition claim.
- The independent review found a spare shape local and a test missing row
  overwrites. The final split reuses the ordinary dispatch from placeAccess
  and tests overwrite both rows before installing a setter. Untouched
  assigned values reach the same-signature continuation on a miss.
