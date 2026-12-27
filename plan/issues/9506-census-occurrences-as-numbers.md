---
id: 9506
title: "Prepared path: the instruction census is two columns of numbers instead of an object per instruction"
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
related: [9444, 9451, 9459]
import-cycles-allow:
  - backend->ir: 119 # 2026-12-25 (#9506): the census is read through accessors; three backend modules imported only its type until now, two did not import it
---

# The instruction census on large programs

`collectNativeStringValueDemands` lists every instruction of a program twice, before and after the runtime projection,
and the list lives until all functions are emitted. Each entry was a frozen object `{ bufferIndex, instructionIndex,
instruction }`. For a bundle of 78,000 lines (a WebTransport server) these objects took 1.9 GB of about 10 GB live heap
at the highest point of the compile (heap snapshot of 2026-12-25, main e2e8a41cca plus 9290, 9444, 9451, 9459, 9474).

## Implementation Plan

| Module | Change |
| --- | --- |
| `native-string-value-demands.ts` | `occurrences` is two frozen columns, `bufferIndices` and `instructionIndices`; `occurrenceAt`, `occurrenceBuffer`, `isProjected` and `occurrenceRows` read them, the instruction comes from its buffer |
| same | `borrowsSameObjects` compares the borrowed objects of two censuses |
| requirement passes, WasmGC resource plans | use these readers; five copies of the comparison go |
| `program-native-async-resources.ts` | the types of one owner come from the owner index instead of a scan of the whole census per call |
| `native-value-definitions.ts` | asks a buffer once per run of its instructions |

The checks for a row whose instruction differs from the one in its buffer go: a row no longer holds an instruction, so
the two cannot differ. A buffer that holds another instruction array is still refused by `borrowsSameObjects`.

Acceptance: equal module bytes; less memory held by the census; compile time measured and reported. Code quality: one reader and one
comparison for all users, no second representation beside the columns.

## Result

Measured on 2026-12-25 against main ed54e933e9 (memory) and 954f8c6c3a (time, bytes).

- lodash 4.17 (3,010,199 rows): heap after gc grows by 314 MB in the census, before by 424 MB. The rows themselves were
  about 160 MB and are about 50 MB.
- Compile time of a slice of lodash (115 kB of source), six pairs side by side in both orders: 69.6 s, before 68.8 s,
  1.2 % longer. Each reader now fetches the instruction through its buffer, which nine passes do for every row. Keeping
  the instructions as a third column would avoid it for 8 bytes per row.
- `scripts/prepared-byte-identity.mts`: 805 of 805 rows equal. lodash: equal module.
- A program changed in place under a prepared census is noticed when an instruction array is replaced, no longer when an
  entry of the same array is. Prepared arrays are frozen, so only a test did the latter.

Left: the census keeps an evidence object for each string literal, and `buildOwnerIndex` a list of all rows per owner
that could be ranges.
