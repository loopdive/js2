---
id: 10227
title: "Optimized programs for linear memory have plain function types again"
status: done
created: 2026-12-28
completed: 2026-12-28
priority: high
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: compiler
language_feature: compiler-internals
goal: correctness
related: [9357, 10178]
---
# #10227 — Optimized programs for linear memory have plain function types again

## Problem

`js2 app.js --native` ends with "native programs do not support garbage collected types" since #10178. That change lets
wasm-opt take a program for a closed world, and it then writes all types of the module as one recursion group. Such a
group belongs to garbage collection, also where it only holds function types: the native build refuses it, and so does
every engine without garbage collection.

## Implementation Plan

A module for linear memory has no objects, so a closed world brings it nothing. `isWholeProgram` in `src/compiler.ts` now
says no for target `linear`, and so does the benchmark compiler (`src/benchmarks/prepared-compile.ts`).

## Acceptance criteria

- An optimized program for linear memory is one that `decodeModule` of the native build reads.
- WasmGC programs stay as they are.
- Code quality: the condition has a name and one place in the compiler.

## Result (2026-12-28)

`js2 --native` builds a small program and Octane's Richards again, and both run. `tests/issue-10227` fails without the
change. WasmGC takes the same way as before.
