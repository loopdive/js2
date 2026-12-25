---
id: 9488
title: "Linear memory: a record of more than 1,000 fields makes a module that V8 refuses"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: codegen
goal: npm-library-support
parent: 9038
related: [8381, 9405, 9468]
---

# #9488: records of many fields on linear memory

## Problem

Node's `http` compiles on linear memory, but V8 refuses the module: `__new_2250` has 1,715 parameters, and V8 allows
1,000. The record holds the variables that the functions of one large function share. The thread that builds native
programs found it (2026-12-25); a function with 1,200 shared variables is enough to show it. On WasmGC a record is made
by one instruction, whose limit is far higher.

## Implementation Plan

`Heap.record` (`src/backend/linear/heap.ts`) answers the code that makes a record instead of one function: a function for
the last 999 fields, which lie on top of the stack, makes the block, and one more for each 999 fields before them fills
them in. Its one caller takes the code as it is. The stores of the fields are written once.

Acceptance: records of 999, 1,001 and 2,500 fields hold their values on both backends; a program without such a record
keeps its bytes.

## Result

`tests/issue-9488-linear-large-records.test.ts` fails on main for linear memory and passes. A program with 1,200 shared
variables prints what Node prints. A small program with classes, a `Map` and `JSON` keeps its bytes.

The server of `examples/http-server` with Node's own `http` starts in V8 from linear memory and answers its six requests
(`GET`, `POST`, broken JSON, an event stream, an unknown path). The module has 29.7 MB without wasm-opt; the compile
takes 5 minutes.

A review with fresh context found no error. It names another way to the same limit, on both backends and older than this:
a call of `function f(...r)` with more than 1,000 arguments.
