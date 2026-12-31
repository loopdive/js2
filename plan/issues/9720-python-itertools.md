---
id: 9720
title: "Python: the module itertools"
status: done
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9634, 9715]
---

# Python: the module itertools

## Problem

Many programs and modules import `itertools`. CPython's is in C, so there is no Python code to compile.

## Implementation Plan

- **`itertools-code.ts`**: every function as a generator in Python without types. A function asks for the iterators of its arguments at the call and its generator runs from there, as in CPython.
- **The number of values in a tuple is part of its type.** So `r` of `combinations(x, r)` is a `Constant`, a part of the combination of argument types, and `_tuple(… for index in range(r))` (`constant-tuples.ts`) makes a tuple with an element for each index.
- **`*iterables`** is a tuple of arguments of any types, and `f(*pair)` takes the elements of a tuple, in our code and in programs.
- **`import itertools as it`** and `chain.from_iterable`.

Acceptance: random programs with nested iterators whose generators print when they are asked give the same as CPython 3.13 on both backends, or are refused with the line.

## Result

- 84 random programs with six statements each, iterators nested up to three deep: the same as CPython 3.13 on both backends. One difference was found and fixed: how far `islice` moves its source when the start is behind the stop.
- The review found more: `groupby` took one value too many before it gave a group's last one and never ended for a key that is NaN, and one iterator as two arguments (`zip_longest(it, it)`, also `zip` and `map` on main) gave a wrong order.
- `combinations(x, r)` with an `r` that only the run knows is refused, as is `permutations(x)`; both need tuples whose length is not in their type. The same goes for `batched`.

## Simplified

- `PythonBody.libraryNamed` finds the module that a name stands for; `lower-expression.ts` and `exceptions.ts` each had their own way.
- `len` of a tuple is a constant, and a conditional expression knows None behind a name too.

## Not in this issue

- `batched`, `tee` with a number of iterators, tuples of any length.
