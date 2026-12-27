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
`while` loop, a bound like `n / 2` or a counter that runs down gets no check. And since the front end leaves the choice
of int32 to the ranges of the IR (#8891), its copies only serve functions that suspend, which never get any.

Median time in ms for 200 runs over 1,000 elements with a bound of unknown type, Node 25.9, `optimize: 3`, 2026-12-27,
c6ae3daf18:

| Loop | V8 | linear | standalone |
| --- | --- | --- | --- |
| `for (let i = 0; i < n; i++)` | 0.14 | 1.08 | 2.03 |
| `for (let i = 0; i < n / 2; i++)`, reads `v[i * 2]` | 0.15 | 1.08 | 1.29 |
| `while (i < n)` | 0.15 | 1.08 | 1.44 |

## Implementation Plan

1. `src/ir/analysis/unproven-bounds.ts` (new): the counters of a loop that no range limits, the bounds that would limit
   them, and the conversions that would be saved. A bound may be computed in the loop from what no pass changes.
2. `src/ir/passes/check-loop-bounds.ts` (new): puts the check and the second copy in, and asks the ranges by a trial
   whether that saves a conversion. A loop where it does not stays as it is. The first copy gets slots of its own,
   because `narrowIntegers` picks one representation for each slot; they take over what the variables hold and hand it
   back at each end of the loop.
3. It copies with what other passes use: `CopyBudget`, `LabelRanges` and `LoopCopy` of `analysis/loop-copies.ts`, and
   the users and plain slots of `packed/reading.ts`.
4. The front end's copies go: `control-flow/checked-counter-loop.ts`, `analysis/counter-loop-copies.ts`, `CheckedBounds`
   and the parameter `checked` in the analyses of int32 locals and character reads.

### Acceptance

- Behaviour is unchanged: random programs answer what Node does, also with `JS2WASM_IR_CHECK_PROOFS=1`.
- No loop gets slower, and the speed guard passes.
- Quality: the decision asks the ranges and names no source construct; one module per question; no second way to copy a
  loop.

## Result

TODO
