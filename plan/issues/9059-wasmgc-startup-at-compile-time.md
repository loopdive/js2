---
id: 9059
title: "WasmGC backend: top-level code runs while compiling, and the module begins with its result"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [6936, 9024]
---

# #9059: run a WasmGC program's start while compiling

The counterpart of #9024 for the default target. #9024 left it out because a host cannot read WasmGC objects.

## Problem

Each instance builds the realm and runs the top-level code again. For Acorn that is 28 ms in Node 22 and 11 ms in
Wasmtime 51, more than the first parse in Wasmtime.

## Implementation Plan

A host sees a WasmGC object as an opaque reference, but it can pass it back to functions of the module and compare it.
So the started copy gets one small reader function for each slot of each type.

| Module | Change |
|---|---|
| `wasm/physical/started-module.ts` | new: what both backends need. The limit on steps and size and the search for code that can still run move here from `linear/evaluated-startup.ts` |
| `wasmgc/startup/evaluated-startup.ts` | new: puts the parts together |
| `wasmgc/startup/object-readers.ts`, `started-heap.ts` | new: read the objects that the remaining code can reach |
| `wasmgc/startup/creation-order.ts` | new: an object comes after the ones it refers to; where they form a circle, a mutable slot that allows null is filled later |
| `wasmgc/startup/constant-objects.ts` | new: what a constant global needs stays an initial value |
| `wasmgc/startup/object-loader.ts`, `object-stream.ts`, `stream-reader.ts`, `loader-module.ts` | new: a start function makes everything else from a compact table |
| `shared/contracts/strong-components.ts` | new: Tarjan's algorithm, without recursion. `ir/identity.ts`, `ir/runtime/manifest.ts` and `codegen/analysis/strongly-connected-components.ts` each had a copy and use this one now |
| `wasm/model/constants.ts`, `wasm/model/instruction-builders.ts` | `constant` and the short names for instructions move here from the linear backend |
| `wasm/model/instructions.ts`, `emit/` | the instruction `array.new_data` |

Three ways to write the objects were measured with Acorn (9,147 objects):

| | Start, Node 22 | Start, Wasmtime 51 | Compile, Wasmtime 51 |
|---|---|---|---|
| Before | 28 ms | 11.4 ms | 23 s |
| Everything in initial values of globals | 9.3 ms | 5.0 to 6.6 ms | 126 to 146 s |
| Start function with one instruction per slot | 13.2 ms | 8.1 ms | 26 s |
| Start function that reads a table (chosen) | 9.3 ms | 3.2 ms | 26 s |

Wasmtime compiles all initial values as one function, and its time grows with the square of the references to globals in
them. A table needs few instructions, whatever the number of objects.

The start stays at run time under the limits of #9024 (400 million steps, a third more module size). It also stays
where a module has a memory, a table or an import, where objects need each other in a circle without a slot that can wait,
and where a constant holds a NaN with other bits than the usual one.

Not covered: `deferTopLevelInit`, where the host decides when top-level code runs. The test262 lanes use it.

Acceptance:

- programs of every kind agree with Node over several calls, and a second instance begins like the first;
- the stored Prepared programs behave as before;
- Wasmtime's compile time stays the same;
- code quality: one concern per module; the step limit, the live-code search and Tarjan's algorithm exist once.

## Result

Median of 15 instances, cloud VM with 4 cores, 2026-12-24, main `9b3145dd9`, module as emitted (no wasm-opt). "Start" is
instantiation including top-level code.

| Acorn 8 | Before | After |
|---|---|---|
| Start, Node 22 | 28.1 ms | 9.3 to 10.3 ms |
| Start, Wasmtime 51 | 11.4 ms | 3.2 ms |
| Compile, Wasmtime 51 | 23 s | 26 s |
| Module | 1,720 kB (399 kB gzip) | 1,891 kB (455 kB gzip) |
| js2's own compile time | 32 s | 1 s more |

Of the 805 stored Prepared programs, 374 get another module: 2.71 MB together before, 0.25 MB after. Their exports
return the same values, and the ones that throw while starting still do.

What is left of Acorn's start in Node are the constant globals: strings, 5 ms.

Nine test files looked in the module for code or strings of top-level code that is gone now. They compile with
`deferTopLevelInit`, which keeps it. One of them, for #7761, already failed on main since #8972: a script that uses
`await` as a name got a second, wrong error. That check now leaves such scripts alone.

## Review

A review with fresh context ran about 50 programs against Node and found no wrong result and no invalid module. Fixed
from it:

- the compile failed on a host whose WebAssembly is too old for the module. The start stays at run time there now;
- the first version of the shared limit charged 256 times more for a copied byte, so linear programs that copy much lost
  their early start. Copies have their own rates again, and a test covers it;
- two more copies of Tarjan's algorithm; a parameter and a field that said nothing new; instruction lists that were hard
  to read; one function that made three kinds of objects; packed fields, which the reader could not read.

Kept: the LEB128 writer resembles `WasmEncoder`. A backend cannot depend on the emitter.
