---
id: 9475
title: "Prepared path: set, slice, copyWithin and the constructors of typed arrays copy bytes at once"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
depends_on: [9450]
related: [8098, 8120, 8571, 8692, 9450]
---

# #9475: the methods that copy typed arrays

## Problem

`a.set(b)`, `a.slice()`, `a.copyWithin(0, 1)` and `new Uint8Array(b)` read and wrote one element after the other as values
of any kind, `set` and `copyWithin` twice, through a clone. 64 KiB took 0.9 to 3 ms, node takes 1 to 9 µs. In the native
messaging host on WASI this is a large part of what is left after #9450.

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/program/dynamic-typed-array-elements.ts` | `copyBytes` asks `js.object.typed-array-copy` (#9450); `copyElements` and `copyTypedArray` (for `set`) try it first, `copyWithin` needs nothing else. The byte views that copied equal types one byte at a time are gone |
| `src/runtime/wasmgc/values/realm-typed-array-copy.ts` | one more kind of end: the count of a clone, for which the arrays may overlap in any way |
| `src/ir/program/dynamic-typed-array-resize.ts` | the test for a detached buffer moves to `copyWithin`, for every program; the byte views threw that error before |

- **Reused:** the operation of #9450, for both backends.
- **`slice` into the receiver's own buffer** (a species of the program) copies byte by byte upwards by the standard, so a
  target inside the source stays with the loop. `set` and `copyWithin` copy as if through a clone.
- **Different element types** convert each element as before; the clone in front of that is one copy now.
- **Bits of a NaN** are kept, as the bytes are copied.
- **Quality criterion:** less code than before, and no second way to copy equal types.

## Result

2026-12-25, base `5482e31065` (#9450), node 24.24.0, µs per call on 64 KiB (`setPart`: 16 bytes through `subarray`):

| | WasmGC before | after | linear before | after | node |
|---|---|---|---|---|---|
| `set` | 1,776 | 1.7 | 2,936 | 1.8 | 1.7 |
| `slice` | 875 | 21 | 1,429 | 2.9 | 8.8 |
| `new Uint8Array(a)` | 2,887 | 20 | 2,917 | 2.7 | 8.4 |
| `copyWithin` | 2,782 | 1.5 | 2,883 | 1.3 | 1.1 |
| `set`, 16 bytes | 0.95 | 0.71 | 0.97 | 0.43 | 0.10 |
| `set` of bytes into doubles | 2,018 | 987 | 3,335 | 988 | 14 |

A program with all of them is 1.7 kB (WasmGC) or 3.6 kB (linear) smaller.

## Review

A review with fresh context (2026-12-25) compared random overlaps, species, resized and shared buffers, BigInt and NaN
bits with node on both backends and found no difference that comes from this change. Its simplifications are in: the
constructor needs no clone, and `copyWithin` no loop behind the copy.

## Limits

- A copy that converts elements still goes one by one.
- Reading from and writing to a WASI host goes one byte at a time (#9287); that is not on main yet.
