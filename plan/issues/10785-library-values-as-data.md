---
id: 10785
title: "Linear memory: what a library asks of a program is data, not code"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
language_feature: native-programs
goal: performance
parent: 10767
related: [8718, 8710, 9840, 10160, 10183]
---

# #10785: Linear memory: what a library asks of a program is data, not code

## Problem

A program on a compiled library starts with `__library_values`: it stores what the library's code reads of the program, such
as the table of all property keys, in five globals of the library. WasmGC needs this code, since the library's module is
finished. In linear memory the program is a whole one, and yet the backend writes one store for each element: 3.2 MB of LLVM text
for a program with one class, of 7.4 MB that are the program's own (measured 2026-12-31 on the trial of #10767, clang 18,
4 cores). clang -O1 took 13.5 s for that program, and 3.5 s without this function.

## Implementation Plan

- `program-library.ts`: `withValuesFromStart` makes the stored values the initial values of the globals and leaves
  the function empty. It stands beside `withoutLibraryStart`, and both find that function by the call in front of the
  library's start (`startOfLibrary`): a program may have a function of the same name. A program in several parts keeps
  the code. What the program reaches is found before, with the values still in the code.
- `static-image.ts`: `StaticImage.globals` lays out all initializers in one call, in place of one call for each global. An
  initializer may now read a later global. The objects that the library's code names come first, so that they have the same
  address in every program, which `KeptLibrary` (#10183) and #10767 rely on.
- `module-lowering.ts`: the initial value of a global that changes is no answer about the library's code, which reads the
  global.
- Refactoring: one way to find the start of the library, not two; `StaticImage` keeps no list of the values so far, and `#store` is a third shorter. The output layer does
  not grow.

Acceptance: a module without a library stays byte-identical, library code is the same with any such values, and the
backend has one way to lay out globals.

## Result

- Five modules without a library (objects, classes, numbers; with and without WASI) are byte-identical to main.
- On the trial of #10767, six programs answer as before, and all answers about the library agree between them. clang -O1
  for the program's own code: 13.5 → 3.5 s (class, Map), 15.1 → 3.9 s (URL, JSON), 14.7 → 3.6 s (async), 2.8 → 0.8 s
  (function and object), unchanged at 0.6 s for one printed object, whose code the object of the library has.
- `tests/issue-9840-library-bodies.test.ts` was red on main: it did not say how many globals the library owns.
