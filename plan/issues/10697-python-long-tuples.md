---
id: 10697
title: "Python: tuples of any length"
status: done
created: 2026-12-31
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
related: [9629, 9720]
---

# Python: tuples of any length

## Problem

The type of a tuple in typed Python says how many elements it has. So `tuple[int, ...]`, `tuple(numbers)`, a slice of a tuple, `permutations(x)` without `r`, `combinations(x, r)` with a calculated `r`, `batched` and `tee(x, n)` were refused, and so was an empty tuple.

## Implementation Plan

- **`long-tuples.ts`** has the type `tuple[X, ...]`. Its value is the list of its elements, which nothing else has. It is a type of its own and no kind of list, so all code that changes a list refuses it.
- **Reading reuses the code for lists.** `elementsIn` gives the list of a tuple and `tupleFrom` the tuple of a new list; `loops.ts`, `containers.ts`, `comparisons.ts`, `texts.ts` and `dictionaries.ts` ask for them. No second copy of a loop, a slice or an order.
- **A tuple with a fixed length becomes one of any length** where that is wanted (`adapted` in `unions.ts`, the one place for wider types) and for what a fixed one cannot do: an index or a slice that only the run knows, `*`, `index`, `count`.
- **`tuple-operations.ts`**: what takes both kinds of tuples, such as `+`.
- **`itertools-code.ts`**: `r: Constant` is a constant where the compiler knows it. `_tuple(…)` has a fixed length then, and any length otherwise.

Acceptance: random programs print the same as CPython 3.13 on both backends or are refused with the line; no new copy of code for lists; existing programs keep their types.

## Result

- `tests/fixtures/python/long-tuples.py` and 155 random programs with six statements each: the same as CPython 3.13 on both backends, or refused with the line, nearly always for an empty tuple inside of a tuple that has no type.
- The review found three wrong results: a step of a slice that only the run knows was ignored, equal tuples of both kinds had two hashes in a set, and `product(x, repeat=0)` read `x`. The random programs found a fourth, `combinations_with_replacement` of nothing with `r=0`, which is new too. All are fixed and in the fixture.
- Equal tuples must have one hash whatever their type. The hash of a fixed tuple mixed its first element in twice, which is gone.
- `listOfTuple` alone decides which type the elements of a fixed tuple have in a list, for loops, indexes and methods.
- Still refused: `+`, `==` and `<` between tuples whose elements have different types if one is of any length, `%` with such a tuple, an empty tuple without a type, and `product` of nothing.
