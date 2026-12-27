---
id: 10079
title: "Prepared path: for-in over an untyped value that is a string, a number or a Boolean"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: compiler
goal: ir-full-coverage
related: [9343, 9741, 10076]
---

# #10079: for-in over an untyped value that is a primitive

## Problem

`function f(o) { for (const k in o) … }` stopped with a Wasm `unreachable` for `f("abc")` and `f(5)`. #9343 and #9741 walk the
object of a primitive only where the checker types the receiver as one. TypeScript's `getOwnKeys` gets the text of a
package.json's `exports`: `nodeModulesExportsSourceTs.ts` of its compiler tests stopped in all four variations.

## Implementation Plan

- `src/ir/dynamic/string-lane.ts`: `mayBePrimitive` is true for `any` and `unknown`, too.
- `src/ir/program/for-in-object.ts` (new, `dynamicForInObject` moves here): where the program holds no String object, a string is
  walked as an ordinary object with its index keys. Making a String object for each untyped for-in costs 28 KB.
- Removed: `walksString`, which held a String object for each for-in over a typed string, and `objectOrEmpty` (one user left).

## Acceptance criteria

- `tests/issue-10079-for-in-untyped-primitive.test.ts` agrees with Node, the tests of #9343 and #9741 still pass.
- A small program with an untyped for-in grows by less than 1 KB.
