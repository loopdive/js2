---
id: 9598
title: "Every step of a generator or an array iterator allocates and reads a result object"
status: done
created: 2026-12-25
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: low
task_type: performance
area: runtime
language_feature: iterators
goal: performance
related: [9053]
---
# #9598 — Iteration steps without result objects

## Problem

On the Prepared path a `for…of`, a spread or an array pattern takes each step through `next()`: a result object is
allocated and its `done` and `value` are read by name. Array patterns also look up `@@iterator` for every array.

## Implementation Plan

- `dynamic-generators.ts`: `generatorStepValue` resumes a generator and answers its value without a result object.
- `dynamic-iterator-protocol.ts`: one `stepValue`, asked by `iteratorStepValue` and `forEachIteratorValue`. It takes the
  direct step only where `next` is the unreplaced %GeneratorPrototype%.next, and not in programs with `yield*`.
- `pristine-prototypes.ts`: `arrayIterationIsRealms` answers whether every array is iterated as the realm does it. All the
  program's code has to be in its files (no library compiled ahead), nothing in them may reach a prototype that takes part,
  and there is a single realm. Then an array is walked by index.
- New runtime operation `js.object.dense-element(array, index)`: the element, or null where the specified read is
  needed (holes, inherited indices, accessors).

Reused: the pristine prototype facts and the indexed iterator record; no second walk of arrays is added.

## Acceptance criteria

- The programs of `tests/issue-9598-iteration-steps.test.ts` print what Node prints, also with fast paths forced to miss.
- Code quality: one step function for all consumers, one fact for array iteration, no copy of the specified steps.

## Results

Milliseconds per run (minimum of 2.5 s, two rounds that agree), Prepared path, WasmGC, Node 22, main 49da0005de without and
with this change, 2026-12-27:

| Program | main | branch | bytes, main | bytes, branch |
| --- | --- | --- | --- | --- |
| `for…of` over a generator, 80,000 steps | 4.59 | 1.84 | 50,583 | 50,515 |
| `[...generator]`, 80,000 steps | 3.29 | 1.18 | 57,994 | 57,910 |
| `for (const [a, b] of pairs)`, 200,000 pairs | 10.30 | 5.07 | 60,599 | 60,566 |
| rest and spread | 4.04 | 3.61 | 70,971 | 70,801 |
| all of these mixed | 0.60 | 0.36 | 88,874 | 89,942 |

Checked:

- 965 of 965 official tests on generators, iterators, `for…of`, spreads and array patterns pass (a sample of 3,107).
- 77 root test files on iterators, generators and patterns: the same 25 tests fail as on plain main, and no other one.
- `tests/issue-9598-iteration-steps.test.ts`, whose programs also force the direct step to miss.

## Review by a fresh agent

Two wrong answers, both fixed and tested: a program that changes `Iterator.prototype` (its `next` or `return` was not
called), and a program on a library compiled ahead, which may change what the program does not see. Not changed:

- `js.object.dense-element` takes an f64 index, because its caller holds one.
- The step function keeps its answer in a slot, because one of its two ways to it is a branch.

The first version also repaired the use count of a loop's condition value, which ran a getter twice. #9921 replaced that code
and counts it right.

### Found while landing

A generator (or another iterator of the language) whose `next` or `return` the program replaces stopped the program:
the whole-program analysis took the replacement for a function that nothing runs (#9943), and left its code out.
`ProgramFlow.iterate` now follows such a step. Ten more ways to run one are in
`tests/issue-9943-functions-that-never-run.test.ts`.
