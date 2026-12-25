---
id: 9186
title: "Node's own library runs as a compiled library"
status: done
sprint: current
created: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: low
task_type: feature
area: ir
language_feature: libraries
goal: ir-full-coverage
related: [8635, 8757, 9038, 9098]
test: tests/issue-8635-program-on-compiled-library.test.ts
---

# #9186 — Node's own library as a compiled library

## Problem

#8635 compiles a library once and links programs to it. Node's own JavaScript
library (#9038; 41,023 lines with `stream`) showed four gaps, measured on
2026-12-24 with that branch:

1. A constructor (`Map`), `String.fromCharCode`, `toFixed` or
   `Error.captureStackTrace` that only the program names, called inside the
   library, stopped the program: the library's runtime did not hold it.
2. The locals of a library's functions were not shared (#8757). The compile
   needed more than 13 GB, and V8 refuses a function with over 50,000 locals.
3. A program that writes computed keys and calls `isNaN` directly was refused
   on a library.
4. The same for the functions of a program on a library.

## Implementation Plan

- `WHOLE_RUNTIME_OBJECTS` (`src/ir/program/whole-runtime-objects.ts`) names the
  missing built-ins, from the catalogs that already list them.
  With them the constructors that `Reflect.construct`, a class heritage or
  `new C(...list)` can reach; `RegExp` with a list still stops the program.
- `shareLocals` looks at each function alone, so it is right for an open module
  too: `presentLibrary` and the early return of `lowerPreparedProgram` use it.
  WASI programs take the same return, so theirs are shared as well; no test counts
  them, because the path takes typed programs only there.
- `globalObjectKeys` (`src/ir/program/native-realm-requirements.ts`): the
  storage of a whole runtime holds each global function. A name the program
  calls directly is not live there, so a write of it stops the program instead
  of giving a wrong answer. A program that declares one of them itself is refused
  by name, beside the same check for a library (`refuseReplacedGlobal`).
- Quality: no new pass and no new list; one lowering for all targets behind
  the passes.

## Result

- Node's library compiles in 948 s with 9.2 GB; a program on it takes 30 to
  200 s. 143 of 187 of Node's own test files pass on it (156 on Node with the
  same stand-in for its C++ part).
- `tests/issue-8635-program-on-compiled-library.test.ts` has a case for each
  gap. Without the sharing, the longest function of its program has 140 groups
  of locals for 20 statements and 83 for 10; with it, both are equal.
