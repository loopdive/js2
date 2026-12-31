---
id: 9892
title: "Python's exceptions and standard modules in the playground"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend, website
language_feature: python
goal: ir-full-coverage
sprint: current
depends_on: [9877, 9885, 9886]
related: [9607, 9621, 9629, 9634, 9642, 9651, 9657, 9669, 9678, 9688, 9693, 9705, 9708]
---

# #9892 — Python's exceptions and standard modules in the playground

## Problem

The branch `claude/python-stdlib` gives typed Python exceptions, generators, tuples, dictionaries, sets, unions, `json`
and CPython's own `bisect.py` and `heapq.py` ([#9607](./9607-python-exceptions.md) to [#9708](./9708-python-sets.md)). It
had no pull request, and since it began, the evaluation of programs without types
([#9886](./9886-python-without-types-in-the-playground.md)) got `try` of its own
([#9885](./9885-python-exceptions-bit-operators.md)). Its `try` was refused in every file of the playground, because a
file there is joined to a TypeScript module (`imported/`).

## Implementation Plan

| Where | What |
| --- | --- |
| `syntax.ts`, `parser.ts`, `expressions.ts` | one node for `try`, `raise` and parameters, which both translations read; #9885's form stays |
| `runtime-calls.ts` | the call for one character of a text has changed on main: it takes the text itself |
| `code.ts`, `exception-values.ts`, `imported/join.ts` | what leaves Python's code is caught where TypeScript calls it, and thrown again as an `Error` |
| `thrown-value.ts` | a limit of the frontend ends the program with a trap; the host shows what the module says about it |
| `website/playground/` | the example `queue.py`: `json`, `heapq`, an exception of its own |

**Not taken.** `try` in a file that imports from another one: what TypeScript throws is no exception object of Python. A
program whose files are all Python is evaluated instead, which handles `try` across files.

**Acceptance.** All tests of the branch pass on top of #9886; `try` works in a `.py` file that starts the program and in
one that TypeScript imports, on both backends; a program without `try` compiles as before; one parser method each for
`try` and for parameters.

## Result

As planned. `queue.py` prints what CPython 3.13 prints, on both backends.

**Next:** `random`, `collections` and `functools` from CPython's source.
