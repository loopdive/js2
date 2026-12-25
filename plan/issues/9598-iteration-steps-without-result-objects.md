---
id: 9598
title: "Every step of a generator or an array iterator allocates and reads a result object"
status: in-progress
created: 2026-12-25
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
- `pristine-prototypes.ts`: `arrayIterationIsRealms` answers whether no file can replace how arrays are iterated (no
  route to a symbol key, `Array` prototypes unwritten, a single realm). Then an array is walked by index.
- New runtime operation `js.object.dense-element(array, index)`: the element, or null where the specified read is
  needed (holes, inherited indices, accessors).
- `lower-generic.ts` (`bufferEndUses`, one list for `if` and loops): the condition value of a loop counts as a use at the end of its `cond` buffer. Without it a pure
  condition value that is also used inside `cond` was emitted twice, together with the reads it depends on, so a getter
  ran twice. The error is older than this issue; the new tests found it.

Reused: the pristine prototype facts and the indexed iterator record; no second walk of arrays is added.

## Acceptance criteria

- The programs of `tests/issue-9598-iteration-steps.test.ts` print what Node prints, also with fast paths forced to miss.
- Code quality: one step function for all consumers, one fact for array iteration, no copy of the specified steps.

## Results so far

Milliseconds per run, Prepared path, WasmGC, Node 22, main 42e7ee0bfd, 2026-12-25; timings are noisy.

| Program | main | branch |
| --- | --- | --- |
| `for…of` over a generator | 2.29 | 0.69 |
| `[...generator]` | 1.29 | 0.38 |
| `for (const [a, b] of pairs)` | 3.38 | 0.88 |
| rest and spread | 2.00 | 1.71 |

Modules grow by 400 bytes to 1.4 KB. Typecheck, format, the source gates, the stack balance check and `issue-8838` pass.

## Open

- Work is paused; there is no pull request yet.
- Not run yet: the wider iterator, generator and pattern suites, the linear backend and the scoped test262 run.
- Review by a fresh agent. To be judged there: `x[k] = y` on an unknown object does not count as a change of array
  iteration, because reaching an iterator prototype already takes a counted route.
