---
id: 9603
title: "Prepared IR path: order of the global object's own keys, and reads of all its values (JSON.stringify, Object.values, spread)"
status: done
assignee: ttraenkler/gok
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: globals
goal: spec-completeness
sprint: current
related: [8045, 8414, 8718, 8897, 9011, 9369]
---

# #9603 — the enumerable own keys of the global object

## Problem

This issue first covered `Object.keys(this)`, `Object.defineProperties(o, this)` and `Object.create(p, this)`, which
stopped at the run-time abort `native-realm:builtins:unmodelled:%GlobalObject%`. Main has them since #9369, found in
parallel. Two gaps are left (2026-12-26, main 56ecf037fb, this issue's test: 8 of 10 rows pass):

- **Order.** `Object.defineProperty(this, "Math", { enumerable: true }); Object.keys(this)` lists `Math` behind the
  program's declarations; it is older than they are and comes first. The same in a for-in and in
  `Object.getOwnPropertyNames(this)`.
- **Values.** `function f() {} JSON.stringify(this)` stops at the abort above, because the property `f` has no value:
  only the define calls made a Script's functions properties (`script-function-properties.ts`). So do `Object.values`,
  `Object.entries` and `Object.assign` of the global object, and `{...this}`.

## Implementation Plan

- `eachGlobalObjectKey` (`own-key-walk-bodies.ts`) visits the stored keys the realm is made with before the declared
  keys, and the later ones behind them. The creation number of a stored key (`PROP_ENTRY_FIELD.seq`) against
  `GlobalObjectOperands.seeded`, the number of properties the realm makes the object with, tells them apart.
- The for-in's `globalLevel` was a second copy of that walk. It becomes a caller of `eachGlobalObjectKey`, with the
  visit it runs for every other object.
- `scriptFunctionProperties` knows every operation that reads all values of an object as one table of argument
  positions (`VALUE_ARGUMENTS`), beside `JSON.stringify` and an object literal's spread.

**Acceptance criteria.**

- Correctness: the test of this issue passes; the tests of #8045, #8414, #8897, #9011, #9124, #9332 and #9369 stay
  green; no program that does not hold the global object changes its bytes.
- Code quality: one walk over the global object's keys serves the key lists, the define calls and a for-in.

## Result

- This issue's test compares 14 programs with node; all agree, where main 56ecf037fb answers 2 of the first 10 wrongly
  or stops. The tests of the related issues named above stay green.
- `tests/issue-7609-a1-kernel-seal.test.ts` still expected the abort that #9369 removed and failed on main; it now
  compares that program with node.

Not covered, as before:

- `Object.getOwnPropertyDescriptors(this)` still aborts: the realm does not store the attributes of every built-in.
- `Reflect.ownKeys(this)` still aborts, for the same reason.
- An array index as a key of the global object (`this[1] = 1`) still aborts the walk.
- A function of the Script is found by the global object's names only (`namesBesideGlobalObject`): where the object
  reaches the read by a parameter or another object's property, the read of the function's value still aborts.
