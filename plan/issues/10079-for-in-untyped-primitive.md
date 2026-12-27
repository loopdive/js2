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

- #10181 landed on main the same day with the same repair, for Symbol and BigInt values as well. This change keeps only its
  test, and `objectOrEmpty`, which has one user left, goes.

## Acceptance criteria

- `tests/issue-10079-for-in-untyped-primitive.test.ts` agrees with Node, the tests of #9343 and #9741 still pass.
