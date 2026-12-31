---
id: 10703
title: "Python: heapq.merge"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9621, 9720, 10697]
---

# Python: heapq.merge

## Problem

Typed Python compiles CPython's `heapq.py`, but refuses `merge`: its heap is a list of lists with a value, a number and a bound method, which has no type here. It is the only function of the module that is missing.

## Implementation Plan

- **`heap-code.ts`**: `merge` in Python of our own, beside the other `…-code.ts`. The heap holds places in lists of values and keys. It moves them in the steps of CPython's `_siftup` and `_siftdown`, as comparisons, keys and generators can print and a `nan` makes the order of comparisons count.
- **`library.ts`** says that this function stands in for the one of CPython's file; the rest of `heapq` stays CPython's.
- **`merge(*runs)`** with a list, the usual call: a function that takes any number of arguments gets a `tuple[X, ...]` (#10697). The code for the arguments stays the same.
- `_only(number, …)` runs the code of one source alone, whose type a constant decides.
- Reused: `_tuple`, `_advance`, `_current` and `_empty`, which `itertools` has. `_empty` no longer evaluates its argument, of which only the type counts.

Acceptance: the same output as CPython 3.13 on both backends, with the order in which generators, keys and comparisons run, or a refusal with the line. Its heap holds places, so it cannot share `_siftup` and `_siftdown` with `heapq.py`; the steps are the same.

## Result

- `tests/fixtures/python/library.py`, which `tests/issue-9491-python-frontend.test.ts` runs, `tests/issue-9621-python-library.test.ts` for the refusals, and 40 random programs with twelve calls each: the same as CPython 3.13 on both backends.
- The review found that an exception in a key or a comparison did not end the iterator, that `iter()` of the sources ran at the call and not with the first value, and that each value cost time for every list in `merge(*runs)`. All three are fixed. 200,000 numbers from 3,000 lists take 59 ms on WasmGC and 51 ms on linear memory, in place of 3.5 and 2.8 s; CPython took 80 ms (local runs of 2026-12-31).
- One difference is left and in the README: a key that raises `StopIteration`.
- `merge(*runs)`, `product(*lists)` and `zip_longest(*lists)` take a list. `chain(*lists)` does not, as its type depends on how many there are; `chain.from_iterable(lists)` does.
- Still refused: `merge()` of nothing, and values of several types.
