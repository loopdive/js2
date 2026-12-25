---
id: 9459
title: "Prepared path: only functions with a shared number keep their ranges for the whole program"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
parent: 8538
related: [8891, 9356, 9444, 9451]
---

# The ranges of all functions at once

`narrowIntegers` asks which integers a value can be. A number global or a number buffer connects functions, so
`ProgramRanges` solves the program as a whole, and it kept the definitions and ranges of every function until the pass
ended: 916 MB on a bundle of 78,000 lines, at the highest point of the middle end (6.1 GB).

## Implementation Plan

`program-ranges.ts` only:

- First collect the places that some function reads as a number. A global of any other type is no place: its range was
  computed and never used.
- A function that reads or writes such a place takes part in the solution for the program, as before.
- Any other function gets its ranges when `mapWithRanges` rewrites it, and they are garbage after it.

Acceptance: equal module bytes on the proving programs, less live heap. Code quality: one test for a number read, one
function for the key of a place.

## Result

2026-12-25, Node 22, 4 cores, the bundle of 78,000 lines with 9290, 9444 and 9451 merged, live heap sampled every 62 s:
the ranges held 916 MB in the pass before, 16 MB now. The middle end as a whole stays below 5.6 GB; before this change and
9444 it reached 7.0 GB. The 805 proving programs are byte-identical.

A global that is no number no longer sends its readers through another round. The widening of a range depends on the
order of the rounds, so a range can come out differently than before (28 of 60,000 random programs of the review, wider or
narrower, each valid). The programs above show no such case.

`tests/issue-8891-integer-words.test.ts` and `tests/issue-9356-check-proofs.test.ts` cover the ranges.
