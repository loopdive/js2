---
id: 9943
title: "A function that nothing runs has no code in the module"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7354, 8948, 9782, 9878, 9902]
---

# #9943 — Functions that nothing runs

## Problem

A bundle holds every method of a class and every export of a CommonJS module, because a bundler can't tell which of
them run. js2 compiles them all: each is reachable through its function object, so wasm-opt keeps it too.

## Measured before (2026-12-27, main 831b99785 with #9878 and #9902)

The object flow of the whole program (#8948) tells which functions run. Share of the source in functions that it never
sees run, with an input that is a number:

| Bundle (esbuild) | Never run | Objects that unknown code may have |
| --- | --- | --- |
| semver | 42 of 173 functions, 33 % of the source | 0 of 900 |
| js-yaml | 0 | 266 of 878 |
| eventemitter3 | 0 | 36 of 118 |
| minimatch | 10 of 146, 8 % | 4 of 637 |
| marked | 18 of 140, 5 % | 0 of 923 |
| Acorn | 6 of 354, 0.4 % | 0 of 1,321 |

One value that the analysis does not know can be any object that unknown code has, so one such place keeps everything:

- eventemitter3: the copy of a CommonJS module's exports for an `import`. `Object.getOwnPropertyNames` of a function
  gave names that are not spelled.
- js-yaml: `Error.captureStackTrace(this, this.constructor)` had no row in the tables of built-ins.

## Implementation Plan

- `object-flow/objects.ts`: `ownKeys()` of a function also names `name` and `length` (`Shape.inherentNames`).
- `object-flow/evaluation.ts`: `modules[names(modules)[0]]` reads a name that the list has, by `listedNames` (#9878).
- `object-flow/built-ins/errors.ts` (new, next to the other tables): what V8 stores in an error, the row of
  `Error.captureStackTrace`, and the hook `Error.prepareStackTrace`, whose result was taken for a text before.
- `classes/sealed-program.ts`: `ProgramObjectFacts.neverRuns` hands on `Functions.isEverReached`.
- `prepared-program/program-source-units.ts`: such a function gets the abort body of #7354 U, which exists for functions
  that can't be lowered: its object, name and length stay, and running it would end the program instead of giving a wrong
  answer. `hasAbortBody` is the one question for both reasons.

Acceptance:

1. `tests/issue-9943-functions-that-never-run.test.ts`: the code is gone where nothing runs it, and stays for each way
   in which the language runs a function implicitly. Both backends.
2. test262 samples with the analysis forced on for every program: no new failure.
3. eventemitter3 and js-yaml have at most a few objects that unknown code may have.
4. Quality: no second kind of body without code, no second list of names.
