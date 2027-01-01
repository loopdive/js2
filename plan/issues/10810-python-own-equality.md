---
id: 10810
title: "Python: __eq__ for any value, NotImplemented and __hash__"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9349, 10716, 9657, 9708]
---

# Python: `__eq__` for any value, `NotImplemented` and `__hash__`

## Problem

Type checkers ask for `def __eq__(self, other: object) -> bool`, so nearly every typed class is written that way, mostly with
`if not isinstance(other, C): return NotImplemented` and a `__hash__` beside it. The typed frontend refuses all three.

## Implementation Plan

- **`own-equality.ts`** (new) makes two methods of such an `__eq__`, before types are known: one for an instance of the class, and one without `other` for everything else, in which each `isinstance(other, C)` is false. No value of the type `object` is needed. `NotImplemented` becomes None in a result `bool | None`.
- **`comparisons.ts`** asks the left one first, then the right one, then compares identities. This goes through the one function that exists for that, `asked`.
- **`__hash__`** becomes one more special method; `hashOfFields` and `hashInSet` use it. `hash(…)` is `hashInSet`, and only supported there.
- No new kind of instruction.

Acceptance: the same output as CPython 3.13 on both backends and with CPython's objects, or a refusal with the line. One module for the rewrite, no second way to compare.

## Result

- `tests/fixtures/python/equality.py`, which `tests/issue-9491-python-frontend.test.ts` runs, `tests/issue-10810-python-own-equality.test.ts` for the refusals, and 240 random programs. What is left of differences is how often `__hash__` and `__eq__` run in a dictionary or set, and sets of instances whose `__eq__` and `__hash__` contradict each other.
- An independent review compared about 145 more programs. Fixed from it: a computed None was taken for `NotImplemented`, `a != None != 3` asked `__eq__` twice, and `==` of two dictionaries asked the right value first.
- Found on the way: the hash of a tuple was the same for `(x, x)` with any `x`, and for `(x, y)` and `(y, x)`. A dictionary with 2,000 keys `(x, x)`, read 50 times, took 758 ms and now takes 4 ms; with other keys the time is unchanged (4 ms, WasmGC, 2027-01-01).
- Other fixture programs keep their size up to 6 bytes.
- A union or an optional value on the right side of `==` is no longer asked before the left side.
