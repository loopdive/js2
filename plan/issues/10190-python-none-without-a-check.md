---
id: 10190
title: "Python values that can be None are used without a check, and a variable can start with None"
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
related: [9882, 10087, 10150, 10177]
import-cycles-allow:
  - frontend->ir: 59 # 2026-12-27 (#10190): the grant of #10177, restated; this change adds no edge
---

# None without a check

## Problem

`for kid in node.children` with `children=None` in `__init__`, `previous = None` before the loop that turns a linked list
around, and `best = None` before a search were refused where instances are inside: the operation wanted an object, since only an
object can be None there, and an instance cannot be one yet ("a value of type Node cannot be used as an object yet"). For
other types they ran on objects, which is right and slow.

## Implementation Plan

1. `required` in `operands.ts`: an operation that None does not have asks while the program runs and raises Python's error, by one
   function of `prelude.ts` for each message: `len`, `[]`, slices, item stores, `in`, loops, unpacking, methods, `join`, `-x`, the functions of `math`,
   and a place with a declared type. After that the value has its type. Only with the option `objects`: without it a program keeps
   today's error message and its bytes.
2. A variable whose first value is `None` gets `Optional` of an open type, as a field does (`expectedFor` of `places.ts`), which `match` decides by the next value.
   It keeps one place in a function with versions, where a variable otherwise has one for each type.
3. The same for an argument `None` of a parameter without a type. All calls share one open type, at the parameter, so `None` makes one version.
4. The same check for both sides of `+`, `<` and the other operators (`requiredForOperator`).
5. `commonType` matches the types that it brings together, so `x or Node()` says what `x` is.

Structure and reuse: one new file, `operands.ts`, which has the check once for one and for two values and takes the error for values without an order out of `comparisons.ts`. `withoutNothing` replaces the same condition everywhere; `expectedFor` serves fields, variables and parameters.

Acceptance: the same output as CPython; typed programs keep their bytes; no code twice.

## Result

Node 24, 2026-12-27, eight binary trees of depth 14 without annotations (`left=None, right=None`): 4.4 ms, CPython 3.14 61 ms; 63,082 bytes. Refused before.
The search for the largest value (`if top is None or x > top`) has 25,112 bytes instead of 687 KB, and as a method with a field 63 KB instead of 689 KB, since neither needs an object now.

Of the 908 programs of earlier reviews none is worse and 2 more run. The 21 typed fixtures have the same bytes with and
without the option. 860 generated programs with None in variables, fields, parameters, results and containers: 841 print what CPython
prints, 19 are refused with a message, none prints anything else. 300 more put operators between such
values: 291 agree, 3 calculate powers without end in CPython too, and the others end with an error of another text or type for numbers
that no program here can hold (complex numbers, texts beyond the memory, powers beyond a float). Test: `tests/issue-9882-python-objects.test.ts`, fixture `values-that-can-be-none`.

An independent review compared 1,112 more programs. It found an endless translation (`copy = None` and `if value: copy = value` with a
parameter `value=None`), and programs that ran on objects before and were refused: such a variable in a place with a declared type and in `math.sqrt`. These are fixed.

Two programs that ran on objects before do not any more. `a is b` is refused if both can be numbers, as it is for other numbers. And a number at the top level of
the program that started as `None` now has the bound of `int`, as every other one there: beyond it the program ends with `OverflowError`. The next issue lifts that bound.

Not in this change: `del a.xs[0]` and `a.xs += [1]` where `a.xs` can be None still need objects. Instances as objects. So a variable that holds instances and, at another time, numbers is still refused, and so is
`f() or Node()` if `f` returns nothing but None.
