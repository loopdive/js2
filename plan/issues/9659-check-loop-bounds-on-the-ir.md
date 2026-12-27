---
id: 9659
title: "The IR decides which loops run in two copies"
status: in-progress
created: 2026-12-26
updated: 2026-12-27
priority: medium
horizon: m
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir
language_feature: compiler-internals
goal: ir-full-coverage
sprint: current
related: [3760, 7683, 8655, 9050, 9526]
---

# #9659 — The IR decides which loops run in two copies

## Problem

`for (let i = 0; i < n; i++) sum += list[i]` has a counter without an end, because `n` may be any number. So a loop gets
two copies behind the check `Math.abs(n) <= 2 ** 30` (#3760), and its counter is an i32 in the first one. The front end
decided this on the TypeScript source. That serves one source language only, and it goes by how a loop is spelled: a
`while` loop, a bound like `n / 2` or a counter that runs down gets no check. Nor does a bound whose type the source does
not say: that it is a Number is found later, on the IR (#9569).

Median time in ms for 200 runs over 1,000 elements with a bound of unknown type, Node 25.9, `optimize: 3`, 2026-12-27,
c6ae3daf18:

| Loop | V8 | linear | standalone |
| --- | --- | --- | --- |
| `for (let i = 0; i < n; i++)` | 0.14 | 1.08 | 2.03 |
| `for (let i = 0; i < n / 2; i++)`, reads `v[i * 2]` | 0.15 | 1.08 | 1.29 |
| `while (i < n)` | 0.15 | 1.08 | 1.44 |

A loop over two dimensions, `list[y * n + x]`, does not gain from that check: up to 2^30 for `n`, the product is no exact
Number any more. So it computes each index as an f64 and tests whether that is an integer.

## Implementation Plan

1. `src/ir/analysis/unproven-bounds.ts` (new): the counters of a loop that no range limits, the bounds that would limit
   them, and the conversions that would be saved. A bound may be computed in the loop from what no pass changes.
2. `src/ir/passes/check-loop-bounds.ts` (new) chooses the loops: it asks the ranges by a trial whether a check saves a
   conversion. `checked-loop-copies.ts` builds the two copies, `bound-checks.ts` the checks. A loop where it does not stays as it is. All outermost loops of a function are tried
   at once, then the loops in those that did not gain in full. The trial tells the registry of allocations nothing.
3. Two checks: `abs(n) <= 2 ** 30`, and where that does not serve in full, whether `n` is an integer from 0 to 16,383,
   which makes `(y * n + x) * 4` an int32.
4. The first copy gets slots of its own, because `narrowIntegers` picks one representation for each slot. They take over
   what the variables hold, and hand back what something behind the loop or its next run reads
   (`outlives` in `analysis/loop-slots.ts`).
5. It copies with what other passes use: `CopyBudget`, `LabelRanges` and `LoopCopy` of `analysis/loop-copies.ts`, where
   `withoutInstructions` moves from `divisible-loop.ts`, and the users and plain slots of `packed/reading.ts`.
6. `program/guarded-number-loops.ts`: the copy for plain arrays hands back only what something reads behind it, by the
   same question (`outlives`). It handed back the counters of the loops in it too (#10125), as Numbers, and so they
   could not become integers.
7. The front end's copies go: `control-flow/checked-counter-loop.ts`, `analysis/counter-loop-copies.ts`, `CheckedBounds`
   and the parameter `checked` in the analyses of int32 locals and character reads.

### Acceptance

- Behaviour is unchanged: random programs answer what Node does, also with `JS2WASM_IR_CHECK_PROOFS=1`.
- No loop gets slower, and the speed guard passes.
- Quality: the decision asks the ranges and names no source construct; one module per question; no second way to copy a
  loop.

## Result

TODO
