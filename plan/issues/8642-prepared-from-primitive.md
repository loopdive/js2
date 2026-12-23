---
id: 8642
title: "Prepared IR path: Array.from and TypedArray.from of a primitive"
status: done
assignee: ttraenkler/session-m
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: array-from
goal: ir-full-coverage
sprint: current
related: [7354, 8083, 8415]
---

# #8642 — a primitive as an array-like

## Problem

`Array.from(5)` and `Uint8Array.from(true)` end at the run-time abort "Array.from over a number" on the standalone
Prepared path. By §23.1.2.1 a primitive is read as any other value: its `@@iterator`, else ToObject and its `length`.
`Array.fromAsync` (#8415, PR 8509) shares the step and stops the same way.

## Implementation Plan

- `byIterableKind` (`src/ir/program/dynamic-for-of.ts`) keeps primitives out of the callers that have an array-like
  fallback by a flag, `requireIterator`. The lookup of the iterator already works for a primitive, so the flag goes.
- `arrayLikeItems` (`src/ir/program/dynamic-array-like.ts`) gives the fallback its object: ToObject by
  `arrayLikeObject`, which Array.prototype's methods use. Where the program can reach no prototype of the primitive,
  its object holds nothing and only the reads could see it: an empty object serves, and no program has to hold a
  wrapper for it.
- `iterableOrArrayLike` (`src/ir/program/dynamic-array-from.ts`) applies it, for Array and TypedArray.

A String whose `@@iterator` the program removed takes the same way and is read by its characters; main stops there.

**Not here:**

- `Array.fromAsync`, which is not on main. After PR 8509 its open step applies `arrayLikeItems` and its loop reads from
  the opened value instead of the argument.
- A primitive whose only reachable prototype is Object.prototype (abort by name), and BigInt and Symbol objects, which
  the realm does not have: a program that names `Symbol.prototype` keeps the abort.
- An ArrayBuffer: PR 8503 brings the table that lists the Symbol keys a built-in does not own.

### Acceptance criteria

1. The programs in `tests/issue-8642-ir-from-primitive.test.ts` answer as node does.
2. `byIterableKind` has no flag; one function makes the object of an array-like.
3. No file of `built-ins/{Array,TypedArray,TypedArrayConstructors}/from` changes from pass to fail.

## Result (2026-12-22)

- Alone it passes no further test262 file: the 99 files of criterion 3 give the same verdicts before (main `94e3b03b71`,
  91 pass) and after (main `be15fa7e0f` plus the change).
- On a local tree of main plus the open ES2026 pull requests, with the fromAsync step above,
  `Array/fromAsync/asyncitems-boolean` and `asyncitems-number` change from fail to pass.
