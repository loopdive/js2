---
id: 8600
title: "Prepared: a read of `toString` or `in` on a plain object aborts"
status: backlog
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8463, 8434]
---

# #8600 — `"toString" in Object.create(null)` traps, and so does `"toString" in {}`

## Problem

Measured on main `059edb3e54`, 2026-12-22. node answers; the Prepared program ends at a named run-time abort. A read stops at
"member read 'toString' of an object without it: Object.prototype's own, which the realm lacks", `in` at "property presence can depend on unpopulated
realm properties". `({}).toString()` stops at the first as well. A program that mentions `Object.prototype` holds the member and answers.

| Program                                        | node         | Prepared |
| ---------------------------------------------- | ------------ | -------- |
| `"toString" in Object.create(null)`            | `false`      | trap     |
| `Object.create(null).toString`                 | `undefined`  | trap     |
| `"toString" in {}`                             | `true`       | trap     |
| `typeof ({}).toString`                         | `"function"` | trap     |
| `"x" in Object.create(null)`                   | `false`      | `false`  |
| `var k = "toString"; k in Object.create(null)` | `false`      | `false`  |

**Yield.** 2026-12-22, `prepared-census.mts --harness real` on main `059edb3e54`, over the 379 not-passing files that end at a named abort site and
have `toString` or `in` in their source: 11 stop at the `toString` read of an object (`language/types/object/S8.6.2_A3.js`,
`built-ins/Number/prototype/S15.7.4_A1.js`, …), none at `"toString" in`. The 66 that stop at the presence site ask for another key: 60 of them
`"arguments" in this` in eval code, 4 `'prototype' in` a property descriptor, 2 a Proxy's key. 14 more stop at the read of a **function's** `toString`, whose source text is a subject of its own.

## Implementation Plan

1. An object whose chain does not reach Object.prototype answers from its own chain: `undefined`, `false`.
2. A constant key that names a member of Object.prototype pins that member (`native-realm-requirements.ts`), as `hasOwnProperty` and `valueOf` do
   today. `toString` is left out: find the reason before changing it.

## Acceptance criteria

- The rows above agree with node.
- Programs that do not name `toString` keep their bytes.
