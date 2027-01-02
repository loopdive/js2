---
id: 11115
title: "A program with more than 100,000 functions and globals runs its setup while it compiles"
status: done
sprint: current
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: compiler
goal: npm-library-support
related: [9059, 11112, 11113]
---

# #11115 — a started program is read through one table

## Problem

On WasmGC the top-level code of a program runs while it compiles (#9059). The compiler then reads what that code made,
through functions that it adds to the module. Each of them, and each function of the program, was an export of its own.
V8 refuses a module with more than 100,000 exports, and the compile ended with that error. jest's speed test has 215,834
(measured on 2027-01-02, main plus #11112 and #11113, after 41 minutes of compiling).

## Implementation Plan

`withStateReaders` in `src/backend/wasmgc/startup/object-readers.ts` puts all functions into one table and exports only the
table. An engine takes ten million entries there. A function read from a table is the same object each time, which the reader
needs to recognise the functions that a program stores. Modules with a table of their own are not started ahead (see
`evaluateStartup`), so there is no second one.

The names of the readers and their places are known where the functions are made, so that place also returns the reader.

### Acceptance criteria

- A program with more than 100,000 globals runs its setup while it compiles.
- Programs keep what they compile to. One thing moves: what the setup made may take a third of the module's size, and the
  names of the exports counted there (about 16 bytes for each function). A large program close to that limit can now keep
  its setup at run time.
- The output layer does not grow.

## Result

All three hold. Test: `tests/issue-9134-startup-reading-is-not-charged.test.ts` (fails without the change).
