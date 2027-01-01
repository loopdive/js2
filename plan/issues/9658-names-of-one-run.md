---
id: 9658
title: "Direct calls and structs for code in functions that run once"
status: done
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: m
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9646, 9115, 9045, 8948]
assignee: "ttraenkler/claude-octane"
---

# Names of functions that run once

## Problem

Octane's box2d puts all of its code in `(function () { var A = …; A.prototype.m = function () { … A … }; })();`. A method there closes over `A`,
and only functions that close over nothing had bodies for direct calls: 1 of 1,868 calls was direct. The analysis also did not know when the
statements inside run, so no method counted as stored before the first instance.

### Measured (2026-12-26, on 0f22907d45)

- box2d, compiled: 145 ms per run, V8 5.2. The compiler had no structs for it at all: the analysis stopped in its last round, because box2d's own
  `Object.defineProperty` for old browsers hands every getter to unknown code, which can then reach all globals of a script. (The 61 structs that
  #9646 states are those of the analysis alone, which takes the file for a module.)
- By hand, with that polyfill removed and the names moved to the top of the file: 636 direct calls, 38 ms.

## Implementation Plan

1. `analysis/object-flow/start-up.ts`: `runsInOrder` says that the body of `(function () { … })();` is start-up code, if nothing else can call
   the function and it has no `return`. All that asked for a statement at the top of the file asks this instead: the clock, what is made once,
   what is stored for certain, and `var`s that hold their value after their statement.
2. `!(Object.defineProperty instanceof Function) && …` is false where the name holds the function of the runtime. Main has this from #10051
   (`conditions.ts`), so this change only tests it.
3. `classes/names-of-one-run.ts` (new): the names of a function that runs once and that a function inside uses. `sealed-program.ts` gives each a
   global, as the prototypes have, so inner functions close over nothing. Numbers keep their typed cells. With a source map there are no such
   globals, since its census admits only those that the source spells.
4. `from-ast.ts` and `function-hoisting.ts` ask the resolver for that global (`oneRunHome`) where they bind a hoisted name.

Quality: one predicate for start-up code instead of a second notion beside "top of the file"; the globals of prototypes and names come from one
function (`addGlobal`).

## Acceptance criteria

- [x] box2d has direct calls and structs in the compiled program and is at least twice as fast.
- [x] Random programs of nested functions that run once answer as node does, and no stated type is wrong.
- [x] The other Octane programs are not slower.

## Result

Measured 2026-12-26 against 0f22907d45, 4-core cloud box, CPU time per run:

- box2d: 145 to 51 ms (V8 5.2); 636 of 1,868 calls are direct.
- crypto, splay, richards, deltablue, raytrace, navier-stokes and earley-boyer: the emitted Wasm is byte-identical.
- About 3,700 random programs state no wrong type. 200 of 220 compiled random programs answer as node does; the other 20 are refused, as they are
  on the base ("identifier … is not in scope").

What is left in box2d: property reads that no struct serves, boxed numbers, and arrays (none of its 366 element accesses is proven).

Tests: `tests/issue-9658-names-of-one-run.test.ts`, with random programs from `tests/helpers/random-start-up-program.ts`.

## On main (2026-12-31)

The steps below were built one on the other as branches from 2026-12-26 on and land together, since each one shows its gain only
with the others: this issue, [9674](9674-accessors-and-arrays.md), [9686](9686-variables-by-use-and-nullable-receivers.md),
[9690](9690-properties-in-globals.md), [9702](9702-accessors-as-direct-calls.md) and [9709](9709-numbers-that-join.md). Main had
meanwhile got its own way of deciding `Object.defineProperty instanceof Function` (#10051) and of telling variables apart by
their uses in the analysis (#10049), so those parts are left out here.

Minimum CPU time per run, main at c3ff185da4 beside this change, 7 rounds on a 4-core cloud box:

| program | main | this change |
| --- | --- | --- |
| box2d | 57.9 ms | 7.5 ms (V8 5.2) |
| richards | 0.0762 ms | 0.0760 ms |
| deltablue | 0.190 ms | 0.182 ms |
| crypto | 4.10 ms | 4.12 ms |
| raytrace | 0.757 ms | 0.753 ms |
| navier-stokes | 4.07 ms | 3.84 ms |
| splay | 2.09 ms | 2.02 ms |
| earley-boyer | 91.0 ms | 86.7 ms |
