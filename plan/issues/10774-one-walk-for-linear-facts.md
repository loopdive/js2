---
id: 10774
title: "Linear memory: one walk finds what the analyses ask about a function"
status: done
completed: 2026-12-31
priority: medium
feasibility: medium
task_type: refactor
area: codegen
goal: platform
created: 2026-12-31
related: [10767, 10183]
---

# #10774 — One walk for the facts of a function

## Problem

Eight analyses of `src/backend/linear/` ask something about every function of the program: `CallGraph`, `LoopFields`,
`AllocatingCode`, `FreeRecords`, `FunctionTable`, `tidyFunctions`, `memoryAtEnds` and `keepsObjects`. Each had a walk of its
own over the code (nine in all), and each its own small record of what it found.

A native program is to run on a runtime that is compiled once (#10767, step 2). Then the code of the library's functions is
not there, and what these analyses ask about it has to be stored beside the library. For that it must be one record.

## Implementation Plan

- `src/backend/linear/code-facts.ts`: `factsOf(code)`, one walk, remembered by the code as before (`rememberedByCode`).
  Numbers, sets and lists only, except for the loops of a function: a loop has facts of its own.
- The analyses take their answers from it. Removed: `callsIn`, `writesIn`, `newIn`, `temporariesIn`, `namedIn`, `storesIn`'s
  walk, `isUntidy`, and three walks in place.
- `CallGraph.reachingWhere(test)` replaces five copies of "the functions whose code ..., and what leads to them".

Acceptance: the modules stay byte-identical, no analysis walks the code of whole functions itself, no more lines in
`src/backend/`, compile time unchanged.

## Result

- 12 of 12 modules (four programs for commands, for linear memory and as a quick build), and Acorn, DeltaBlue and Richards
  for commands and as quick builds, are byte-identical to main 50839c28ae (2026-12-31).
- Compile time of Acorn, one run each, two compiles at a time: 47.8 and 49.6 s for a command, 42.5 and 41.7 s as a quick
  build (main, branch): no difference that one could tell from noise.
- The backend has as many lines of code as before, with one walk in place of nine.
