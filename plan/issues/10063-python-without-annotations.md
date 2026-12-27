---
id: 10063
title: "A Python file that TypeScript imports needs no annotations"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: python
goal: ir-full-coverage
depends_on: [9504]
---

# Imported Python without annotations

`readings.py` of the page `/demos/python-import/` without its annotations is refused: "the parameter 'count' needs a
type" (main f044b0e13, 2026-12-27). Its code tells every type.

## Implementation Plan

A pass over the syntax tree in front of the typed translation, in `src/frontend/python/annotating/`, which fills in the
missing annotations. `imported/join.ts` calls it; nothing behind it changes.

- `terms.ts`: types with open places, and `unify`. `rules.ts`: what operators, order, elements and later assignments say,
  asked until nothing new comes out, then the defaults (`float`, a list). `signatures.ts`: built-in functions and
  methods. `module-terms.ts`: the functions, classes and variables. `flow.ts`: reads the code. `annotated.ts`: puts the
  annotations into the tree.
- A guess needs no proof: the typed translation refuses each place where an annotation does not fit, also an `int` that
  gets to a `float`, and the border checks what TypeScript passes.
- Only imported files. A program in Python alone goes through the evaluation (#9886) or CPython's objects (#9882).

Acceptance criteria:

- [x] `readings.py` with and without annotations gives the same bytes, on both backends.
- [x] Programs without annotations print what CPython 3.14 prints, or are refused.
- [x] Files with all annotations keep their bytes.
- [x] Quality: one concern per file, no second type checker, no change to the typed translation.

## Result

`tests/issue-10063-python-without-annotations.test.ts`. The programs in `tests/fixtures/python`, imported and stripped
of all annotations: 7 of 20 print what CPython prints, 12 are refused with the line (they need unions, None among numbers, or
functions as values), and one prints nothing because its code runs as `__main__` only. No output was wrong.
