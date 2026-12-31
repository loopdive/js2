---
id: 10775
title: "Python: enum"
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
related: [10716, 10746]
---

# Python: enum

## Problem

Programs with types name their states with `Enum`. The typed frontend refuses every class that extends another one, so it refuses these programs too.

## Implementation Plan

- **`enum-members.ts` and `enum-values.ts`** read the class and calculate the value of each member, so the compiler knows which names stand for one member and what type the values have.
- **`enums.ts`** replaces the class before any type is known, as `cached-functions.ts` does with a function: a class with `name` and `value`, a variable for each member, a list of them, and two functions that search it. `enum-uses.ts` puts these in place of `Color.RED`, `Color(1)`, `Color["RED"]` and `for color in Color`. Nothing behind that knows about enums.
- **`mixed-members.ts`**: a member of an `IntEnum` or a `StrEnum` stays an instance. It becomes its number or its text where an operation or a type needs one, in the places that already convert values: `adapted`, `required`, the comparison, the hash.
- **Removed**: the code that puts written Python at a place of the program and the search for the names of an import are shared with `cached-functions.ts` (`written-code.ts`).

Acceptance: the same output as CPython 3.13 on both backends and with CPython's objects, or a refusal with the line. No new kind of instruction. Programs without an enum compile to the same bytes as before.

## Result

- `tests/fixtures/python/enums.py`, which `tests/issue-9491-python-frontend.test.ts` runs, `tests/issue-10775-python-enum.test.ts` for the refusals, and 150 random programs: the same as CPython 3.13 on WasmGC, linear memory and with CPython's objects.
- An independent review compared 175 more programs. Fixed: None in the place of a member (`plainOrNone` makes an optional number of it, so that everything behind it treats None as before), `json` with an `(int, Enum)`, `max` and `min`, an own `__lt__` beside `int`, a default of a dataclass from an enum further down, the name `mro`, `join` and the methods of texts. A place for an `int` or a `str` no longer takes the member of an enum whose text is not that of its value: it would print the value without saying so.
- Fixed on the way: an instance that is None in a place of the type `C | int | None` raised a `TypeError`.
