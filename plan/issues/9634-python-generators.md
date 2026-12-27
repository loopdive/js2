---
id: 9634
title: "Python: generators and iterators"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9621, 9629]
---

# Python: generators and iterators

## Problem

51 of the 159 modules of Python's library that are written in Python use `yield`, and most use `enumerate`, `zip`, `sorted`, comprehensions
or slices. The typed frontend refuses all of them.

## Implementation Plan

- **No new IR, and not the generators of JavaScript:** `gen.start` and `gen.yield` carry dynamic values. An iterator is a
  struct (`iterators.ts`) with the variables of its generator, the last value and the place to go on. Its fields grow
  while the code is translated, as those of a class do. The constructor comes last.
- **Going on (`generators.ts`):** the statements stay as they are. The function starts from its top with the number of the
  last `yield`; every statement in front of that place is skipped, and `if`, `while`, `for` and `try` around it are
  entered again. So the flow analysis of names, `break` and `try` work as in any other function.
- **One type for each generator:** the step to the next value is a direct call. A result `Iterator[int]` only declares the type of
  the values.
- **Python's functions in Python (`iterables.ts`):** they go through the mechanism for functions without types from
  [#9621](9621-python-library-from-its-source.md).
- **Less in one file:** the loops move from `lower-statement.ts` to `loops.ts`, where comprehensions use them too.

Acceptance: programs print what CPython prints on both backends or are refused with the line; programs without
iterators compile to the same bytes.

## Result

- 240 random programs with generators (nested loops, `try`, `yield from`, `zip`) and 240 with `sorted`, `sort`, slices and
  comprehensions print the same as CPython 3.12 on both backends, except 3 that are no Python.
- The fixtures `algorithms`, `classes` and `numbers` compile to the same bytes on both backends.
- Ten million steps of a generator, half of them through `enumerate` (2026-12-26, in a container, one run each): 0.16 s
  with WasmGC, 0.24 s on linear memory, 0.76 s in CPython. `sorted` of a million `float`: 0.5 to 0.7 s, more than CPython's in C.

## Not in this issue

- `yield` as a value, `send`, `throw`, `close`; `yield` under `finally`.
- Parameters and variables of the type `Iterator[int]`, which could hold the iterator of any generator.
- `nsmallest`, `nlargest` and `merge` of `heapq`: they put values of several types into one variable.

## Review (2026-12-26)

An independent review compared about 950 programs of 9634, 9642, 9651 and 9657 with CPython and found 25 things. Those about iterators are fixed:

- `map`, `filter` and `zip` go on after an exception of the program's function and ask again after their end, as CPython's do: the iterators of
  Python itself go back to where the call began (`Suspension.goBack`, `pause`). They ask their arguments for iterators at the call.
- `sort` hides the list from the code of the program meanwhile, reports a change, calls `key` in the order of the list, and leaves every element in it after an exception.
- `reversed` of a range with a step and of a dictionary, also in a generator; two `yield from` with different types.
- `min` and `max` share their code.

Regression tests: `tests/fixtures/python/iteration-rules.py`. Speed of `sorted`, `sort`, `min`, `max`, `zip` and `map` over 300,000 numbers: as before (within the noise of about 5 %).
