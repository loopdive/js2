---
id: 9497
title: "Python classes on the structs of the sealed instances"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 8948]
import-cycles-allow:
  - frontend->ir: 40 # 2026-12-25 (#9497): a frontend builds IR; nothing in src/ir imports src/frontend/python, so no cycle of files grows
---

# Python classes

## Problem

The Python frontend ([#9491](./9491-python-frontend-poc.md)) refuses classes. Its issue says that the shared core lacks
objects with fixed fields: the Prepared path refuses `object.new` and vectors of vectors.

## Implementation Plan

**Measured first (2026-12-25, main 131bea67, IR built by hand, both backends).** The core has the mechanism, under
another name: `IrClassShape` with `class.new`, `class.get` and `class.set` (#8948, the sealed instances of JavaScript)
works with fields of numbers, strings, vectors and instances, with recursive and null references, and for instances as
parameters and results. Vectors of `externref` views hold instances, strings and other vectors.

**So nothing is added to the core.** A second mechanism (`object.*` on the Prepared path) would repeat this one. The
threads that work on sealed instances were told what the frontend relies on.

**Structure**, all in `src/frontend/python/`:

- `classes.ts`: a class as a type, with its struct. `instances.ts`: what code does with instances and None.
- `targets.ts`: variable, element and field as one kind of assignment target, for `=` and the augmented forms.
- `initialization.ts`: the proof that an instance is complete. `annotations.ts`: what Python evaluates in an annotation.
  `texts.ts`: `str` and `repr` of every type.
- `types.ts`: types are objects that exist once instead of a fixed set of names, so lists of anything follow.
- The support code for lists is written once, for `list[T]`, instead of once per element type from a text template.

**Semantics.** A value of a class can be None whatever the annotation says, as in CPython; each access checks it unless
the value is surely an instance (`self`, a new instance). The fields are what `__init__` assigns. The flow analysis that
finds unbound variables also proves that nobody sees an instance before it has all its fields.

**Acceptance.** As in #9491: equal to CPython 3.13 on both backends or refused with the line; no instruction of the
JavaScript dialect; no change under `src/ir/`; one concern per module.

## Result (2026-12-25)

- `tests/issue-9491-python-frontend.test.ts` with the fixture `classes.py`: same output as CPython 3.13.18 on both
  backends.
- A review with fresh context wrote about 145 further programs, 500 random class programs and 9,000 mutations. It found
  eleven differences in corner cases (a `__repr__` that a list calls before a name is bound, a function outside of a class
  named `__init__`, what a `__str__` prints while `print` writes, shadowed names). Eight are fixed or refused now, with
  tests; three are listed as known differences in the README (endless `__repr__`, Python's hints, memory on linear).
- No file outside of `src/frontend/python/`, the tests and the plan changed, so JavaScript output is the same.
- Median run time in ms, Node 22, one machine, one run of the comparison (3 calls for CPython, 9 for the others). "JS" is
  a hand-written equivalent in V8.

| Program | CPython | WasmGC | Linear | JS |
| --- | ---: | ---: | ---: | ---: |
| n-body, 20,000 steps | 88 | 2.1 | 3.6 | 1.6 |
| binary trees, 4 × depth 16 | 204 | 23.6 | 6.9 | 17.7 |
| search tree, 100,000 keys | 206 | 20.4 | 21.4 | 31.2 |

## Found on the way

A struct field of a vector type is immutable (`program-sealed-classes.ts`: `mutable: field.type.kind !== "vec"`), and a
`class.set` on it gives an invalid module instead of an error of the compiler. The frontend stores lists as `externref`.
