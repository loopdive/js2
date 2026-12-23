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
related: [7354, 7692, 8133, 8686, 8804]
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
  `%Error%`, but for those the row holds (#8804). Only V8's own `stack` of an instance stays on any receiver. Computed keys and `in` gain the precision.
- `src/ir/program/dynamic-member-access.ts`: the constant-key read asks the same contract (`errorStaticRead`) and
  aborts by name where the chain reaches the constructor. A read off an Error constructor's own global stays refused
  at compile time.
- **Bound functions**: the realm gives a bound function Function.prototype, not its target's [[Prototype]] (#8133, open),
  so its chain hides the constructor (`TypeError.bind(null).stackTraceLimit` is 10 in node). `js.object.unheld`
  counts V8's three keys (`UnheldKeys.boundFunction`) past every bound function for a read and `in`, so those abort
  whatever the target. That includes a realm that holds V8's keys (#8804), where main read `undefined`, a wrong answer
  for a bound Error constructor and the right one for any other. A write counts none: the keys are writable, so it
  creates the bound function's own property, as in node. #8133 can drop it.
- **Left to #8133, as on main**: any other property of the Error constructor off a bound NativeError constructor reads as
  `undefined`: what the program wrote there, and `isError` where the engine has it (Node 22 does not). A write also
  misses that the program made `Error.stackTraceLimit` read-only or an accessor.
- **Slimmed**: `primitivePinnedGet` is the one [[Get]] on a primitive's held prototype behind `js.object.unheld`; the
  computed-key read and `errorStaticRead` each had a copy.
- **Not here**: the values themselves, and a method call of `Error.captureStackTrace`.

## With the own keys of #8804

Measured 2026-12-23 on this branch with main `4457040f2b` merged, against Node 22.

- **A program that lists Error's own keys** (`Reflect.ownKeys(Error)`, `Object.getOwnPropertyNames(Error)`, or
  `Reflect.ownKeys` of a value the compiler cannot identify) holds V8's `captureStackTrace` and `stackTraceLimit`. There
  `Object.keys`, `getOwnPropertyNames`, `hasOwn`, `hasOwnProperty`, `getOwnPropertyDescriptor`, `propertyIsEnumerable`,
  `in`, `for-in` (over `TypeError` too) and a read through a value all report `stackTraceLimit`, 10, as node does.
- **Known wrong answers in any other program, as on main.** The realm lacks the keys, and the own-key queries answer the
  specification: `Object.keys(Error)` and `for-in` over `Error` or `TypeError` list nothing, `hasOwn`, `hasOwnProperty` and
  `propertyIsEnumerable` say `false`, `getOwnPropertyDescriptor` says `undefined`. A read and `in` abort by name. This
  change neither fixes nor widens that.
- `prepareStackTrace` is held by no realm: a read of it that reaches the constructor aborts.

## Acceptance criteria

- Every other receiver answers as node does, own and inherited properties and getters of the program included; no
  value that inherits V8's key, a bound function included, reads as `undefined`.
- Programs that neither read such a key nor ask `js.object.unheld` with errors held keep identical bytes.
- Quality: one source of the rule (`unheldKeysOf`), no second chain walk.

## Result

`tests/issue-8827-error-constructor-keys.test.ts` compares each program with node, and names each abort.
