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
- The seeded keys are the first of the list, so one pass over it is enough: it stops at the first later key, the declared
  keys follow, then it goes on.
- `scriptFunctionProperties` knows every operation that reads all values of an object as one table of argument
  positions (`VALUE_ARGUMENTS`), beside an object literal's spread.

**Acceptance criteria.**

- Correctness: the test of this issue passes; the tests of #8045, #8414, #8718, #8897, #9011, #9124, #9332 and #9369 stay
  green; no program that does not hold the global object changes its bytes.
- Code quality: one walk over the global object's keys serves the key lists, the define calls and a for-in.

## Result

- This issue's test compares 14 programs with node; all agree. Main 56ecf037fb fails 6 of them. The tests of the related issues named above stay green.
- `tests/issue-7609-a1-kernel-seal.test.ts` still expected the abort that #9369 removed and failed on main; it now
  compares that program with node.

Speed, time of the module's start (2026-12-26, main 22cf5e6fa3 against this change):

| Program | Main | This change |
| --- | --- | --- |
| for-in over 3,000 global names, 10 times | 365 ms | 350 ms |
| `Object.keys(this)`, the same object, 10 times | 200 ms | 204 ms |
| for-in over 40 global names, 20,000 times | 538 to 573 ms | 619 to 652 ms |
| `Object.keys(this)`, the same object, 20,000 times | 301 ms | 301 ms |

A for-in over a small global object pays 4 µs for the right order.

A review with fresh context found an endless for-in with more than 4,096 global names (the walk of the key table and its
body shared a local; #8718's test covers it) and two passes over the list where one is enough. Both are fixed.

Not covered, as before:

- `Object.getOwnPropertyDescriptors(this)` still aborts: the realm does not store the attributes of every built-in.
- `Reflect.ownKeys(this)` still aborts, for the same reason.
- A read of all values where a top-level loop declares a `var` (`for (var i = 0; …)`, then `Object.values(this)`): the
  loop's name has no property. The same for a rest pattern (`var { a, ...rest } = this`) and `Object.values(...[this])`.
- An array index as a key of the global object (`this[1] = 1`) still aborts the walk.
- A function of the Script is found by the global object's names only (`namesBesideGlobalObject`): where the object
  reaches the read by a parameter or another object's property, the read of the function's value still aborts.
