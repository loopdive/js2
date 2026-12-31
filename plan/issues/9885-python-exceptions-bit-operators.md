---
id: 9885
title: "Python: try/except, bit operators, keyword-only parameters and any annotation in evaluated programs"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [9550, 9879]
---

# What NumPy's Python files and programs with NumPy need of the evaluated path

## Problem

Of 28 Python files of NumPy 2.5.3, our parser took 3 (measured 2026-12-26 at b531bc09c). Missing were mostly `try`,
`*,` and `/` among parameters, `| & ^ ~ << >>`, and annotations other than `int`, `list[X]` and `X | None`. Programs
that use NumPy combine masks with `&`, `|` and `~`, and annotate with `np.ndarray`.

## Implementation Plan

- Parser: one method reads all parameters (functions and lambda) with their marks. An annotation that the typed
  translation does not take is read as any expression and refused only when that translation needs it.
- `staged/exceptions.ts`: `raise` and `try`. Exceptions are caught at compile time. The program that is left cannot
  catch anything, so a `try` whose left code could raise is refused with its line.
- `staged/standard/exceptions.ts`: Python's exceptions as classes, in Python. A program can extend them.
- `operators.ts` has one table of the methods for operators; the ones for `+=` and those that a class may define are
  derived from it, where there were three lists.
- `with` uses the same check as `try`.
- The typed translation refuses all of it, with the line.

## Acceptance criteria

- 14 new programs in `tests/fixtures/python/evaluated/programs.txt` print and raise what CPython 3.13 does.
- The three evaluated fixture programs have the same bytes as before.

## Result

Both hold (`tests/issue-9550-evaluated-python.test.ts`). Not supported, and refused with the line: `yield`, `nonlocal`, `else` behind a loop, `import *`, bit operators
on numbers that only the run knows.
