---
id: 8581
title: "Array.prototype.fill and copyWithin on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-23
priority: high
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: Current
task_type: implementation
area: ir
language_feature: array-methods
goal: ir-full-coverage
related: [8512, 8518, 8723]
depends_on: [8580]
# 2026-12-22: two names in NATIVE_ARRAY_PROTOTYPE_ALGORITHMS (#8581), with those of #8512, #8518, #8562 and #8580 this
# branch stands on. The catalog is the list itself; there is nothing to split. The row of `try-array-shift` (#8512)
# stands in the table of the realm's contracts.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8581 -- Array.prototype.fill and copyWithin on the Prepared path

## Problem

The realm holds both function objects without an algorithm: a call traps. In the full run of main e5731fa4c2
(2026-12-22) 8 of the 61 test262 files in the two directories pass.

## Implementation Plan

Both overwrite a relative range of the receiver and answer it.

- New module `src/ir/program/dynamic-array-fill.ts`: `overwriting` (receiver, length, the refusal of a String object's
  characters) and on it fill (§23.1.3.7) and copyWithin (§23.1.3.4). The relative range, the loops in both directions,
  the throwing Set and `moveElement` are the ones slice, reverse and splice use.
- `dynamic-array-like.ts`: `unlessStringWrite`, the TypeError for a write into a String object that `reverse` had for
  itself; `reverse` now calls it.
- Correctness: agrees with node in `tests/issue-8581.test.ts`; no pass lost; programs without the names keep their bytes.
- Quality: one frame for the two methods, no second range or move step.

Not here: the same methods of %TypedArray.prototype%.

## Result

Measured 2026-12-22 on this branch (its base is the head of #8580's branch, dc9ec63b3e), real harness. "Before" is the
full run of main e5731fa4c2 of the same day.

- The 61 test262 files of the two directories: 8 pass before, 54 after; none loses it. The seven others stop at other
  gaps: code from a string (3), the call of a Proxy (2), `Object.setPrototypeOf` of an array (1) and `1 in object` with
  a held Object.prototype (1).
- Control, `reverse` and every sixth file of `splice` (32): no pass is lost.
- `tests/issue-8581.test.ts` agrees with node.
- Bytes: seven programs without the two names are identical to the base.
- 2026-12-23, after the review: `copyWithin` of an array and of a TypedArray share the arithmetic of the move
  (`relativeMove`). Twelve control programs, one of them a TypedArray `copyWithin`, keep their bytes.
- Limit: `Array.prototype.fill.call(typedArray, "7")` aborts by name, as `splice` and `unshift` do when they write a
  String into a TypedArray: #8723.
