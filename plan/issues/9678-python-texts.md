---
id: 9678
title: "Python: the methods of str and the module textwrap"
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
related: [9491, 9634, 9669]
---

# Python: the methods of str and the module textwrap

## Problem

A `str` has no methods in the Python frontend, so no program can split or join a text. Most modules of the library need them, `textwrap` first.

## Implementation Plan

- **The methods are Python code** without types (`text-code.ts`), like those of dictionaries: one function for each combination of argument types.
  `text-methods.ts` calls them. Searching, copies and capital letters come from the runtime that JavaScript programs use too (`runtime-calls.ts`).
- **What a character is** (`characters.ts`): one table for each property, in the form of the one for `isprintable`, and one function that searches them.
- **`str.lower` as a value** is a function of that module, so `sorted(words, key=str.lower)` needs nothing new.
- **A method of an `Any`** that only texts have asks for the type, as those of lists and dictionaries do.
- **`textwrap`** is a module of our own: CPython's is written with regular expressions, class variables and `**kwargs`.

Quality: no method has code in TypeScript, and the prelude loses its own searches.

Acceptance: random programs print what CPython 3.13 prints on both backends or are refused with the line.

## Result

- 40 methods. 180 random programs with 25 calls each print the same as CPython 3.13 on both backends, none is refused; so do 146 programs with 14 calls of `textwrap` each.
  In four more, CPython itself does not come to an end (`drop_whitespace=False` with a wide indent, for example).
- Speed (2026-12-26, in a container, one run each, a text of 124,000 characters, 20 times): `split` 52 ms on WasmGC and 74 ms on linear memory, `replace` 30 and 34 ms, `count` 20 and
  8 ms, `upper` 19 and 14 ms. All six operations of the test program together take CPython about 15 ms, WasmGC about 150 ms: its searches use the vector
  instructions of the processor.

## Simplified

- `in` for texts, the copies of `text * n` and the search in the prelude are calls of the runtime now instead of loops.
- `printable.ts` became `characters.ts`, with one search for all properties.

## Not in this issue

- `format`, `%` and format strings with a format, `encode`, `translate`, `casefold`, the class `TextWrapper`, regular expressions.
