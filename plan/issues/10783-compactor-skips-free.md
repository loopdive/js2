---
id: 10783
title: "Linear memory: the compactor does not read what is not in use"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [10191, 10631, 10763]
layer-budget-allow-output:
  count: 3
  reason: "2026-12-31: the search in the bitmap; the rest of its lines came out of the same file"
---

# #10783 — The compactor skips what is not in use

## Problem

Above 256 MB the collector compacts the heap in place (#10191). It goes through the blocks of the heap to find the marked
ones, and reads the header of each, and for an array the length, to know where the next one begins. What is not in use is
read too, and each such block is likely not in a cache. In a run of `tsc` as a native program over 675 files, the last
collection moves a heap of 390 MB and takes 0.3 of 3.4 s. A quarter of the samples in the last 0.45 s of the program fall on
`__size_of` (12-31).

## Implementation Plan

- `src/backend/linear/compactor.ts`: the bitmap has a bit for each eight bytes of a block in use. `#eachMarked` asks it for
  the next block in use (`__compact_next`, 512 bytes of the heap for each word), and reads the size of that one only.
- `#eachMarked` serves the move and the second look at blocks that had no room on the stack, so both gain.

Acceptance: a program that keeps two of five small nodes between arrays it drops has the same values after its heap was
compacted.

## Result

Measured 12-31, clang 18 -O3, against the compactor of main 8710e3ec78:

| | before | after |
|---|---|---|
| test program with 2,000,000 nodes | 1,955 to 2,086 ms | 1,850 to 1,930 ms |
| last collection of `tsc` over 675 files, heap of 390 MB (samples each 4 ms, two runs) | 280, 280 ms | 196, 240 ms |

The two builds of `tsc` also differ by #10776 (bytes to text), which leaves less to collect in earlier collections.
