---
id: 9659
title: "On the IR path, the IR decides which loops run in two copies"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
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

# #9659 — on the IR path, the IR decides which loops run in two copies

## Problem

`for (let i = 0; i < n; i++) sum += list[i]` has a counter without an end, because `n` may be any number. So a loop gets
two copies behind the check `Math.abs(n) <= 2 ** 30` (#3760), and its counter is an i32 in the first one. The front end
decides this on the TypeScript source. That serves one source language only, and it goes by how a loop is spelled: a
`while` loop, a bound like `n / 2` or a counter that runs down gets no check.

Measured on cbbe0b24ee (branch of #9526, 2026-12-26) with the front end's copies switched off on the IR path: seven of
the eight programs of the speed guard keep their bytes, but small loops over arrays take 5 to 10 times as long. So the
copies are worth having, and the decision can move.

## Implementation Plan

1. `src/ir/analysis/unproven-bounds.ts` (new): the counters of a loop that no range limits, the bounds that would limit
   them, and the conversions that would be saved. A bound may be computed in the loop from what no pass changes.
2. `src/ir/passes/check-loop-bounds.ts` (new): puts the check and the second copy in, and asks the ranges by a trial
   whether that saves a conversion. A loop where it does not stays as it is.
3. `src/ir/passes/loop-copies.ts` (new) copies a loop and gives the first copy slots of its own, because
   `narrowIntegers` picks one representation for each slot. `src/ir/analysis/loop-variables.ts` (new) says what such a
   slot has to take over from the code around the loop, and hand back.
4. `counterPlansOf` in `src/ir/numeric/early-words.ts` answers nothing where the words are picked late. The ordinary
   pipeline and functions that suspend keep the front end's copies.

`guarded-number-loops.ts` copies loops too, for another question (are the variables Numbers?), and rewrites them on the
way. It shares `sizeOf`.

### Acceptance

- Behaviour is unchanged: random programs answer what Node does, also with `JS2WASM_IR_CHECK_PROOFS=1`.
- No loop that had two copies gets slower, and the speed guard passes.
- Quality: the decision asks the ranges and names no source construct; one module per question.

## Result

Open: see the pull request.
