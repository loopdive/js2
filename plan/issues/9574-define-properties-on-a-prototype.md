---
id: 9574
title: "Prepared path: Object.defineProperties on Object.prototype and Function.prototype"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
es_edition: es5
goal: ir-full-coverage
sprint: current
related: [7486, 9253, 9333]
---

# #9574 — Object.defineProperties on a prototype the realm holds in part

## Problem

`Object.defineProperties(Object.prototype, { zork: { value: 1 } })` always aborts at run time: "an own-property operation
on Object.prototype with a key the realm's root may lack". `Object.defineProperty(Object.prototype, "zork", …)` works,
since its guard asks about one key. `defineProperties` asked the guard without a key, which means "every key".

Measured on 2026-12-25 on the IR path: eleven files of `intl402` define accessors on `Object.prototype` in this way.

## Implementation Plan

- `own-property-guards.ts`: `wherePartialPrototype` tells whether an object is one of the prototypes the realm holds in
  part. It shares the list of those a program may obtain with `unlessUnheldOwnKey`.
- `dynamic-define-properties.ts`: where the target is such a prototype, the keys of the map are checked one by one with
  `unlessUnheldOwnKey` before the realm defines the whole map. Any other target takes the realm's define at once.
- `dynamic-object-statics.ts`: the guard without a key goes.

Acceptance: the program above agrees with node, and other targets keep their single realm call.

## Result

`tests/issue-9574-define-properties-on-a-prototype.test.ts` agrees with node. The eleven files of `intl402` pass.
A key the realm's prototype lacks still aborts, now only where the map names one.
