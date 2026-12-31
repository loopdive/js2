---
id: 10713
title: Offer tiny helpers with a rare call to LLVM across units
status: done
completed: 2026-12-31
sprint: current
created: 2026-12-31
updated: 2026-12-31
assignee: ttraenkler/claude-b2
priority: high
horizon: s
feasibility: easy
task_type: performance
area: compiler
goal: npm-library-support
related: [10549, 10666]
---

## Problem

A native build of a large program is split into LLVM units, and LLVM inlines across them only the small
helpers that `src/native/unit-imports.ts` offers. A helper with a call in it is charged for every possible
copy (`uses × body length`), so the budget of 64 KiB refuses exactly the helpers a program calls most: the
proxy test, the stack depth counter, the readers of fixed fields. Each is a test in front of a rare call.

Measured 2026-12-31 on the TypeScript 5.9.3 check-and-emit benchmark (`benchmarks/typescript-check-emit`,
compiler 601766b02f, clang 18.1.3 `-O3`, Linux x64), start plus two calls, counted with Valgrind:
1,521 million instructions in 39.3 million calls. `is_proxy` 6.7 million calls, `__stack_deeper` 2.7 million,
`__read_fixed_field_0` 1.2 million.

## Implementation Plan

- Module: `src/native/unit-imports.ts`, `importedBodies`. No new module.
- A body of at most 1,536 bytes is not charged for its copies. The unit's text budget grows from 64 to 128 KiB,
  since about 110 more bodies per unit qualify.
- Where measured call weights are given (#10666), the charge stays: there the weights choose the sites
  (`programUnits` tries them on the unit without the free copies, and keeps the free copies where the weights offer nothing). `trained-imports.ts` is unchanged.
- Reuse: `offerBody` as before. Removed: the test of the body length against the budget, which `offerBody`
  repeats.
- Quality criterion: one rule with one parameter, no second import path, no growth of `program-units.ts`
  beyond the passed argument.

## Acceptance criteria

- The LLVM text of units that import nothing is byte-identical.
- The benchmark's answers are the same as Node's.
- Fewer instructions and a shorter run with LLVM training.
- `tests/training-budget.test.ts` covers the charged and the free case and `tiny = 0`.

## Result

Same benchmark and machine, both programs from the same Wasm module:

| | before | after |
|---|--:|--:|
| instructions, start plus two calls, no training | 1,521 M | 1,435 M (-5.7 %) |
| calls | 39.3 M | 25.3 M (-36 %) |
| warm call with LLVM training, median of 10 processes in turns | 64.8 ms | 56.8 ms (-12 %) |
| best call | 61.0 ms | 53.4 ms |
| program size with training | 159.5 MB | 181.1 MB (+13.5 %) |

Without training the time did not change measurably (97.7 against 101.4 ms, within the noise of a machine that
was compiling beside it). All 21,738 code units of the answer are the same.

Not done here: `__is_truthy` (4.1 million calls) is 2.8 KiB and above the 2,048 bytes of a small helper.
