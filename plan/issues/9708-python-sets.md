---
id: 9708
title: "Python: set and frozenset"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9657, 9693]
---

# Python: set and frozenset

## Problem

The frontend refuses sets. Many programs and most of Python's own modules use them, at least to ask `x in {…}` or to remember what they have seen.

## Implementation Plan

- **`set-code.ts`** has all operations in Python without types, as `dictionary-code.ts` does for dictionaries. The parts are the elements, their hashes, a table and three numbers.
- **The order is visible**: `print({3, 1, 2})` and every loop show it. So the table has the size, the search and the moments of growth of CPython 3.13's `Objects/setobject.c`, and a number without
  a fraction has the hash that it has there. A slot whose element is gone keeps its place in the lists for the next one.
- **`sets.ts`** has the types and the operators, **`set-methods.ts`** literals, `set(…)` and the methods.
- **Shared, not copied**: how a struct of lists is made and its size, the calls that only our own code can use (`internalCalls`), `_slot`, one loop over a generator (`eachOf`), one rule for values that stand next to each other (`alike`).

Acceptance: random programs print what CPython 3.13 prints on both backends, in the same order for numbers without a fraction, or are refused with the line.

## Result

- 195 random programs with up to 28 operations each on two sets and a `frozenset` print the same as CPython 3.13 on both backends; none is refused. One difference was found on the way: `a | a` does not make room for `a` twice.
- The elements of `{…}` get their order from a `frozenset` that CPython builds before the program runs if there are three or more and all are constants; a loop over such a literal sees that `frozenset` itself.
- Time, in ms, against CPython 3.13 on the same machine: 300,000 `add` and 300,000 `in` of numbers 36 against 44; 300,000 `add` of texts 18 to 29 against 19; `&`, `|`, `-`, `^` of sets with 15,000 elements, 20 times, 102 against 15.

## Simplified

- `internalDictCall`, `newDict` and `sizeOf` lost what was only true for dictionaries; `appendAll` became `eachOf`; the comprehension has one place that makes its result.
- A comprehension gets the type that its place asks for: `rows: list[set[int]] = [set() for _ in range(3)]`.

## Not in this issue

- Instances as elements, `del name`, `a, b = {1, 2}`, sets of several types in one operator.
