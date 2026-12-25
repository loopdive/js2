---
id: 9592
title: "A typed array whose length is a `var` that never changes was an object of the realm"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: performance
sprint: current
horizon: s
es_edition: ES2015
assignee: ttraenkler/claude
related: [8886, 9461, 9472]
---

# #9592: Variables that nothing writes again are constants

## Problem

`var N = 200; var a = new Float64Array(N * N);` in a module kept the array an object of the realm. `staticIntegerRange`
follows a name only to a `const`, so the length was unknown. With `const N` the same program has its arrays in memory.

## Implementation Plan

- `StaticIntegerRangeContext` gets `keepsInitializer`: every read of the variable finds the value of its initializer
  or throws. The range proof asks it once per variable that is no `const`. Contexts without it answer as before.
- `sourceNumberVectors` already had the two halves of that answer (`isInitializedLocal` or `isInitializedInModule`, and no
  other write), spelled inline for typed arrays. They become one `keepsInitializer`, used for both.
- The modules that ask for ranges there get the one context `ranges` in place of a `{ oracle }` built at each call.
- The answers known so far are kept per set of facts, so that a context without the new answer cannot hide it.

Acceptance: the program with `var` is as fast as the one with `const`; a variable that is written again or may be read too
early is no constant; no new traversal in the compiler.

## Results

The Rust comparison's `numbers.js`, unchanged, Node 25 on an x64 cloud box, 2026-12-25, best run in ms:

| | before (#9472) | after | the same with `const` | V8 |
| --- | --- | --- | --- | --- |
| sieve, linear memory | 33 | 3.6 | 3.6 | 3.9 |
| sieve, WasmGC | 34 | 3.3 | 3.4 | 3.9 |
| matrices, linear memory | 273 | 32 | 32 | 9.5 |
| matrices, WasmGC | 287 | 33 | 36 | 9.5 |

The matrices need integer indexes from parameters (PR 9055) next. The eight programs of `check:speed` compile to the
same code. 176 runs of random programs whose lengths, bounds and indexes use such variables answer what Node answers.

## Review

An agent with fresh context compared 234 programs with the base and found two faults, both fixed here:

- A known length was emitted without its source, so `new Float64Array(N)` ahead of `let N = 5` did not throw. `const` had
  the same fault before. `lowerLength` now lowers the source always; the optimizer drops what has no effect.
- `isHoistedVar` took the whole `if` or `switch` for the place a `var` is bound in, so the other arm or a later case read
  the value of a declaration that did not run. The place is now the arm or the case.

Kept apart: `proven-types.ts` asks a similar question before the program has hoisting facts, so it admits only `let` and
`const` in functions.

Older and open: a module that calls its own function through a computed name of its own namespace
(`me["ma" + "ke"]()`) reads a later `let` without a ReferenceError. That holds without arrays too.
