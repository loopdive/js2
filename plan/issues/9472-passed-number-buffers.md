---
id: 9472
title: "A module's typed array in a `var`, or passed to a function, was an object of the realm"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: performance
sprint: current
horizon: m
es_edition: ES2015
assignee: ttraenkler/claude
related: [8886, 9091, 9055, 9461]
loc-budget-allow:
  # 2026-12-25: a new kind of instruction has its interface, its builder method and its row in each exhaustive table.
  - src/ir/builder.ts
  - src/ir/core/nodes.ts
  # 2026-12-25: the read of a name asks `lowerPassedBuffer`; its import and call are the two lines.
  - src/ir/from-ast.ts
  - src/ir/prepared-program/prepared-component-dependencies.ts
func-budget-allow:
  # 2026-12-25: one `case` label for `buffer.value`.
  - src/ir/lower-generic.ts::lowerIrFunctionBody
---

# #9472: Typed arrays of a module that are variables or passed on

## Problem

A module's `const a = new Float64Array(n)` is memory at a fixed place (#8886), and a typed array that a function
allocates is a vector (#9091). Between them was a gap: the module's array became an object of the realm, with a runtime
call for each element, if it was declared with `var` or `let`, or if one function got it as an argument.

## Implementation Plan

- `isInitializedInModule` (`modules/module-binding-script-var.ts`) says that every read of a module's variable finds the
  value of its initializer: a `let` or `const` read too early throws, and for a `var` the existing
  `scriptVarReadsFollowInitializer` proves that there is no such read.
- `dynamic/module-number-buffers.ts` (new, out of `source-number-buffers.ts`) answers which buffer a declaration makes.
- `typedArrayFlow` takes such variables as places. Where the array goes on to another place, all of the group is proven
  together: the buffer, and the parameters, results and variables that hold it.
- The buffer then is a value too. `buffer.value` is the vector of its elements, a second constant global that refers to
  the same array, so passing it on allocates nothing. Accesses by the name still go to the fixed place.
- Both reach the same elements. `IrNumberBuffer.isValue` says so: `bufferMemory` is then the memory of all vectors, and
  `ProgramRanges` takes what is stored for unknown.
- Where a call was inlined, `staticArrays` makes accesses to `buffer.value` accesses to the buffer.
- `elementAccessMismatches` leaves `verify.ts` for a file of its own, which also checks `buffer.value`.
- `typedArrayType` moves from the lowering to `core/number-buffers.ts`, where the builder and the verifier ask it too.

Acceptance: such programs are as fast as those with a `const` that is not passed on; random programs answer what Node
answers; Octane and Acorn are not slower.

## Results

Matrices of 200 × 200, Node 25, 2026-12-25, best run. The arrays are the module's and go to the function that multiplies:

| | before | after |
| --- | --- | --- |
| `const` arrays, loops with `let`, linear memory | 561 ms | 32 ms |
| the same on WasmGC | 375 ms | 36 ms |
| all with `var`, together with #9461, linear memory | 363 ms | 32 ms |
| the same on WasmGC | 379 ms | 33 ms |

What is left is the index: `i * n + j` with a parameter `n` is computed as f64. PR 9055 makes it an integer; with that
branch `const` arrays, which took 32 ms too, take 5.7 ms on linear memory and 6.5 ms on WasmGC.

`check:speed`: Octane and Acorn compile to the same code. About 1,200 random programs, compiled for both backends (235 of
them by the author, 1,000 by the review), answer what Node answers; a tenth to a third of them have no realm array left.

## Review

An adversarial review with fresh context found one wrong answer: a module that imports itself called a function under its
other name before the `var` had its array, and read the numbers. Such a module keeps its realm array now, with a test. It
also found a needless test in `staticArrays` and gaps in this file; both are fixed.

## Not in here

- Arrays that a module exports, stores in an object, gives a second name at its top level or hands to a callback, an
  arrow function, a nested function or a method, and those used in an `async` function or a generator.
- A `var` in a module that imports itself.
- A view of a named `ArrayBuffer`, and a passed one of `new ArrayBuffer(…)`.
