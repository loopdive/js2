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

- An engine does part of this on its own. Pure single Wasm instructions in an inner loop gave nothing in V8. Reads of
  globals and lengths, and calls of a runtime function (`Math.sin`), did.
- Two thirds of what moved were cheap answers about unknown values (`undefined`, `is_number`), often out of arms that
  seldom run. That made modules grow and nothing faster.
- `unbox` and `as_string` stand behind a test of their operand, and trap without it.

## Implementation Plan

- `src/ir/analysis/speculation.ts` (new): `neverFails`, the instructions that give a result for all operands, and
  `receiverOf`, the reads that fail for null only. The effects do not say this: a read that traps throws nothing.
- `src/ir/passes/hoist-invariants.ts` (new), behind `slotsToValues`, inner loops first. An instruction moves if its
  operands are defined outside the loop, are constants or have moved too, and the loop writes nothing that it reads.
  - Part of the loop that runs in any case, up to the first jump, throw or write: reads may move as well. Calls of runtime
    operations stay, also where they only read: they made nothing faster, and passes of the WasmGC backend look for the
    tests of a value's kind at their place.
  - Elsewhere: only what never fails, and reads from a receiver that a read in that first part has shown not to be null.
  - Out of the arm of a branch nothing moves.
- **Reused:** `effectsOf`, `renameDirectOperands`, `flatMapArray`. Value numbering and dead-code
  elimination clean up behind it. **Removed:** nothing; no pass did this before.

**Acceptance:** same answers as JavaScript on both backends, also for loops without a pass and for null receivers;
faster loops in the measurement below; no growth of the benchmark modules above 0.1 %. **Quality:** one module per
question, no list of instruction kinds in the pass.

## Results (2026-12-24, four-core cloud VM, V8 of Node 22)

Milliseconds, minimum of three interleaved runs, before and after:

| program | WasmGC | linear memory |
| ------- | -----: | ------------: |
| matrix product, 120 by 120, arrays and size in module constants | 57.8 → 39.2 | 220.6 → 37.1 |
| `Math.sqrt(k)` and `Math.sin(k)` in a loop that does not change `k` | 17.3 → 3.2 | 28.9 → 3.3 |
| counting a letter with `i < S.length` and `S.charCodeAt(i)` | 11.4 → 11.5 | 36.3 → 17.4 |
| sum of an array with `i < a.length` | 2.4 → 2.4 | 3.7 → 2.4 |
| sum over the pixels of a typed array, sizes in module variables | 470 → 465 | 588 → 570 |
| `o.w`, `o.h` and `o.k` of a local object | 7.2 → 7.2 | 7.2 → 7.2 |

The last one shows no difference because the object is already gone, and WasmGC less than linear memory because V8 moves
reads of its own objects. Of 21 benchmark modules, 16 (WasmGC) and 14 (linear memory) keep their size; the others change
by 34 bytes less to 120 bytes more (at most 0.1 %, two small ones 0.2 %).

A loop without a pass now calculates what moved for nothing, once.
