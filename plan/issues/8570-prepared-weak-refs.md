---
id: 8570
title: "WeakRef and FinalizationRegistry on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [7933, 8331, 8634]
assignee: "ttraenkler/ir-weak-refs"
# 2026-12-22: the catalog holds every realm row; the holders' table is in src/shared/contracts/weak-holders.ts and
# their rows go through the shared familyRows, so what grows here is one row function and its three registrations.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# WeakRef and FinalizationRegistry

WeakRef (§26.1) and FinalizationRegistry (§26.2) are no realm built-ins on the Prepared path: a program that names one
is refused ("identifier not in scope", "unknown class").

## Implementation Plan

### Measurement

`TEST262_COMPILER_PATH=ir`, standalone, main `e5731fa4c2`, 2026-12-22, the 302 files of
`test/built-ins/{WeakRef,FinalizationRegistry,WeakMap,WeakSet}`: 129 do not pass.

| First cause | Files |
| --- | --- |
| `WeakRef` or `FinalizationRegistry` is an unknown name or class | 74 |
| the call of `getOrInsert` or `getOrInsertComputed`, which have no algorithm (issue 8331) | 31 |
| "the module exports no exception tag": the start-up code throws a TypeError, because a weak collection refuses every symbol | 18 |
| a property of the global object (`prop-desc.js`, `proto-from-ctor-realm.js`), and WeakMap's and WeakSet's own | 6 |

The 31 and the 18 are PR 8399 (issue 8331), whose `canBeHeldWeakly` admits an unregistered symbol. This issue is built on
that branch and does the first row.

### Target structure

- `src/shared/contracts/weak-holders.ts`: the two constructors with their methods, and the order in which
  `js.object.create-collection` selects what the collection carrier holds.
- `src/ir/program/dynamic-weak-holders.ts`: the constructors and the three methods, the shape of
  `dynamic-collections.ts`.
- `src/shared/contracts/realm-brands.ts` (#8634): their brands, the numbers 13 and 14.
- Reused: the collection carrier and its contracts (no new contract, type or body), `canBeHeldWeakly` as the one
  §9.14 test of all four classes, the entry lookup and the removal of `delete`, `familyRows` for the catalog.
- The realm family `weakHolder` gates everything else (member rungs, tags, catalog keys), so a program without either
  name keeps its size. Its bytes can differ, because the new selectors stand beside the collections and move the later
  numbers.

### Why the references are strong

WasmGC has no weak references. §9.9 leaves it to the implementation when, and whether, an object that is not live is
collected, so a `[[WeakRefTarget]]` that is never emptied and a cleanup callback that is never called are conforming.
A registry's cells are observable only through `unregister`, so it stores its unregister tokens and nothing else. A
target or held value that is not the token too stays collectable. A WeakRef keeps its target alive.

### Quality criteria

- One `canBeHeldWeakly` in the source tree's IR, used by the four classes.
- No copy of the entry lookup or of the removal.
- No contract, struct type or runtime body added.

## Result

2026-12-22, `scripts/ir-census/prepared-census.mts --harness real` on this branch (main `fa8a250c62` with PR 8399):

| Files | Before | After |
| --- | --- | --- |
| `WeakRef` and `FinalizationRegistry` (76) | 2 pass | 63 pass |
| `WeakMap` and `WeakSet` without the `getOrInsert` files that did not pass (20) | 0 pass | 16 pass (PR 8399's part) |
| control set: files that pass on main, of WeakMap, WeakSet, Map, Set, Symbol, Object, Reflect and classes (55) | 55 pass | 55 pass |

2026-12-23, on main `b368d4b6dd` with the brand table of issue 8634: 66 of the 76 files pass. The three more read
`Object.getOwnPropertySymbols`, which main has now. No file of the three groups that passed is lost.

Programs without the two names: 32 control programs keep their size, and 13 of them differ by 1 to 16 bytes, since the
selectors stand beside the collections.

The 14 files that still do not pass need something outside this issue:

- 8: `prop-desc.js`, `weakmap.js`, `weakset.js` (an own property of the global object, #8414) and
  `proto-from-ctor-realm.js` (`$262.createRealm`).
- 6: `Reflect.construct` of a built-in target with a `newTarget`.

## Limits

- The references are strong, and no cleanup callback is ever called (see above). A registry keeps its unregister tokens
  alive until `unregister`; so in `register(target, held, target)` the target stays alive.
- Every key of the collection carrier is found by a walk, so `unregister` and `register` with a token are linear in the
  tokens and a series of registrations is quadratic: 32,000 with a token take 37 s, 16,000 without one 1.0 s (review
  measurement, 2026-12-23). A removed token still costs time and memory. WeakMap's storage has the same cost.
