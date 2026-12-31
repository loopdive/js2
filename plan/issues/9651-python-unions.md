---
id: 9651
title: "Python: values of several types and isinstance"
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
related: [9491, 9621, 9642]
---

# Python: values of several types and isinstance

## Problem

A variable, a field or an element of a list has one type. Python's library puts numbers, texts and lists into one variable, `json` above
all, and typed programs write `int | str` for it. The frontend refuses both.

## Implementation Plan

- **Representation (`unions.ts`):** a struct with the number of the type, an `f64` for every kind of number and a reference for the rest. No new IR.
- **What a condition tells (`narrowing.ts`):** the facts of [#9642](9642-python-optionals.md) become "the value of x is not of the type T", of which "x is not
  None" is one case. `isinstance` adds the types that are ruled out; if one type is left, the variable is read as that.
- **Tests that are decided:** where the types answer `isinstance`, only the code that runs is translated. Functions of the library
  without types need that too, since they ask for the type of what they get.
- **Equality:** lists of one type compare their elements; values of two kinds are never equal, instead of a refusal.

Acceptance: programs print what CPython prints on both backends or are refused with the line.

## Result

- 200 random programs with unions, `isinstance`, branches and loops print the same as CPython 3.12 on both backends or are refused.
- `merge` of `heapq` still needs iterators of several types and their bound methods in one list; it stays refused.

## Not in this issue

- `object` and `Any`, whose types are not listed; arithmetic on `int | float`; dictionaries.

## Review (2026-12-26)

See 9634 and 9642. For unions: a value is converted on every assignment, also `u += 1` and unpacking; `int | str` fits into `int | str | None`; code
that no type can reach is not translated.
