---
id: 8552
title: "IR: pass the index of an array element as a number down to the runtime"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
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

## Result

2026-12-22, Node 25.9.0, Apple silicon, machine under load. Before is e8555e1392.

**Correct**

- `tests/issue-8552-pass-element-index-as-number.test.ts` compares both backends with JavaScript: 22 keys (0, 15, 16, 2^31,
  2^32 - 2, 2^32 - 1, 2^32, 2^53 - 1, 2^53, -0, 1.5, -1, NaN, Infinity and eight texts such as `"01"`, `"1.0"`, `"-0"`) on nine
  kinds of object, constant keys, proxies, and the algorithms of Array.prototype up to 2^53 - 1.
- 111 related test files: 74 rows fail, the same 74 as before the change.
- `scripts/prepared-backend-parity.mts`: 805 programs, 764 behave the same, 41 refused by both, 0 different, as before.
- Acorn: 23/23 files and 2/2 API cases on both backends.

Three answers changed, all to what JavaScript answers:

- `k in a` with a missing index was a run-time abort. An index never names a built-in member, so the answer is `false`.
- A TypedArray made from an iterable wrote its list of values with Set, so a setter on Array.prototype was called. It
  defines them now.
- A write of a value that may be no Number (`t[9007199254740991] = "5"`) to a TypedArray was a run-time abort at an index
  with more than 15 digits. It is ignored now, as an index behind the end is.

**Size** (bytes, without `wasm-opt`)

| Module | WasmGC before | after | Linear before | after |
|---|---|---|---|---|
| Acorn | 2,979,437 | 2,970,857 | 4,206,957 | 4,140,562 |
| the 24 benchmarks | | 0.0 to +1.2 % | | -0.6 to +0.9 % |
| the 24 benchmarks after `-O3` | | -0.2 to +0.7 % | | -0.9 to +0.5 % |

The test for an integer index is one comparison at the access, so no shared function was needed.

**Time** (ms of thread CPU per run, before and after in turns, median; `array/forEach`, `find`, `indexOf`, `map-filter`, `reverse`
and `mixed/sieve` on WasmGC each in a process of its own)

| Program | WasmGC before | after | Linear before | after |
|---|---|---|---|---|
| Acorn parses itself | 42.9 | 42.7 | 36.9 | 37.1 |
| `array/find` | 41.3 | 38.9 | 24.7 | 27.2 |
| `array/forEach` | 2.72 | 2.78 | 2.11 | 2.23 |
| `array/indexOf` | 508 | 554 | 319 | 400 |
| `array/map-filter` | 7.07 | 7.39 | 5.27 | 5.66 |
| `array/push-pop` | 44.731 | 46.884 | 34.995 | 35.127 |
| `array/reduce` | 54.094 | 51.198 | 38.840 | 41.370 |
| `array/reverse` | 2321 | 2538 | 1721 | 2063 |
| `array/slice` | 7.036 | 7.436 | 6.713 | 7.220 |
| `array/sort-i32` | 55.848 | 48.162 | 38.599 | 40.724 |
| `mixed/csv-parse` | 2.696 | 2.541 | 3.206 | 3.149 |
| `mixed/fibonacci` | 0.537 | 0.564 | 0.631 | 0.607 |
| `mixed/matrix-multiply` | 16.087 | 16.689 | 14.114 | 14.620 |
| `mixed/sieve` | 112.4 | 110.4 | 79.075 | 78.278 |
| `mixed/text-search` | 1.844 | 1.670 | 1.467 | 1.250 |
| `string/case-convert` | 0.230 | 0.202 | 0.244 | 0.223 |
| `string/concat-long` | 0.014 | 0.013 | 0.009 | 0.009 |
| `string/concat-short` | 0.038 | 0.036 | 0.049 | 0.050 |
| `string/includes` | 0.034 | 0.032 | 0.029 | 0.030 |
| `string/indexOf` | 0.040 | 0.038 | 0.037 | 0.039 |
| `string/replace` | 0.166 | 0.142 | 0.171 | 0.155 |
| `string/split` | 4.295 | 3.956 | 5.632 | 5.398 |
| `string/startsWith-endsWith` | 0.808 | 0.578 | 0.665 | 0.456 |
| `string/substring` | 0.863 | 0.864 | 0.912 | 0.910 |
| `string/trim` | 0.519 | 0.338 | 0.573 | 0.398 |

- **Slower until #8536:** an algorithm that asks HasProperty and then Get formed the text of the index once for both. Now each
  operation forms its own: two texts instead of one per element in `indexOf`, three instead of two in `map`, six instead
  of two per pair in `reverse`. The fast arm of #8536 forms none for an array.
- Remembering the last key in a global would save the second text, but a global that holds a new string keeps the memory of
  the whole call in linear memory (#8513).
- `string/trim` and `string/startsWith-endsWith` read a string from an array and call a method on it. They need about 30 % less
  on both backends. The profile shows less time in the [[Get]] of the method; why is not known, so do not count on it.

## Left on text keys

- Object literals with a numeric key, `Object.defineProperty(a, i)`, `hasOwnProperty(i)` and `Reflect.get` with another
  receiver.
- A primitive's element that is not its own (`"abc"[7]`): the primitive is the receiver, so the index operation does not fit.
- A missing `arguments[i]` asks Object.prototype by the text.
- An element of a TypedArray at an index with more than 15 digits: the general operation gets the text, so a read and a
  write of a Number are a run-time abort, as before.
