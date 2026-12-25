---
id: 9120
title: "Calculations that every pass of a loop repeats move in front of it"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
goal: performance
related: [7682, 9051, 9052, 9053]
depends_on: [9052, 9053]
---

# #9120 — Loop invariants move in front of the loop

First use of the loop parameters of [#9053](./9053-loop-parameters.md) and of the effect descriptions of
[#9052](./9052-one-description-per-ir-operation.md): with the variables of a loop as values and the memory of every
instruction named, "has the same result in every pass" is a question about operands and effects.

## Measurement

A trial version that moved everything with fixed operands, 2026-12-24, on the loop parameters plus the memory kinds:

- An engine moves cheap arithmetic on its own. Reads of globals and lengths, conversions to an integer and calls of a
  runtime function (`Math.sin`) are what V8 left in the loop.
- Two thirds of what moved were cheap answers about unknown values (`undefined`, `is_number`), often out of arms that
  seldom run. That made modules grow and nothing faster.
- `unbox` and `as_string` stand behind a test of their operand, and trap without it.

## Implementation Plan

- `src/ir/analysis/speculation.ts` (new): `neverFails`, the instructions that give a result for all operands, and
  `receiverOf`, the reads that fail for null only. The effects do not say this: a read that traps throws nothing.
- `src/ir/passes/hoist-invariants.ts` (new), behind `slotsToValues`, inner loops first. An instruction moves if its
  operands are the same in every pass and the loop writes nothing that it reads.
  - Part of the loop that runs in any case, up to the first jump, throw or write: reads may move as well.
  - Elsewhere: only what never fails, and reads from a receiver that a read in that first part has shown not to be null.
  - A `Math` function costs more than many passes of a loop. From the body it moves into the arm of an `if` that asks the
    condition of the loop as the first pass finds it, and not from behind a jump.
  - Out of the arm of a branch nothing moves.
  - Cheap arithmetic is copied where something that moves needs it, and stays otherwise.
  - Calls of runtime operations stay, also where they only read: they made nothing faster, and passes of the WasmGC
    backend look for the tests of a value's kind at their place.
- **Reused:** `effectsOf`, `renameDirectOperands`, `flatMapArray`. Value numbering and dead-code elimination clean up
  behind it. **Removed:** the second copy of the test for a loop (`isIrLoop`, also in `guarded-number-loops.ts`).

**Acceptance:** same answers as JavaScript on both backends, also for loops without a pass and for null receivers;
faster loops in the measurement below; no growth of the benchmark modules above 0.1 %. **Quality:** one module per
question; what may fail is said in the analysis, what is cheap in the pass.

## Results (2026-12-24, four-core cloud VM, V8 of Node 22)

Milliseconds, minimum of five interleaved runs, before and after:

| program | WasmGC | linear memory |
| ------- | -----: | ------------: |
| matrix product, 120 by 120, arrays and size in module constants | 57.8 → 39.1 | 218.5 → 36.9 |
| `Math.sqrt(k)` and `Math.sin(k)` in a loop that does not change `k` | 17.6 → 3.7 | 29.4 → 3.3 |
| sum of an array with `i < a.length` | 2.4 → 2.4 | 3.7 → 2.4 |
| sum over the pixels of a typed array, sizes in module variables | 466 → 462 | 578 → 573 |
| counting a letter with `i < S.length` and `S.charCodeAt(i)` | 11.4 → 11.4 | 17.3 → 17.2 |
| `Math` functions in loops without a pass, or that a jump leaves first | 2.1 → 2.1 | 2.1 → 2.1 |

WasmGC gains less because V8 moves reads of its own objects. Of 21 benchmark modules one changes its size (`js2-lz77-codec`,
12 bytes less).

## Review (fresh context, 2026-12-24)

No wrong result in about 50 programs on both backends. Fixed:

- `Math.sin`, `Math.pow` and `Math.exp` moved out of loops that did no pass, or that a `break` left first. In an outer loop
  that made such programs 34 to 67 times slower. The last row of the table is that case.
- Every result in front of the loop took a local: 200 lines of `n += (k * C + 1) * i` grew by 22 % and ran no faster.
  Cheap arithmetic stays now.
- A second copy of the test for a loop, and `neverFails` accepted `Math` functions by the start of their name.
