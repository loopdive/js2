---
id: 9490
title: "Prepared path: indexOf, lastIndexOf and includes of a typed array look for a number among its bytes"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [8493, 9074, 9450, 9475]
---

# #9490: searching typed arrays

## Problem

`new Uint8Array(…).indexOf(7)` reads each element as a value of any kind (a call, a box for the number) and compares it
with `===`, in `includes` also with `SameValueZero`. Main at `5bf33004b8`, node 24.24.0, 2026-12-25: 64 KiB take 810 µs
on linear memory and 747 µs on WasmGC; node takes 20 µs. Strings have been searched 16 bytes at a time since #8493.

## Implementation Plan

Where the search element is a Number, one function of the realm searches the array. Any other value (and any other
receiver) goes the way it went. The kind is asked once, or not at all where the program shows it.

| Module | Change |
|---|---|
| `src/runtime/wasmgc/values/realm-typed-array-search.ts` | new. The body of `js.object.typed-array-search`, for both backends |
| `src/runtime/wasmgc/values/sequence-scans.ts` | a third scan, `find`: the first place of a byte. The loop is the one that `search` had for its first character |
| `src/backend/linear/sequence-scans.ts` | `find` in steps of 16 bytes |
| `src/ir/program/dynamic-array-index-of.ts` | `elementSearch` asks the receiver's elements for a search of their own |
| `src/runtime/wasmgc/values/realm-typed-array-bodies.ts` | the address of an element also for a place that is an i32 |
| `src/ir/program/dynamic-array-like.ts` | the elements of a typed array have one |

- **Reused:** the layouts of the elements (`byElement`), `readBits`, the scans of #8493, the kinds of a value (`splitKinds`).
- **Refactored:** the loop that looks for one element is now one function for `search` and `find`, and the strings' code
  stays byte-identical.
- **The number** is written as the array would hold it. If it reads back as another one, no element equals it. Integers
  are compared by their bits; floats are read, because of the two zeros and `NaN`, which only `includes` finds.
- **Bounds:** the start may run code that detaches or shrinks the buffer, so the function asks for the length again, and
  counts no element behind the length from before the start was calculated.
- **Quality criterion:** one body for the three methods, both backends and all kinds; no second loop over places of an element.
- **Correctness criterion:** the same answers as node for every kind of array and value, on both backends.

## Result

2026-12-25, node 24.24.0, one core each, µs per call, best of 5. 65,536 elements, found at the last one (`includes`: not
found); "native" is the linear module as a program of clang (route of PR 9220):

| | WasmGC before | after | linear before | after | native after | node |
|---|---|---|---|---|---|---|
| `Uint8Array` `indexOf` | 747 | 23 | 810 | 5.3 | 5.4 | 20 |
| `Uint8Array` `lastIndexOf` | 750 | 34 | 836 | 32 | 29 | 20 |
| `Uint8Array` `includes` | 1,730 | 23 | 2,000 | 5.5 | 5.2 | 20 |
| `Int16Array` `indexOf` | 808 | 53 | 873 | 53 | 49 | 20 |
| `Int32Array` `indexOf` | 881 | 95 | 969 | 107 | 92 | 20 |
| `Float32Array` `indexOf` | 901 | 155 | 1,030 | 230 | 175 | 39 |
| `Float64Array` `indexOf` | 990 | 249 | 1,090 | 283 | 225 | 39 |
| 16 bytes, found at the 10th | 0.17 | 0.07 | 0.19 | 0.07 | 0.05 | 0.02 |

Size after `wasm-opt -O3`: a program with one such search of an unknown number grows by 1.3 kB on WasmGC and shrinks by
4.5 kB on linear memory. A program with strings and ordinary arrays is byte-identical on both.

## Review

A review with fresh context (2026-12-25) found one wrong result, repaired and in the tests: a start whose conversion
lets the buffer grow made `indexOf` and `includes` look at the new elements. Its remarks about the shape (one formula for
the address of an element, one constant for the byte order, the loops in a function of their own) are in.

## Limits

- Wider elements are read byte by byte, because the bytes of a WasmGC array are bytes, so node stays 2.5 to 7 times
  faster there.
- `lastIndexOf` goes one element at a time.
- Two old tests fail with and without this change, one each in `tests/issue-7978-prepared-typed-arrays.test.ts` and
  `tests/issue-8070-prepared-typed-array-methods.test.ts`.
- `fill` still writes one element after the other as a value of any kind.
