---
id: 9705
title: "Python: exceptions of the program's own"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9607, 9669]
---

# Python: exceptions of the program's own

## Problem

`class ParseError(ValueError): pass` is refused, and so is every module of the library that defines an exception.

## Implementation Plan

- An exception is an object with a name and a text (#9607), and `except` asks for the names below the one it names. A class without code of its own is one more name in that tree,
  so nothing changes in the program that is made.
- The tree becomes an object of the program (`Exceptions` in `exceptions.ts`), to which modules add their classes, those of the library too. A module that is imported
  is read at once, since `except` has to know all names below one.
- `type(error).__name__` gives the name.

Quality: the names of our own modules, such as `json.JSONDecodeError`, go the same way as the others, so the lookup by module and name goes away.

Acceptance: programs with own exceptions print what CPython 3.13 prints on both backends or are refused with the line.

## Result

`own-exceptions.py` and 18 small programs print what CPython prints or are refused: raised by a call or by the name alone, kept in a variable, from a generator, with a cause, below
`KeyError`, whose text is that of the key as code, and unhandled.

## Not in this issue

- An exception with `__init__`, fields or methods, or with two bases: it needs classes that extend others.
