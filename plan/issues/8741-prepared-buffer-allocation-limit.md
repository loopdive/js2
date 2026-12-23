---
id: 8741
title: "Prepared: a buffer just below 2^30 bytes traps in the engine instead of the RangeError"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
language_feature: arraybuffer
es_edition: ES2015
goal: ir-full-coverage
depends_on: [8692]
related: [7932, 8571, 8692]
---

# #8741 — The realm's largest buffer is larger than the engine's largest array

## Problem

`new ArrayBuffer(2 ** 30 - 1)` and `new ArrayBuffer(1).transfer(2 ** 30 - 1)` end the program with
`RuntimeError: requested new array is too large`, which no `catch` of the program sees. CreateByteDataBlock (§6.2.9.1
step 2) asks for a RangeError where the block cannot be made.

`MAX_BYTE_LENGTH` in `src/runtime/wasmgc/values/realm-buffer-bodies.ts` is 2^30 - 1. Measured on 2026-12-23 with a
module of one `array.new_default` of `i8`: node v25.9.0 allocates at most 2^30 - 25 elements.

The limit is the engine's, not the specification's, so other engines can differ.

## Implementation Plan

1. Measure the largest `i8` array in the engines the project supports (node, Wasmtime).
2. Set `MAX_BYTE_LENGTH` to a length all of them allocate. A round one with room, such as 2^30 - 2^16, keeps out of
   the range where the array header counts.
3. The TypedArray constructors allocate the same byte array: check that they compare with the same constant.

**Acceptance**

- `new ArrayBuffer(n)`, `transfer(n)`, the `maxByteLength` option (#8692) and `new Uint8Array(n)` throw the
  RangeError for 2^30 - 1, and a program can catch it.
- Programs without buffers keep their bytes.
- Quality: one constant, no second bound.

## Result

`MAX_BYTE_LENGTH` is 2^30 - 2^16. All checks compare with it already: ArrayBuffer, SharedArrayBuffer, `transfer`, the
`maxByteLength` option and the TypedArray constructors. The program of the test traps before the change and catches
the RangeError after it.

Not measured: Wasmtime, which was not installed on the machine. If its limit is lower, the constant is the one place
to change.
