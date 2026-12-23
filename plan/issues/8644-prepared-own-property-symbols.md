---
id: 8644
title: "Prepared IR path: Object.getOwnPropertySymbols (ES2015 §19.1.2.8)"
status: done
completed: 2026-12-22
assignee: ttraenkler/session-g
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7574, 7710, 8005, 8360]
loc-budget-allow:
  # 2026-12-22 (#8644): +1 line each, the `getOwnPropertySymbols` row beside its siblings: the contract table, the
  # list of held statics.
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8644 — `Object.getOwnPropertySymbols` on the Prepared path

## Problem

`Object.getOwnPropertySymbols(o)` stops the program on the Prepared path (`TEST262_COMPILER_PATH=ir`, standalone):
"call through a value of a built-in the realm cannot call". Its siblings `Object.getOwnPropertyNames`, `Object.keys`
and `Reflect.ownKeys` answer.

## Measured

31 test262 files outside Temporal, `intl402` and `staging` name the function. On 2026-12-22 (main `6c3dbb61` with
#8360): 4 pass.

## Implementation Plan

GetOwnPropertyKeys(O, symbol) is the own-key list the realm already makes, with another key kind. No second key walk
and no new algorithm:

- `OWN_KEY_LISTS` (`src/ir/runtime/contracts/manifest.ts`): the row `js.object.own-symbols`, keys `"symbols"`. The
  realm families and the array prototype follow from the table. The two lists of the queries that need every key of a
  built-in were written by hand; they now follow from it too (`WHOLE_KEY_LIST_CONTRACTS`).
- `buildOwnKeyListDefinition` (`realm-array-bodies.ts`): for `"symbols"` the string test it has is negated.
- `lowerObjectStatic` (`dynamic-object-statics.ts`): one more `case` on the arm of `getOwnPropertyNames` and `keys`
  (ToObject's TypeError, an empty list for a primitive).
- The held statics of `native-realm-catalog.ts`: the name, so a call through a value runs the same algorithm.
- A built-in that lacks one of its own keys in the realm keeps the named abort (`partialOwnKeys`).

In the same table as the typed array guard: `Reflect.ownKeys(new Uint8Array(2))` answered an empty list, silently wrong.
`js.object.own-keys` gets the row its two string siblings have, the named abort (PR 8396 landed the same row first). `own-symbols` needs none: a typed
array's elements are no Symbol keys.

### Acceptance criteria

- The 31 files: more pass, none lost.
- Correctness: programs agree with node for ordinary objects, functions, classes, arrays, primitives, arguments
  objects, typed arrays and wrappers, called directly and (except for a string, below) through a value.
- Code quality: rows and cases beside their siblings; no new function.

## Result

31 files, 2026-12-22, main `f9da0b74` with this change: 17 pass, none lost (the two
trees differ: the count before has #8360, this one has not). The 13 more: 3 under `JSON/parse`, 5 under
`Object/getOwnPropertySymbols`, `Object/create/properties-arg-to-object.js` and 4 under `computed-property-names`.

Open:

- 5 files give it a Proxy: "call of a Proxy", as `Object.getOwnPropertyNames`, `Object.keys` and `Reflect.ownKeys` stop
  there. All of them need the `ownKeys` trap, [[OwnPropertyKeys]] of a proxy (named in #8166 and #8172).
- A string whose kind only the run knows, in a program that makes no String object: the named abort "needs an unheld
  String object", as `Object.getOwnPropertyNames` has it.
- `JSON/rawJSON/returns-expected-object.js` waits for #8360.
- Built-ins the realm holds in part (`Array.prototype`, `Math`) stop with the named abort. The test counts missing
  string keys too, so it also stops for some without a Symbol key, such as `Number` and `Date`, where node answers an
  empty list.
- `Reflect.ownKeys(new Uint8Array(0))` answered rightly and now stops, as the two string lists do for a typed array of
  any length.

## Review

A review with fresh context (227 programs) found no silent wrong answer of this function and one gap: two hand-written
lists lacked the new row, so `Object.getOwnPropertySymbols(Object)` stopped. Both now follow from the table. It also
found a wrong answer that main has without this change: `symbol.description` is `undefined` in a program that reads a
computed member and calls an `Object` static. That is an issue of its own.
