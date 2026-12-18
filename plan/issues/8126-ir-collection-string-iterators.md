---
id: 8126
title: "Prepared IR path: Map and Set iterator objects (%MapIteratorPrototype%, %SetIteratorPrototype%), one iterator-object mechanism with the array iterators"
status: done
assignee: ttraenkler/claude
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8114, 8119, 8121, 7933, 8097, 8083]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-18 (#8126): +50 lines. `ITERATOR_OBJECTS` (the iterator objects' prototype, tag, brand and create
  # contract, one row per family), the two brands, the collection iterator kinds and their default kinds, the
  # Map/Set rows of `DEFAULT_ITERATORS`, `arrayIteratorRows` generalised to `iteratorObjectRows`, and the appended
  # selectors. The rows belong beside their family's rows; splitting the catalog's family rows is #7976.
---

# #8126 — Map and Set iterator objects on the Prepared path

## Problem

On the standalone Prepared path (`TEST262_COMPILER_PATH=ir`) Map.prototype's and Set.prototype's `entries`, `keys`
and `values` are function objects without an algorithm (a call is "call through a value of a built-in the realm
cannot call"), their `@@iterator` is unheld ("the realm does not hold %Map.prototype%[Symbol.iterator]"), and no
program reaches %MapIteratorPrototype% or %SetIteratorPrototype%: a for-of, Array.from, TypedArray or collection
constructor over a Map or Set aborts.

## Measurement (base)

Family census, 168 files (`.tmp/subset.txt`): `built-ins/{Map,Set,String}IteratorPrototype/**`,
`built-ins/{Map,Set}/prototype/{entries,keys,values,Symbol.iterator}/**`, `built-ins/String/prototype/Symbol.iterator/**`,
`built-ins/{Map,Set}/*.js` (the constructors, as a guard) and `language/statements/for-of/{map,set,string}*.js`.
Base main `3df23ef29` (2026-12-18, `/home/user/wt-base`, `prepared-census.mts --harness real --jobs 2`): 60 pass.

| n | first blocker |
|---|---|
| 54 | call through a value of a built-in the realm cannot call (`entries`/`keys`/`values` called) |
| 22 | the realm does not hold `%Map.prototype%` / `%Set.prototype%[Symbol.iterator]` |
| 15 | strings: `%String.prototype%[Symbol.iterator]` unheld (8), a computed key of a string (4), for-of over a string (3) |
| 17 | other (`%GlobalObject%`/`%Map%` identity-only reads, BigInt literals, a census timeout) |

## Implementation Plan

Slice 1 (this issue): the Map and Set iterators, built on the array iterators' carrier instead of a copy of it.
String iterators are the next slice (below).

- **One iterator-object carrier** (`$RealmIterator`, was `$RealmArrayIterator`): the same three private slots serve
  every family: the iterated object (`null` once exhausted), the next index (for a collection: the next entry of its
  storage, which a removed entry keeps, so entries added during the iteration are visited and removed ones passed
  over, §24.1.5.2.1) and the kind (`keys`/`values`/`entries`, the same three selectors for all families).
  - `realm-array-iterator-bodies.ts` → `realm-iterator-bodies.ts`, `native-realm-array-iterators.ts` →
    `native-realm-iterators.ts`; the slot contracts become `js.object.iterator-{object,index,kind,advance}`; one
    create row per family (`createRow(kind)`: `js.object.create-{array,map,set}-iterator`, each with its prototype and
    brand). The backend reserves the carrier where any iterator prototype is held.
- **Catalog:** `ITERATOR_OBJECTS` (Array, Map, Set: prototype, tag, brand, create contract); `arrayIteratorRows`
  becomes `iteratorObjectRows(kind)`; brands `mapIterator`, `setIterator`; `DEFAULT_ITERATORS` gains Map.prototype →
  `entries`, Set.prototype → `values` (`COLLECTION_DEFAULT_ITERATION`); `entries`/`keys`/`values` become native
  members of Map and Set (`KEYED_COLLECTIONS`); new selectors appended at the end of `NATIVE_INTRINSIC_SELECTORS`.
- **Requirements:** each iterator family is held by its create contract or a member read (`iteratorObjectIds(kind)`).
- **Algorithms:** `dynamic-iterator-objects.ts` (new) holds the one `next` (`iteratorObjectNext`) over an
  `IterationSource` (seek the next position from the index, the key and the value there), the kind results and
  `createIteratorObject`, lifted out of `dynamic-array-iterators.ts`, which keeps only the array source.
  `dynamic-collection-iterators.ts` (new) is the collection source (`js.object.collection-next`/`-entry`).
  `dynamic-collections.ts`' `ALGORITHMS` gain `entries`/`keys`/`values` (`iterate(kind)`).
  `heldIteratorNexts` (`dynamic-iterator-protocol.ts`) is the one list of held `next` algorithms both the protocol's
  in-place calls and the realm caller's rungs read (it replaces the array-only rung and in-place entry).
- **GetIterator:** `iterationByMethod` (`dynamic-for-of.ts`) runs Map.prototype's `entries` and Set.prototype's
  `values` in place on a collection of their brand (CreateMapIterator / CreateSetIterator, then the protocol, whose
  `next` runs in place); `created` is one helper for the array and collection cases.
- **Gating** (`source-plain-objects.ts`): `collectionIterator` is held wherever the program holds the collection
  family (any iteration of a collection, including Array.from and constructors, needs it); its @@iterator reads add
  `entries`/`values` to the method values, as #8119 did for arrays. The iterator prototypes are `WHOLE_INTRINSICS`,
  so `"next" in o` keeps its certain miss; `unheldSymbolKeyOwners` drops Map/Set.prototype's @@iterator.
- **Tag:** `ITERATOR_TAGS` (`dynamic-object-tag.ts`) gains the Map and Set iterator tags from `ITERATOR_OBJECTS`.
- **Acceptance.** Correctness: `tests/issue-8126-ir-collection-iterators.test.ts` (Node agreement);
  family census with no pass → not-pass; the ES5 guard with no pass → not-pass. Code quality: one carrier, one
  `next`, one create row factory and one prototype-row factory for all three families; no copy of the array code.

## Next slice

String iterators: `String.prototype[@@iterator]` (RequireObjectCoercible, ToString), %StringIteratorPrototype%.next
(code points, surrogate pairs) as a fourth `IterationSource` whose step advances by one or two code units, GetIterator
of a String value (`getIterator` aborts "for-of over a string" today), and the front end's for-of over a static
string (`ir/from-ast: for-of over string with a var head`, "box of a non-primitive value").

## Result

Census (`prepared-census.mts --harness real`), base main `3df23ef29` (`/home/user/wt-base`) vs this branch, 2026-12-18:

| set | base pass | branch pass | pass → not-pass |
|---|---|---|---|
| family (168 files above) | 60 | 137 | 0 |
| ES5 sample (`/home/user/lanes/s5.txt`, 1,200; base `/home/user/lanes/w10/s5-base.jsonl`) | 989 | 989 | 0 |

The 77 new passes: `Set/prototype/*` 28, `Map/prototype/*` 19, `MapIteratorPrototype/next` 10,
`SetIteratorPrototype/next` 10, `language/statements/for-of/{map,set}*` 10. `scripts/prepared-byte-identity.mts`
gives identical bytes for all 805 proving programs on base and branch.

What remains in the family, by first blocker: strings (15, the next slice); `verifyProperty` over the global object
or an identity-only `%Map%`/`%Set%` (8, `unmodelled:%GlobalObject%`, `unmodelled:%Map%`); `callVector` in
`MapIteratorPrototype/Symbol.toStringTag.js` and two siblings (3); BigInt keys (4); `iterator-is-undefined-throws.js`
(a select refusal of an evaluated descriptor plan).

A first version ran each collection default iterator in its own protocol loop beside the method-call loop; with the
generator family also held, `#8097`'s generator program grew to 619 KB and V8 ran out of memory instantiating it.
`iterationByMethod` now picks the iterator (created in place, or the method's answer) before one protocol loop
(`recordOf`), so a collection program adds no loop: that program is 400 KB (base 295 KB, the extra in-place `next`
arms of the two collection iterators in each protocol step).

Tests: `tests/issue-8126-ir-collection-iterators.test.ts` (five Node-agreement cases: creation and stepping, iteration
under mutation with for-of / Array.from / constructors / a TypedArray, RequireInternalSlot and the prototypes' shape and
tags, a replaced %MapIteratorPrototype%.next, a certain miss of `"next" in o`); `tests/issue-3518-native-realm-requirements.test.ts`
(the new native rows); `tests/issue-8083-prepared-array-from.test.ts` drops its pinned abort of
`new Int8Array(new Set(…))`, now answered. `tests/issue-8114-*`, `8119-*`, `8097-*`, `7933-*` pass unchanged.
