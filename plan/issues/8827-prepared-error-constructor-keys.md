---
id: 8827
title: "Prepared path: V8's keys of the Error constructor are absent keys of every other value"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
depends_on: []
related: [7354, 7692, 8686]
---

# #8827 — `e.stackTraceLimit` where `e` is not the Error constructor

## Problem

V8 gives the Error constructor three own keys the specification does not: `captureStackTrace`, `stackTraceLimit`,
`prepareStackTrace`. The realm has none, so a wrong "absent" must not pass for V8's value. The rule was too wide: in a
program that holds errors, a constant-key read of one is refused whatever its receiver, and a computed key of that
spelling aborts on any receiver. It stops the npm packages kind-of and redux, whose `isError` tests
`typeof val.constructor.stackTraceLimit === "number"`.

Measured 2026-12-23 on main `3151f56d15`: `function b(e) { return typeof e.stackTraceLimit; }` in a program with a
`new Error("x")` is an abort body. Node 22.24 lists the keys in `Object.getOwnPropertyNames(Error)` and on no
other constructor (`TypeError` inherits them from `Error`), on no prototype and on no instance.

So the realm's answer is node's for every receiver whose chain does not reach `%Error%` before an own property.

## Implementation Plan

- **Reuses**: `js.object.unheld` (#7692) answers this question already: whether a key the realm left out of a held
  object answers a read before any property the chain holds.
- `src/ir/program/native-realm-requirements.ts`, `unheldKeysOf`: `V8_ERROR_KEYS` move from "any receiver" to the row of
  `%Error%`. Only V8's own `stack` of an instance stays on any receiver. Computed keys and `in` gain the precision.
- `src/ir/program/dynamic-member-access.ts`: the constant-key read asks the same contract (`errorStaticRead`) and
  aborts by name where the chain reaches the constructor. A read off an Error constructor's own global stays refused
  at compile time.
- **Not here**: the values themselves, a method call of `Error.captureStackTrace`, own-key queries of the constructor.

## Acceptance criteria

- Every other receiver answers as node does, own and inherited properties and getters of the program included; no
  value that inherits V8's key reads as `undefined`.
- Programs that neither read such a key nor ask `js.object.unheld` with errors held keep identical bytes.
- Quality: one source of the rule (`unheldKeysOf`), no second chain walk.

## Result

`tests/issue-8827-error-constructor-keys.test.ts` compares each program with node, and names each abort.
