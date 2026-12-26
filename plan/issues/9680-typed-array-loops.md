---
id: 9680
title: "Loops that only read take typed arrays with one test in front"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
task_type: performance
area: ir
goal: performance
language_feature: typed-arrays
parent: 9569
depends_on: [9672]
---

# #9680 — Loops on the elements of typed arrays

## Problem

A loop that only reads takes a dense array with one test in front and its elements as plain numbers (#9074). A typed array
fails that test, so the loop asks for every element whether the value is a typed array, for its length and for its kind:
22.5 µs for 1,000 bytes after #9672, V8 0.8.

## Implementation Plan

- The loop's copy stays as it is. Its three realm functions take a typed array too: `dense-length` answers its length by
  the rules of #9672, `dense-elements` the array itself, and `dense-number` its element. So no program gets a third copy
  of a loop, and one that holds no typed arrays compiles to the same bytes as before.
- Nothing in such a loop calls the program or writes to an object. So the array keeps its buffer, its window and its
  length for the whole loop.
- The three functions are in `loop-element-bodies.ts`, for dense arrays, typed arrays or both.
- The element read (`buildHeldElementDefinition`) knows that it has a typed array and takes an i32, next to the two reads
  that exist. They share the bounds test and the read of the bytes: an element's place is now an i32 for all of them.
- A NaN in a `Float64Array` and an element of a BigInt array look like no Number: the loop starts over in general, as it
  does for a hole in a dense array.

## Acceptance criteria

- Same answers as node for every kind of typed array, views, NaN, BigInt arrays, detached and resized buffers, own and
  changed `length`, subclasses and proxies (`tests/issue-9680-typed-array-loops.test.ts`).
- Loops on dense arrays stay as fast in programs without typed arrays, and lose less than a nanosecond per element in
  others.
- Code quality: no second copy of the bounds test or of the read of the bytes.

## Result

Microseconds for 1,000 bytes of a `Uint8Array` that comes from outside (2026-12-26, WasmGC, best of 40 rounds):

| loop | #9672 | this | V8 |
| --- | --- | --- | --- |
| sum | 22.5 | 5.3 | 0.8 |
| CRC-32 | 27.6 | 11.8 | 10.1 |

A loop over a dense array in a program that holds typed arrays pays 0.6 ns more per element (3.5 to 4.1 µs for 1,000),
for the test of which of the two it has. A program without typed arrays does not.

A loop that leaves its copy late has done that work for nothing, as with dense arrays before. Measured on 1,000 elements
without optimization: `(a[i + 1] || 0) * a[i]` on a `Uint8Array`, which reads one place past the end, 33 to 46 µs, and a
`Float64Array` whose last element is NaN 21 to 30 µs. The most it can cost is one run of the fast copy.

Loops that write, and loops that hand the array to a function, are as before.
