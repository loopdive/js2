---
id: 8419
title: "Prepared IR path: DataView's getFloat16 and setFloat16"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7932, 7978]
# 2026-12-22: two method ids appended to the selector list, which lives in the catalog.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8419 — binary16 in a DataView

## Problem

`getFloat16` and `setFloat16` (ES2025, §25.3.4) are listed as DataView.prototype's keys, but the realm holds no value of them.
By `prepared-census.mts --harness real` on main `23f541439f`, 2026-12-22, all 44 files of the two methods fail there.

## Implementation Plan

1. `src/runtime/contracts/realm-buffer-family.ts`: `Float16` joins `ELEMENT_SIZE`, the one table of element types. A
   DataView's list and a TypedArray's list are each that table but one type; `Float16Array` stays a name the realm does not hold.
2. `src/runtime/wasmgc/values/realm-buffer-bodies.ts`: one more `ElementLayout`. Its `decode` reads the raw bits twice, so
   `decode` takes the instructions that push them; the other types use them once and keep their bytes.
3. The two method ids go to the end of `NATIVE_INTRINSIC_SELECTORS`, so no earlier selector moves.

The algorithm (`dataViewMethod`), the rungs and the catalog rows already follow the table.

**Code quality.** No new contract, no branch on the element type outside the table, no helper function.

## Acceptance criteria

- Every binary16 value round-trips, and rounding agrees with node at each limit and for random numbers.
- No pass lost on at least 300 related files.

## Result

2026-12-22, base main `ea0e189dff`. The 44 DataView files plus `Math/f16round/value-conversion.js`: 0 → 42 of 45 pass, by
census and by the official runner (`TEST262_COMPILER_PATH=ir`, standalone). 400 of 400 related passing files stay (census).

Remaining: the two `resizable-buffer.js` files need resizable buffers; `Math.f16round` is a function the realm does not
hold.

**Size.** The buffer family's reader and writer hold every element type, so each program with an ArrayBuffer, DataView
or TypedArray grows by about 490 bytes (44,646 → 45,132 and 63,709 → 64,199 in two samples). Others keep their bytes.
