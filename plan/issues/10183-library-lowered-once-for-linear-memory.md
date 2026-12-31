---
id: 10183
title: "Lower a compiled library for linear memory once, not in every program on it"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: hard
task_type: performance
area: backend, testing
goal: test262-conformance
sprint: current
parent: 8538
related: [8635, 9840, 10145, 10157, 10160]
---

# The library's functions, lowered for linear memory once

A program on a compiled library is lowered for linear memory together with the library's bodies (#9840). The library of
the test262 run, with Temporal and Intl, has 6,917 functions; a test adds about a hundred. Half of a full run is such
tests, and each lowers the library again, with nearly the same result since #10160.

## Measurement before (2026-12-27, branch of #10160 on main 95f5e2ddc, one worker, six Temporal and Intl tests)

- `lowerToLinearMemory` takes 3.5 s of the 12 s of a compile: 2.2 s the functions, 1.1 s the analyses over the whole
  program, 0.2 s a list that `handOutPasses` built again for each function.
- `replaceTailFrames` takes 0.8 s, `shareLocals` 0.25 s, nearly all of it on the library's bodies.
- 912 of the library's functions are written again for each program, always the same, because `replaceTailFrames` turns
  calls into tail calls. They call five functions that the pass adds behind the program's own.
- 91 of its functions are the first to ask for one of the backend's helpers, 610 more add globals for their loops.

## Implementation Plan

- `src/backend/linear/function-places.ts`: the library's functions come first in the module, with the ones that a pass
  added for them, then the helpers that they call, then the functions of the program, then all other helpers. Globals
  lie in the same order. Before, helpers and their globals came behind the program, so the library's code named other
  numbers in each.
- A helper that library code asks for gets its number and signature at once and its code when the library's part is
  complete, since that code may name globals of the program.
- `ModuleSink.variable`: a global that all code shares, by name. It replaces the maps of the collector, the regions and
  the allocator, and tells such a global from those that belong to one loop.
- `src/backend/linear/kept-library.ts`: what is left of the last program on a library. Its functions go to the next one if
  the source is the same and so is everything the backend found out about the whole program that the library's code asks:
  type numbers, table slots, constants, which functions allocate, whether a field is written. Otherwise all are lowered
  again. The 91 functions that ask first for something shared are lowered in each program, which writes the helpers.
- `src/wasm/model/code-answers.ts`: an analysis asks a body once. The bodies of a library are the same objects in every
  program, so the linear backend's analyses, `replaceTailFrames` and `shareLocals` do not walk them again.

## Acceptance criteria

- A program is the same, byte for byte, whether it comes first on its library or after others.
- A program without a library is the same as before, on both backends.
- Quality: the backend's parts ask one place for shared globals; no part knows whether a function was taken over.

## Result (2026-12-27)

- 12 Temporal and Intl tests with the queue's runner, WasmGC and linear memory, three workers: compiling 201 s before,
  168 s after; the run 82 s before, 70 s after. In a profile the lowering takes 1.4 s per test instead of 3.5 s. The heap
  is about 90 MB larger.
- 36 such tests pass on both targets, 8 of them also as native programs.
- 12 tests one after another in one process give the same linear programs as each alone, by hash. 300 proving programs
  for WasmGC and 135 for linear memory, without a library, have the same outcome as on main, byte for byte.
- An adversarial review found one difference that a real program can cause: a function that a pass adds for the library
  gets another name where the program already has that name. It also found four that only programs made by hand caused:
  a variable of the program named by library code, a callee whose number is another function's, a key that is there but
  undefined, and a body whose locals are not those it was seen with. All are fixed; the first four have tests.
- The review also asked to move the choice between kept and new functions out of `module-lowering.ts`. It is in
  `kept-library.ts` now, with one shared `textOf` for the two places that compare code as text. Not taken up: one form
  for all `answers`. `TypeTests` and `LoopFields` are asked for a few of many possible questions, so they compare only
  those; the others have one answer for the whole library.
- Joined with #10157, which decides for the whole program what a function does with its memory when it ends: that is one
  of the compared answers. 135 programs without a library are the same as with #10157 alone, and the 12 tests in one
  process are again the same as each alone.
