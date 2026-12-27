---
id: 9302
title: "An array of numbers passed to a function or returned from one stays memory of numbers"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [8369, 8537, 9065, 9091, 9127]
---

# #9302 — arrays of numbers between functions

## Problem

An array literal is a vector of numbers (#8369) only while every use of it is in one function. `sum(a)` makes it an
object of the realm, whose elements are boxed: 40 calls that each add up 20,000 numbers take 18 ms where the same loop
in the function around it takes 2.5 ms. The typed arrays have had this since #9091.

## Implementation Plan

- `src/ir/functions/function-places.ts` (new): how a value goes into a function and comes out. The steps come out of
  `typed-array-flow.ts`, which uses them for the typed arrays.
- `src/ir/dynamic/vector-places.ts` (new): which of these places may hold an ordinary array, and which vectors of
  different functions are the same.
- `src/ir/dynamic/source-number-vectors.ts`: a place holds vectors if everything that reaches it and every reader is a
  vector (`holdsVectors`). It is one more question of the same fixpoint, so that recursion needs no treatment of its own.
- `src/ir/arrays/array-element-inference.ts`: a parameter, and a call that answers an array, are candidates.
- What one function proves about the array must hold for the others: a gap one of them opens is a gap for all
  (`number-vector-elements.ts`); a shared array may not get shorter, and a callback of a method may not change an array
  that may be the same one under another name (`vector-method-calls.ts`).
- `src/ir/functions/proven-types.ts`: the object flow proves `number[]`, so that the checker types what the function
  reads. The representation stays the question of the uses (`syntacticAnnotation` leaves the annotation out).
- `src/ir/dynamic/source-dynamic-contracts.ts`: such a parameter or result has the type of the vector.

Acceptance: the arrays of the test programs stay memory of numbers on WasmGC and on linear memory; programs with
aliases, gaps, other values and arrays kept elsewhere answer as the JS engine does. Quality: one list of calls for typed
arrays and vectors, no second inference.

## Result

Best of 9 runs, WasmGC, wasm-opt O3, 4-core cloud machine, 2026-12-25:

| program | before | after | the JS engine |
| --- | --- | --- | --- |
| a function that adds up an array | 18.0 ms | 2.5 ms | 2.5 ms |
| arrays made, scaled and multiplied by functions | 9.8 ms | 0.9 ms | 0.8 ms |

Not covered:

- a store at an index with no known upper bound (`flags[j] = 0` with `j <= n` and `n` a parameter): it could be far past
  the end, where an array gets no memory;
- a function that takes elements away (`pop`);
- an array kept in a property or in a variable of the module;
- a parameter that the default of another one reads (`f(a, n = a.length)`);
- `sum(k ? a : b)`, a caller's variable that is written again, and a function that is not a declaration of the module;
- a function that answers an element (`max(a)`), which may be missing.

## Review

An independent review ran about 350 programs on both backends against the JS engine. It found one mistake: a default
value that reads an array parameter (`f(a, b = a)`, `f(a, n = a.pop())`) was not looked at, which gave wrong answers and
traps. Such a parameter holds no vector now, and the programs are tests. It also found that the steps between functions
were written a second time beside those of the typed arrays, and that the check of a callback was quadratic. Both are
fixed.
