---
id: 9621
title: "Python's library from its own source: bisect and heapq"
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
related: [9491, 9550, 9607]
---

# Python's library from its own source: bisect and heapq

## Problem

The project lead wants Python's standard library: modules written in Python compiled as they are, the others over WASI
or bound directly. The typed frontend needs annotations, and CPython's files have none. `bisect` and `heapq` are the
smallest modules that show the way.

## Implementation Plan

- **Sources:** `third_party/cpython/Lib/*.py` from CPython 3.13.18 without a change.
  `scripts/build-python-library.mjs` writes them into `src/stdlib/generated/python-library.ts`, since only `dist` ships.
- **Types:** one function for each combination of argument types (`generic.ts`). A first translation of the body finds
  the type of the result (`inference.ts`) and is thrown away. None and functions as arguments are part of the
  combination, so `key is None` is decided and `key(x)` is a direct call. No dynamic values, no new IR.
- **Seams:** `PythonModule` knows where its code is from (program, prelude, library). `arguments.ts` is the one place
  that gives values to parameters; own functions, methods and classes use it too and so take arguments by name.
  `callNamed` in `lower-expression.ts` is the one place that decides what a called name means, for a name in the text
  and for a function that is an argument; `newException` in `exception-values.ts` makes built-in exceptions for it and
  for `raise`.
- **Language:** a bare `*` in parameters, `>>` and `<<` by a constant, `a, b = x, y`, `reversed(range(…))`,
  `list.insert`, the order of texts, `__lt__`, conditions with parts of different types. The parser also reads `&`,
  `^`, `|`, `yield` and `import *`, which are refused where they would matter.

Acceptance: programs print what CPython prints on both backends or are refused with the line; programs without the
library compile to the same bytes; a refusal inside of the library names the call in the program.

## Result

- 200 random programs with `bisect` and `heapq` on `int`, `float` (with nan and -0.0) and `str`, with and without `key`,
  print the same as CPython 3.12 on both backends; the one difference is the text of the `IndexError` for an empty heap,
  which CPython's version in C words otherwise.
- The fixtures `algorithms`, `classes` and `numbers` compile to the same bytes on both backends.
- One million `heappush` and `heappop` and 20,000 `insort` (2026-12-26, in a container, one run each): 0.65 s on linear memory, 0.88 s with
  WasmGC, 0.73 s in CPython with its versions in C, 2.75 s in CPython with the same Python code.

## Review

An independent review (2026-12-26, fresh context, about 860 programs and 25 imports from TypeScript, also for
[#9607](9607-python-exceptions.md) and [#9629](9629-python-tuples.md)) found 25 points: five wrong results, three
crashes, and the rest messages, duplicates and text. All are fixed; each wrong result and crash has a test. The largest:

- A limit of the frontend, such as the size of an `int`, could be lost in a `return` inside of `finally`. It is a trap now.
- Names without a value behind a call from the library into a class of the program were not seen.
- Two types with one name shared a function of the library. Types have a key now that is not their text.

## Not in this issue

- `merge`, `nlargest` and `nsmallest`: tuples, `iter` and generators.
- A lambda or a method as `key`.
- Imports of library modules by each other, and code at the top level of a module.
