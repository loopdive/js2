---
id: 9656
title: "An index that an array always has is tested against the length at every access"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9115, 9631]
related: [9151, 9383]
---

# #9656: An index that an array always has is tested against the length at every access

## Problem

The matrices of three.js hold 16 numbers in `this.elements = [1, 0, …]` and read and write them as `te[5]`. With #9115 that array is a
vector of f64, but each access tests the index against the length, and carries the code for an index that the vector does not have: the
read asks the second array, the write grows the vector.

Measured on 2026-12-26 with #9631: the matrix round takes 2.1 ms on WasmGC and 1.5 ms on linear memory. In a trial that leaves out the test
at every access it takes 0.91 ms on both. V8 takes 0.80 ms.

## Implementation Plan

An array that a literal makes has at least the literal's length as long as nothing shortens it. Only `pop` and a store to `length` do.
Stores under any key, `push` and holes do not matter: an index below that length stays in the vector.

- `object-flow/array-uses.ts`: which arrays some code may shorten, next to the other uses.
- `object-flow/proven-arrays.ts`: `leastLength` of a value, the least over all the arrays it can be.
- `classes/sealed-facts.ts`: hands it to the sites with the kind of the elements.
- `classes/proven-array-sites.ts`: an access that spells an index below it takes the element as it is.

An index that the source computes, such as `te[i]` in a loop, keeps its test.

Reused: `i32LiteralValue` for the spelled index, `#get` and `#set` for the access. No code is copied; the shortening uses are found by the
visitor that finds the other uses.

Acceptance: answers as in the engine, no test of the length in such an access, Octane and Acorn as fast as before. For the quality of the
code: one rule for both kinds of elements and both backends, and no second visitor or literal parser.

## Result

three.js math (0.185.1, class declarations), ms for one warm call, Node 25.9:

|                | before (#9631) | after |  V8 |
| -------------- | -------------: | ----: | --: |
| matrix, WasmGC |            2.1 |   0.9 | 0.8 |
| vector, WasmGC |            2.0 |   1.8 | 1.6 |
| matrix, linear |            1.5 |   0.9 | 0.8 |
| vector, linear |            2.4 |   2.0 | 1.6 |
