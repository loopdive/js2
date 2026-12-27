---
id: 9829
title: "Compiling a TypeScript program that imports Python crashes"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: xs
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
language_feature: python
goal: ir-full-coverage
depends_on: [9504, 9577]
---

# A Python import crashes the compiler

`Cannot read properties of undefined (reading 'id')` in `src/frontend/python/imported/join.ts`, for every program that
imports a Python file, since [#9577](./9577-functions-nothing-reaches.md) (found by bisecting main: c0da3241e).

#9577 leaves out functions that nothing reaches. The TypeScript module that stands for the Python file has two kinds of
functions that only Python code uses, or nobody: `$raise`, and the entries of exports that the program does not import.
`join.ts` looked for both by name and found none.

## Implementation Plan

- `facade.ts`: `$exits`, which every entry calls so that the analyses see what Python can do, always exists and calls
  `$raise` too. The case without exits goes away.
- `join.ts`: an entry without a place in the program gets no body.

Acceptance criteria:

- [x] `tests/issue-9504-python-import.test.ts` passes: 13 of its 21 tests failed.
- [x] The two branches for modules with and without exits become one.

## Result

The tests of the Python frontend (9491, 9504, 9518, 9520, 9550) pass.
