---
id: 10177
title: "Python classes without annotations keep static layouts, and fields can hold any value"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9882, 10087, 10150, 10166]
import-cycles-allow:
  - frontend->ir: 59 # 2026-12-27 (#10177): the grant of #10087, restated; this change adds no edge
---

# Classes without annotations

## Problem

`class Vector:` with `def __init__(self, x, y)` was refused ("a field cannot hold any object yet"), as were
`self.next = None` and `__lt__(self, other)`. That is how most Python classes are written. Methods had versions for each
combination of argument types already (#10087), but `__init__` cannot: all instances of a class have one layout.

## Implementation Plan

1. `places.ts`: a parameter of `__init__` and a field without a declared type is a _place_. It has one type for the
   whole program: that of the first value, and if another value does not fit, a type for both from the next translation on
   (`int` and None: `int | None`; `1` and `"a"`: `int | str`; an object or a long integer beside something else: an object).
2. The knowledge of the open types of empty literals (#10150) keeps these types, so nothing new has to be stored or
   to be made valid for the next translation. `None` in a place is one more literal whose type the rest of the program tells.
3. A field can hold `INTEGER` and `OBJECT`: read with a reference, and what was there is released when it changes.
4. A value from a place that an operation needs as an object (`PythonValue.place`) makes the place one for objects.
5. The special methods without types get a version for instances of their class. What `__str__` and `__lt__` answer is
   checked where Python calls them.
6. A class whose `__init__` has parameters without types and that nobody uses is not translated, like such a function.

Structure and reuse: `currentType` leaves `empty-literals.ts` and `commonType` leaves `literals.ts` for files of their own, since places need both;
a read from anything that other code can change is `PythonBody.shared` for variables, lists and fields.

Acceptance: the same output as CPython; typed programs keep their bytes; no code twice.

## Result

Node 24, 2026-12-27, 300,000 rounds of a vector class without annotations (two calls of methods and one new instance each): 3.0 ms, CPython
3.14 51 ms; 46,707 bytes. The compiled program has the same struct and direct calls as with annotations.

Of the 908 programs of earlier reviews none is worse and 5 more run. 820 generated programs with classes print what
CPython prints. Test: `tests/issue-9882-python-objects.test.ts`, fixtures `classes-without-types` and `fields`.

An independent review compared 832 more programs. It found no wrong output, an endless translation of `self.x = [self.x]`, and
trees whose first node has no children refused. Both are fixed: a place that changes its type more than 8 times is an object, and a
`None` that comes first says nothing about what else comes there. The methods of a class without any annotation now calculate with
integers of any length, also those without parameters.

Not in this change: `a.kids[0]` and `for kid in a.kids` where `kids` can be None and has instances inside (the next issue), and an instance as an object, for example in a list beside a text that a function takes without a known type.
It is refused with a message. Numbers that are `int` in one instance and `float` in another are objects when the program
calculates with them, which is right and slow.
