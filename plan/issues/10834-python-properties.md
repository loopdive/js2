---
id: 10834
title: "Python: @property, @staticmethod and @classmethod"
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
related: [9349, 9504, 10716, 10775, 10810]
---

# Python: `@property`, `@staticmethod` and `@classmethod`

## Problem

Most typed classes use at least one of these decorators. The typed frontend refuses all three.

## Implementation Plan

- **`member-kinds.ts`** (new) replaces them before types are known. A property becomes the methods `get x` and `set x`, the names that fields of objects of TypeScript already have, so reading and writing goes through the same `accessor`. A static method has the mark `isStatic`. A class method is one whose `cls` is the name of the class, as no class has another one below it.
- **`initial-setters.ts`** (new): `self.x = value` in `__init__` gets the code of the setter, which mostly gives the field behind the property its first value.
- **`instances.ts`** reads and writes through an accessor wherever there is one; `staticMethod` finds `A.parse` for a call, an argument and `partial`.
- **`imported/facade.ts`** gives both to TypeScript.
- Reuse: `mentions` moves from `own-equality.ts` to `names.ts`, and the type of `self` from the parser to there. No new kind of instruction.

Acceptance: the same output as CPython 3.13 on both backends and with CPython's objects, or a refusal with the line. One module per concern, no second way to read or write a field, and no second walk over the code for what `names.ts` has.

## Result

- `tests/fixtures/python/properties.py`, which `tests/issue-9491-python-frontend.test.ts` runs, `tests/issue-10834-python-properties.test.ts` for the refusals, a test in `tests/issue-9504-python-import.test.ts` for TypeScript, and 270 random programs on WasmGC, linear memory and with CPython's objects: no difference from CPython 3.13.
- An independent review compared 176 more programs and 39 with TypeScript. Fixed from it: a setter that uses the name `__init__` has for the instance, a property `toString` in TypeScript, a function of the program called like a decorator, and setters with a keyword-only parameter; `self.clamp(v)` in `__init__` and setters for `int | None` work now.
- Left out: types that an imported file leaves out are not found for these methods.
