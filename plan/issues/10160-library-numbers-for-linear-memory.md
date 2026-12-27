---
id: 10160
title: "A library's code for linear memory is the same in every program on it"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
task_type: performance
area: backend, testing
goal: test262-conformance
sprint: current
parent: 8538
related: [8635, 9840, 10129, 10145]
---

# Type numbers and table slots of a library that no program changes

A program on a compiled library is lowered for linear memory together with the library's bodies (#9840). The backend
numbers types and functions over the whole program, so one more type or function of the program shifts the numbers in
the library's code. Everything behind it that could be kept from one program to the next is then different: the native
functions that clang builds (#10145), and later the lowered library itself and packages that are linked (#10129).

## Measurement before (2026-12-27, main 95f5e2ddc, the library with Temporal and Intl of the test262 run)

- The library has 1,743 types, 450 different ones. Eight tests on it added 0 to 7 types, at most 5 below one type of the
  library (`js-object`).
- Its code makes values of functions of 9 types and asks for 34 more or the same ones, 36 in all of 358.
- Compared as LLVM text with names for functions and globals, 21 to 35 % of the text of two programs differed, nearly
  all of it type numbers, table slots and the size of the table.

## Implementation Plan

- `src/backend/linear/library-part.ts`: how many entries of a program are its library's, and the size of a room.
- `DeclaredTypes`: numbers are given out as if the library were alone. Behind the subtypes a library type has in the
  library, inside its interval, is room for 16 types of programs, or for as many times 16 as a program needs. A type test
  stays one interval.
- `FunctionTable`: the same for the function types that the library uses, with room for 64 functions each. The size of
  the table is rounded up, because native code compares a slot with it.
- A program that needs a larger room moves what lies behind it. It is still right, and equal to others of that size.
- Reuse: `isExtensible` in `type-layout.ts` replaces the expression in `canonicalTypes`; `FunctionTable` answers the
  slots of a type from the intervals it gave out instead of searching all functions.

## Acceptance criteria

- The lowered functions of a library are equal in two programs that add different numbers of types and functions, up to
  the indices of functions, globals and signatures that the backend adds behind the program's own.
- A program that adds more than a room holds still answers right.
- Programs without a library are the same byte for byte.
- One rule for what a room is, in one module; no second way to number.

## Result (2026-12-27)

- Two tests of the test262 run on the library: 57 of 7,737 functions differ as LLVM text with names, nearly all of them
  the program's own; 92 % of the text is equal, 65 to 79 % before.
- 12 files of Temporal and Intl on three targets, together with #10145, 3 workers, before and after run in turn twice:
  native programs 125 and 126 s before, 104 s after; all of it 121 and 123 s before, 114 and 116 s after. Building the
  shared object once is in all four figures, so a longer run gains more. All rows pass before and after.
- 300 proving programs for WasmGC and 135 for linear memory, without a library: the same outcome, byte for byte.
- An adversarial review found no wrong result. It asked for rooms that grow instead of a second way to number, for tests
  of what is not recognized, and for a test of the numbers on a real library. All three are done.
