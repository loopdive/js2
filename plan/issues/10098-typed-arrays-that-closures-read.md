---
id: 10098
title: "Typed arrays that a function inside reads keep their fast memory"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: typed arrays, closures
es_edition: multi
goal: ir-full-coverage
depends_on: [9091, 9115, 10028]
related: [9566, 10010]
origin: "Found on 2026-12-27 with NavierStokes on Float64Array: 52 ms instead of 7 on WasmGC."
---

# #10098 — Typed arrays that closures read

## Problem

A typed array is fast in a field, in a parameter and in a variable of a module (#8886, #9091, #10028). It is not where a
function reads it from the function around it, which is how programs without classes keep their data:

```js
function Field(n) {
  const u = new Float64Array(n), v = new Float64Array(n);
  this.step = function () { for (…) u[y * w + x] = v[y * w + x] + 0.2 * u[y * w + x - 1]; };
}
```

Each access then goes through a function that looks at the array's kind, buffer and bounds. Median time in ms of 50 sweeps
over 130 × 130 elements, Node 25.9, `optimize: 3`, 2026-12-27, 978fcd53b7 (`.tmp/ta/speed-ns.mts`):

| Where the array is | V8 | linear | standalone |
|---|---|---|---|
| captured by a function that the constructor stores in `this` | 3.29 | 42.76 | 42.40 |
| captured by the methods of an object literal | 3.35 | 42.71 | 42.24 |
| captured by a declared function | 3.34 | 43.29 | 42.47 |
| a plain array of numbers, captured by an arrow function | 3.93 | 25.20 | 20.59 |
| a field, for comparison | 3.31 | 3.27 | 3.33 |

A variable of a module had the same fault where its length is only known at run time: 33.25 ms and 31.99 ms, 2.99 in V8.

## Causes

1. A typed array becomes a vector, memory without an object around it, where the program shows everything that holds it
   (`functions/typed-array-flow.ts`). `source-number-buffers.ts` refuses one that a function inside reads, or a function
   of its module: such a function may run before the array is there, and a vector has no way to be missing. By then the
   object flow (#10028) had left the array alone, because it was meant to be a vector.
2. The object flow only runs, and its structs are only used, where the program has a constructor of its own.

## Implementation Plan

| Change | Where |
|---|---|
| One question, "is the array there when this reads it", for the choice of the form and for the later check | `dynamic/typed-array-vectors.ts` (new) with `isThereInTime`, which leaves `source-number-buffers.ts` |
| An allocation that some read may miss is the object flow's, which makes a struct of it | `typedArrayVectors` in the same file, asked by `programObjectFacts` in `classes/sealed-program.ts` |
| A program with typed arrays is worth the analysis, and one with proven arrays is worth the structs | `mayHaveLayouts` in `object-flow/whole-program.ts`, `areWorthStructs` in `classes/sealed-facts.ts` |
| The classes that belong to no constructor derive from the program's first unit | `sealedShapes` in `classes/sealed-shapes.ts` |

The types that `proven-types.ts` declares for parameters stay as they are: they help where the object flow gives up.

Quality criterion: no new form of array, no second list of what a typed array is, and one rule for "there in time".

### Acceptance

- `tests/issue-10098-typed-arrays-that-closures-read.test.ts`: both backends against the JS engine, also where a function
  runs before the array is there.
- The programs above take at most 1.2 times as long as in V8.
- The 198 programs of the speed list keep their bytes, and so do Acorn and Octane, unless they get faster.

## Result

Same machine and programs, medians in ms, 2026-12-27:

| Where the array is | V8 | linear | standalone |
|---|---|---|---|
| captured by a function that the constructor stores in `this` | 3.29 | 3.28 (42.76) | 3.52 (42.40) |
| captured by the methods of an object literal | 3.19 | 3.29 (42.71) | 3.55 (42.24) |
| captured by a declared function | 3.17 | 3.28 (43.29) | 3.56 (42.47) |
| a module's variable, length known at run time | 3.16 | 3.26 (33.25) | 3.38 (31.99) |
| a module's variable that a function makes later | 3.33 | 8.77 (33.40) | 4.84 (32.25) |

Left for issues of their own:

- `for (const x of u)` over a typed array makes all arrays of its type dynamic values again.
- A variable that is undefined at first holds a dynamic value, so each access checks what it is (last row).
- Plain arrays of numbers in a program without a class get the same gain (25.20 to 3.67 ms) once `mayHaveLayouts` asks for
  them too. That belongs to the work on plain arrays.
