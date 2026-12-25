---
id: 9269
title: "Prepared path: a built-in constructor becomes text where the realm holds the root's conversion methods"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2022
goal: ir-full-coverage
sprint: current
related: [8631, 9158]
---

# #9269 — The text of a constructor that the realm holds in part

## Problem

`` `${Uint8Array}` `` stopped the program ("ToPrimitive of a built-in function whose own properties the realm does not all
know") where the realm holds Object.prototype's conversion methods. The conversion asked beforehand whether the realm knows
every own key of the function. `built-ins/TypedArray/out-of-bounds-get-and-set.js` fails for that reason.

## Implementation Plan

Since #9158 the realm's own [[Get]] tells a key that a constructor lacks from one that the realm left out, and stops by name
at the latter. So OrdinaryToPrimitive reads `toString` and `valueOf` as any other object's:

- `ToPrimitiveBuilders.functionMethod`, the question before the read, goes (`src/ir/program/ordinary-to-primitive.ts`,
  `dynamic-value-chains.ts`); what is left of it is the Boolean `rootHoldsMethods`.

Acceptance: the file passes; the rows of `tests/issue-8631-prepared-builtin-source-text.test.ts` answer as Node; the change
only removes code from `src/`.

## Result

The file passes (2026-12-25). Of the 805 programs of `scripts/prepared-byte-identity.mts`, 804 keep
the bytes of PR 9029 (head aba8c0727c); the last, which turns functions into text, loses the question before the read.

The test row for a TypeScript function expected a stop that main no longer has (it fails on main aa831868f5 too): such a
function becomes its written text now, and the row says so.
