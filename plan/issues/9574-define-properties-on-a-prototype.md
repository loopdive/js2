---
id: 9574
title: "Prepared path: Object.defineProperties on Object.prototype"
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

# #9574 — Object.defineProperties on Object.prototype

## Problem

`Object.defineProperties(Object.prototype, { zork: { value: 1 } })` always aborts at run time: "an own-property operation
on Object.prototype with a key the realm's root may lack". `Object.defineProperty(Object.prototype, "zork", …)` works,
since its guard asks about one key. `defineProperties` asked the guard without a key, which means "every key".

Measured on 2026-12-25 on the IR path: eleven files of `intl402` define accessors on `Object.prototype` in this way.

## Implementation Plan

The guard is older than the realm it protects against. Since the second train of built-ins (PR 9322) the realm's root holds
every key a program can ask for by itself, so `OBJECT_PROTOTYPE_UNHELD_KEYS` is empty. Only a list of all keys can still
be short: a program that lists nothing else gets three of the twelve names.

- `own-property-guards.ts`: `unlessUnheldOwnKey` tells an operation that lists `"every"` key from one that defines `"any"`
  of them. The root is tested for the first alone, Function.prototype for both.
- `builtin-prototype-keys.ts`: `OBJECT_PROTOTYPE_UNHELD_KEYS` goes, and with it the root's test in each query of one key.

- `native-realm-requirements.ts`: a program that defines a whole map holds all methods of the root. Without that a map
  with a key the source does not spell made a new property in place of the root's.

Acceptance: the program above agrees with node.

## Result

`tests/issue-9574-define-properties-on-a-prototype.test.ts` agrees with node. The eleven files of `intl402` pass.
`Object.defineProperties(Function.prototype, …)` still aborts: its realm lacks `constructor`, `caller` and `arguments`.

Cost: a program that calls `Object.defineProperties` holds the root's methods. A program of one such call grows from
56,950 to 63,422 bytes (main 4ecd464732, 2026-12-25); one with any computed define holds them already. A first version that checked each key of the map before the define cost 11.6 KB and was dropped.

Open: `for (k in {})` after making keys of the root enumerable lists them in another order than node, with
`Object.defineProperty` as well.
