---
id: 10716
title: "Python: dataclasses"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9349, 9621, 10623, 10703]
---

# Python: dataclasses

## Problem

Typed programs mostly describe their data with `@dataclass`. The typed frontend refuses every decorator, so such a program only runs on the staged path (#10623), with CPython's `dataclasses.py` and without the types that the program declares.

## Implementation Plan

- **`dataclasses.ts`**, with what the program writes in `dataclass-fields.ts` and the syntax of the methods in `dataclass-methods.ts`, turns the class into one without the decorator and with the methods that Python writes for it, as syntax and before any type is known: `__init__`, `__repr__`, `__eq__`, the four for the order. The rest of the frontend sees a class like any other. `PythonModule.define` asks for it once for each class (`derived`).
- **Comparisons**: `__eq__`, `__le__`, `__gt__` and `__ge__` of any class, beside `__lt__`. Python asks the right one if the left one cannot tell or is None. Inside of containers it first asks whether both are the same instance.
- **`default_factory`** is a function of the module that a call without that argument asks (`Parameter.isMade`).
- **`frozen`**: a write outside of `__init__` raises `FrozenInstanceError`; the hash comes from the fields, in a function of its own as a class can hold itself.
- **`data-instances.ts`** has `replace`, which reuses the binding of arguments that all calls have.
- **Removed**: the two copies of the call of a library function in `lower-expression.ts` are one.

Acceptance: the same output as CPython 3.13 on both backends, or a refusal with the line. One concern for each new file. The methods that Python writes need one rule of their own: they take no None for an order.

## Result

- `tests/fixtures/python/data-classes.py`, which `tests/issue-9491-python-frontend.test.ts` runs, `tests/issue-10716-python-dataclasses.test.ts` for the refusals and the import in TypeScript, and 160 random programs: the same as CPython 3.13 on both backends. One known difference shows here too: a `nan` equals nothing, also as the same object in a tuple.
- The review found that containers asked `__eq__` for one and the same instance, that `in` asked the wrong one of two, that a `default_factory` was looked up at each call, and that a decorated or async `__post_init__` lost that. All of it is fixed or refused. Left and in the README: a `@dataclass` that holds itself has no text.
