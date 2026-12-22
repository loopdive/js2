---
id: 8552
title: "IR: pass the index of an array element as a number down to the runtime"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: ir-full-coverage
parent: 8379
related: [8379, 8536]
origin: "Project lead, 2026-12-22, #8379: #8536 stores the elements of an array one after the other and needs the integer index"
---

# #8552 — Pass the index of an array element as a number

## Problem

Every access of an element by a number becomes: number, text of the index, property key, hash table. #8536 stores the
elements of an array one after the other and wants to reach them by the integer index. The IR knows the number in every
array algorithm and in `a[i]`, but the runtime only takes a property key, so the number is lost before the runtime sees
the object.

## Implementation Plan

Five contracts take the index as an f64, an integral Number from 0 to 2^53 - 1 (-0 is "0"):

| Contract | Answers |
|---|---|
| `js.object.get-index(object, index)` | `js.object.get` with the object as receiver |
| `js.object.has-index(object, index)` | `js.object.has` |
| `js.object.set-index(object, index, value)` | `js.object.set` with the object as receiver |
| `js.object.create-index(object, index, value)` | `js.object.define-data` with the full data descriptor |
| `js.object.delete-index(object, index)` | `js.object.delete` |

1. **Bodies.** One new module, `src/runtime/wasmgc/values/index-operation-bodies.ts`, with one builder for all five: form
   the key, call the function of the general contract. So typed arrays, String objects, arguments objects, accessors and
   prototypes keep the one implementation they have, and #8536 has one place for its fast arm.
2. **The key of an index above 2^32.** `string-index-key-body.ts` writes the digits of an i32. The digit loops become one
   function over the integer width, and a second formatter takes the f64: an index below 2^32 goes to the formatter of
   today (with its cache of 16 small keys), a larger one is written from an i64.
3. **Rows.** The rows of the five general contracts and of the five new ones go into one module,
   `native-property-operations.ts`. The general function is the row of the general contract where the program calls it too,
   else a helper of the index row, by the `OwnHelper` mechanism that exists. The names of the contracts are one table for
   the IR and the runtime, `src/shared/contracts/index-operations.ts`.
4. **Array algorithms.** The five operations are one line each in `src/ir/program/dynamic-index-operations.ts`. The steps of
   `dynamic-array-like.ts` take the number, the callers stop forming keys, and `indexKey` goes away.
5. **Source accesses.** The same module names a property by a key or by an index (`PropertyName`), so a read, a write and a
   delete have one path each. `computedAccess` (`dynamic-member-access.ts`) and the `in` operator send a Number key that
   is an integral index to the index operation. A constant index key goes there without a test.
6. **Analyses.** The places that ask for `js.object.get` by name learn the index contracts. An index is never `prototype`,
   `caller`, `arguments` or `length`, so an index access pins none of these.

Correct: results are the same as before for every receiver and every index, on both backends, compared with JavaScript
itself. Quality: one builder for the five bodies, one digit loop, no second variant of an array step, no text key formed in
an array algorithm.
