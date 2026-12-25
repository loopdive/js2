---
id: 9290
title: "Prepared path: a stage releases the prepared program, its analyses and the instruction list once nothing reads them"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: ir-full-coverage
parent: 8538
related: [7354, 8657, 9187, 9210]
---

# The compiler's own memory on large programs

A child of [8538](8538-prepared-compile-time.md). It follows [9210](9210-facts-once-per-file.md).

## Problem

TypeScript's parser with everything before it (38,000 lines) needs 3.6 GB of live heap at its highest point, the scanner
(12,400 lines) 1.8 GB. The memory grows with the program, so the whole TypeScript compiler (about 130,000 lines) does not fit
into 16 GB.

Heap snapshots of the scanner on 2026-12-25 (Node 24.24.0) show two causes:

- **Kept too long.** The highest point is the last stage, where the module is fused and optimized. The prepared program,
  the acceptance and every analysis are still there, about 700 MB, though this stage reads only the module. Two
  references held them: the presentation result carried the whole program, and `issuedPlans` led from the string plan,
  which the finished module keeps, to the demands it came from.
- **Copied paths.** The list of a program's instructions has one row per nested buffer, each with an own array of the
  steps that lead to it, copied from the buffer around it.

## Implementation Plan

| Module | Change |
| --- | --- |
| `native-string-value-demands.ts` | the path of a nested buffer is its last step plus a link to the path of the buffer around it; `forEachChildBuffer` is the one walk over child buffers |
| `native-number-format-requirements.ts`, `native-promise-inventory.ts` | use `forEachChildBuffer` instead of their own copy of that loop |
| `ir-program-presentation.ts` | the result carries `PresentedIrProgram`: inventory, units, derived units and ABI, without bodies |
| `native-string-values.ts` | the demands lead to their plans, never a plan to its demands |

Acceptance: equal module bytes on the proving programs and on both TypeScript slices; the highest live heap falls; a test
shows that the program and the demands are garbage once the module is presented. Code quality: no second copy of the walk
over child buffers, and no new cache or lifetime switch.

## Result

2026-12-25, Node 24.24.0, 4 cores, live heap after a forced collection. "Before" is the head of 9210 merged with the open
pull requests that TypeScript needs; "after" adds this change.

| Program | Highest live heap | When the module is finished | Largest resident size | Module |
| --- | --: | --: | --: | --- |
| Scanner, 12,400 lines | 1,806 → 1,254 MB | 1,388 → 627 MB | 4.6 → 4.6 GB | 3,556,164 bytes, equal |
| Parser, 38,000 lines | 3,638 → 2,440 MB | 2,920 → 1,231 MB | 8.1 → 5.8 GB | 14,327,066 bytes, equal |

The time did not change (336 s and 339 s for the parser, other work running beside both). The resident size is mostly garbage that V8 has not collected yet: it follows
`--max-old-space-size`, not the live heap.

The highest point is now the end of emission. What is there on the scanner, largest first: the rows of the instruction
list (95 MB plus 80 MB of arrays), the neutral module (105 MB), the TypeScript syntax tree and checker (60 MB), the live
allocation registry beside its frozen copy (33 MB).

`tests/issue-9290-compiler-memory.test.ts` covers the release. Three older test files had expectations that already failed
on main; they are brought up to date because this change edits them. The number of buffers, nested buffers and occurrences
of the async family is 84, 16 and 194 on main (the tests said 80, 12 and 240), emission takes a second argument, and the
collection refuses an instruction kind it does not know instead of listing it.

The test collects after the whole pipeline. That the memory is already free in the last stage is shown by the heap
figures at its start: 2,739 → 1,202 MB on the parser.
