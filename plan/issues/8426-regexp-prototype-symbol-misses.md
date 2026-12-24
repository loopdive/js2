---
id: 8426
title: "A Symbol key that RegExp.prototype does not own"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-24
completed: 2026-12-24
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: Symbol.toPrimitive, RegExp.prototype
goal: ir-full-coverage
depends_on: [8424]
related: [7807, 7839, 8411]
---

# #8426 -- A Symbol key that RegExp.prototype does not own

## Problem

On the Prepared path (standalone) a program that uses `Symbol` aborts wherever it converts a RegExp, since ToPrimitive
first reads `@@toPrimitive`. The realm does not know that `RegExp.prototype` has no such property. Seen 2026-12-22 on
#8424's branch:

| Program | node | Prepared |
| --- | --- | --- |
| `var s = Symbol("a"); String(/a/g)` | `/a/g` | run-time abort without a name |
| `String(/a/[Symbol.toPrimitive])` | `undefined` | abort "a Symbol.toPrimitive key reaches an unmodelled builtin object" |
| `r[Symbol.toPrimitive] = f; String(r)` | f's answer | the same abort, at the write |

## Cause

The catalog row of `%RegExp.prototype%` is `identityOnly`: a miss of an own key it does not list aborts.
`initialStringKeys` (#7807) makes the row complete for string keys; there is no such statement for Symbol keys. The row
now lists all five Symbol keys of §22.2.6 (`match`, `matchAll`, `replace`, `search`, `split`), so it could be.

## To settle in the plan

- A Symbol-keyed method the program cannot reach is left out of the realm (`heldSymbolKeyedValues`). A read by a key
  known only at run time must keep its abort for exactly those left out, or it would answer `undefined` for a method
  that exists.
- `js.object.key-path-unresolved` and the own-miss abort (`builtin-function-property-bodies.ts`) must agree on the
  answer.
- Programs without `Symbol`, or without a RegExp, keep their bytes.
- The yield in test262 is not measured.

## Result

Main fcf705f377 answers the three programs above as node does (measured 2026-12-24). The rule came with
`src/runtime/contracts/absent-symbols.ts`, not with PR 8503, which was written for this issue and is closed.
`tests/issue-8426-regexp-symbol-keys.test.ts` holds that PR's tests, and two programs it only described as bugs, which
main answers too: `concat` and `slice` of an Array whose constructor is a Proxy, and a Symbol-keyed function that
writes `this`, which crashed the compiler.
