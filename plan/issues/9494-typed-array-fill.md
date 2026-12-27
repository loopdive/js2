---
id: 9494
title: "Prepared path: fill of a typed array writes one element and copies its bytes"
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
related: [8055, 9450, 9475, 9490]
---

# #9494: filling typed arrays

## Problem

`array.fill(1)` calls a function for each element, which tests the array, the index and the kind of its elements. Main at
`5bf33004b8`, node 24.24.0, 2026-12-25: 64 KiB take 435 µs on WasmGC and 686 µs on linear memory, 1.3 µs in node.

## Implementation Plan

The value is converted and the bounds are tested as before. Then the first element of the range is written the way every
element was, and one function of the realm copies its bytes to the others, each copy twice as long as the one before.
So it needs no code for the kinds of elements, BigInts included.

| Module | Change |
|---|---|
| `src/runtime/wasmgc/values/doubling-copy.ts` | new. The loop that `String.prototype.repeat` had, for both |
| `src/runtime/wasmgc/values/realm-typed-array-fill.ts` | new. The body of `js.object.typed-array-fill`, for both backends |
| `src/runtime/wasmgc/values/string-repeat-body.ts` | uses the shared loop |
| `src/ir/program/dynamic-typed-array-methods.ts` | `fill` has no loop |

- **Bounds:** a conversion may shrink the buffer, so the function asks for the length again. Elements that the array has
  got since are not filled, as the end was calculated from the length before.
- **Quality criterion:** one loop for the two users, one body for all kinds of elements and both backends.
- **Correctness criterion:** the same bytes as node for every kind of array, value, range and buffer.

## Result

2026-12-25, node 24.24.0, one core each, µs per call, best of 5, on arrays that come out of an object of any kind:

| | WasmGC before | after | linear before | after | node |
|---|---|---|---|---|---|
| `Uint8Array`, 65,536 elements | 435 | 1.5 | 686 | 1.3 | 1.3 |
| `Int32Array`, 65,536 elements | 964 | 6.1 | 499 | 6.5 | 5.2 |
| `Float64Array`, 65,536 elements | 606 | 13 | 1,470 | 12 | 10 |
| 16 bytes | 0.15 | 0.09 | 0.16 | 0.10 | 0.015 |
| 1 byte | 0.08 | 0.08 | 0.08 | 0.08 | 0.015 |

The program of the table grows by 120 (WasmGC) and 270 bytes (linear). Programs without `fill` keep their size.

test262 on the IR path, standalone: all 182 files of `TypedArray/prototype/{indexOf,lastIndexOf,includes,fill}` ran with
this change and #9490. 181 pass; `fill/immutable-buffer.js` (a proposal) fails with and without them.

## Review

A review with fresh context (2026-12-25) found no difference from node. It found the second copy of the loop in
`String.prototype.repeat`, which is now shared, and asked for tests of shared buffers, subclasses and the order of the
conversions, which are in `tests/issue-9494-typed-array-fill.test.ts`.

## Limits

- An array that the compiler proves to be used only by its elements, `length` and `fill` (#8886) has a loop of its own.
  It takes about 25 µs for 65,536 elements of any kind, so it is now slower than the general way for long arrays.
