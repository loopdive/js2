---
id: 9657
title: "Python: dictionaries, the operator in, lists of bool"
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
related: [9491, 9621, 9651]
---

# Python: dictionaries, the operator in, lists of bool

## Problem

Nearly every Python program uses a dictionary, and `json` returns one. The typed frontend refuses them, and `in` and lists of `bool` too.

## Implementation Plan

- **A dictionary is a struct of lists (`dictionaries.ts`):** keys and values in their order, hashes, an open addressed table, two counts. No new IR, and
  both backends get it at once.
- **Its code is Python (`dictionary-code.ts`):** functions without types, which `generic.ts` makes for each pair of key and value types, as for
  `iterables.ts`. Only the hash and the place in the table are instructions of their own.
- **Views** (`keys`, `values`, `items`) are the same struct under another type, so a loop, `len` and `list` ask the dictionary each time, as in Python.
- **`KeyError`** has the text of the key as Python code, so programs can raise it now.
- **Lists of `bool`** hold numbers, because the vectors have no elements of the type `i32`. `listOf` then has an answer for every type, and five
  refusals at its callers go.

Acceptance: programs print what CPython prints on both backends or are refused with the line.

## Result

- 160 random programs with dictionaries (six types of keys, eight of values; literals, loops, deletion, growth, `try`) print the same as CPython
  3.12 on both backends, none is refused.
- Three million updates (2026-12-26, in a container, one run each): with `int` keys 0.30 s on WasmGC and 0.33 s on linear memory against 0.24 s in CPython, with
  `str` keys 0.49 s and 0.70 s against 0.22 s. CPython's dictionary is C code and keeps the hash of a string.

## Not in this issue

- Sets, `dict(…)`, `**` in a literal, dictionaries at the border to TypeScript, a hash that strings keep.

## Review (2026-12-26)

See 9634. For dictionaries: equal keys of two types (`1`, `True`, `1.0`) are one entry; an iterator remembers the size at its creation and raises again on
every further step; views can go to functions of the library; messages of `get` with too many arguments.
