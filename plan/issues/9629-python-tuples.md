---
id: 9629
title: "Python: tuples"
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
related: [9491, 9607, 9621]
---

# Python: tuples

## Problem

Most programs with `heapq` and `bisect` hold pairs, and `nsmallest`, `merge`, `enumerate` and `zip` make them. The typed
frontend refuses tuples, and the text of a string inside of a list.

## Implementation Plan

- **Values:** a tuple is a struct that never changes, one class shape for each list of element types (`tuples.ts`), so
  the IR needs nothing new. `TupleTypes` makes each type once, since `===` compares types.
- **Comparisons:** move them out of `lower-expression.ts` into `comparisons.ts`. A tuple compares element by element in
  place, without a call. Elements without an order raise Python's `TypeError` only where the run gets to them, as with
  `(priority, item)` in a heap.
- **Assignments:** `store` in `lower-statement.ts` takes a value apart for a target with parts; `=` and `for` use it.
  Two literals of the same length need no tuple, so a swap costs nothing.
- **Text:** `repr` of a string in the prelude, with Python's rules for quotes and for characters that are not printable
  (`printable.ts`, from the Unicode data of CPython).

Acceptance: programs print what CPython prints on both backends or are refused with the line; the fixtures without
tuples compile to the same bytes.

## Result

- 120 random programs with tuples of up to three levels in lists, heaps, `bisect`, loops, functions and comparisons print
  the same as CPython 3.12 on both backends.
- The fixtures `algorithms`, `classes` and `numbers` compile to the same bytes on both backends.
- `lower-expression.ts` no longer holds the comparisons.

## Not in this issue

- Empty tuples, `tuple[int, ...]`, an index that is no constant, slices, `+` and `*`, `is`.
- Tuples in the exports of a file that TypeScript imports.

## Review

Part of the review of [#9621](9621-python-library-from-its-source.md), whose findings are fixed.
