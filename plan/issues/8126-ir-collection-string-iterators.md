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
  # 2026-12-18 (#8126): +9 lines. `iteratorNextId`, the Map/Set rows of `DEFAULT_ITERATORS`, `arrayIteratorRows`
  # generalised to `iteratorObjectRows`, the iterator brands and the appended selectors; the iterator objects' table,
  # kinds and ids moved out to `iterator-objects.ts` (review finding 8).
import-cycles-allow:
  - ir->runtime: 22 # 2026-12-18 (#8126): builtin-prototype-keys.ts re-exports the new src/runtime/contracts/iterator-objects.ts, the iterator objects' contract moved out of the catalog, which the IR already imports.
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
- **Contract module** `src/runtime/contracts/iterator-objects.ts` (new): `ITERATOR_OBJECTS` (Array, Map, Set:
  prototype, tag, brand key, create contract), `ITERATION_KINDS` / `IterationKind` / `ITERATOR_OBJECT_METHODS` (were
  `ARRAY_ITERATION_KINDS` / `ArrayIterationKind` / `ARRAY_ITERATOR_METHODS`), the collection kinds and their default
  kinds, `iteratorPrototypeId`.
- **Catalog:** `arrayIteratorRows`
  becomes `iteratorObjectRows(kind)`; brands `mapIterator`, `setIterator`; `DEFAULT_ITERATORS` gains Map.prototype →
  `entries`, Set.prototype → `values` (`COLLECTION_DEFAULT_ITERATION`); `entries`/`keys`/`values` become native
  members of Map and Set (`KEYED_COLLECTIONS`); new selectors appended at the end of `NATIVE_INTRINSIC_SELECTORS`.
- **Requirements:** each iterator family is held by its create contract or a member read of its prototype or `next`
  (`iteratorObjectIds(kind)`); %IteratorPrototype% and its accessors come with it (`base`) but hold no family.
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
- **Gating** (`source-plain-objects.ts`): `collectionIterator` is held where the program names `Map` or `Set` (not a
  weak collection alone) and may iterate one: a for-of, a spread, an array pattern, a `yield*`, a collection or
  TypedArray constructed from an argument, `from`, `entries`/`keys`/`values`, or @@iterator (whose reads add
  `entries`/`values` to the method values, as #8119 did for arrays). Otherwise Map.prototype's and Set.prototype's
  @@iterator stay unheld owners (`unheldSymbolKeyOwners`), base's named abort. The iterator prototypes are
  `WHOLE_INTRINSICS`, so `"next" in o` keeps its certain miss. IteratorClose of a default array walk looks for a
  `return` on %IteratorPrototype% wherever any iterator family holds it (`DEFAULT_ITERATOR_ROOTS`).
- **Rungs:** `nativeCollectionMembers` (`keyed-collections.ts`) gives an alias of a native method (`Set.prototype.keys`)
  a rung of its own name over the target's algorithm.
- **Array walks** (`elementAt`, `dynamic-array-like.ts`): a default iterator's element read takes the realm array's
  own-element path (`js.object.try-array-index-read`) before ToString + [[Get]], as the direct for-of does.
- **Tag:** `ITERATOR_TAGS` (`dynamic-object-tag.ts`) gains the Map and Set iterator tags from `ITERATOR_OBJECTS`.
- **Acceptance.** Correctness: `tests/issue-8126-ir-collection-iterators.test.ts` (Node agreement);
  family census with no pass → not-pass; the ES5 guard with no pass → not-pass. Code quality: one carrier, one
  `next`, one create row factory and one prototype-row factory for all three families; no copy of the array code.
  Each family's `next` is still inlined at every protocol step; one shared function per family is #8127
  (`plan/issues/8127-ir-shared-iterator-next.md`).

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

### After the review fixes (2026-12-18, branch `d175d4d21` + main `bd5328006`, whose `src/` equals `3df23ef29`)

Family census 60 → 137 (0 pass → not-pass, identical to the first version); ES5 sample 989 → 989 (0 pass → not-pass,
`/home/user/lanes/w10/s5-8126.jsonl` against `s5-base.jsonl`); proving programs byte-identical (805/805).

Probes (`.tmp/rv/time2.mts`, 8 runs, minimum ms, the same box, base `/home/user/wt-base` at `3df23ef29`):

| probe | base size / ms | first version | after fixes |
|---|---|---|---|
| `p3` (Map + for-of over an array) | 70,023 / 84 | 88,878 / 116 | 88,338 / 104 |
| `w2` (Map + array patterns + for-of) | 69,478 / 35 | 91,100 / 58 | 90,707 / 57 |
| `d1` (Map + array patterns) | 67,736 | 98,010 | 97,941 |
| `p3` with `Symbol` named (protocol mode on base too) | 83,678 / 139 | — | 98,977 / 128 |
| WeakMap + for-of over an array | 59,246 | — | 60,717 (iterators not held) |
| Map without iteration | 40,391 | — | 40,391 |
| generator-only for-of | 60,857 | — | 59,960 |

`p3`, `w2` and `d1` still hold the Map and Set iterators: each iterates and names `Map`, so its for-of or array pattern
could reach a Map. Their remaining time is protocol mode itself, which base pays for any program naming `Symbol`
(`p3` with `Symbol`: 139 ms base against 84 ms direct): the element read no longer makes a string key (`elementAt`),
which brings protocol mode below base's; the per-step record slots and the IteratorClose try/finally remain (dropping
the try in an experiment saved about 10 % on a function-local loop and nothing on `p3`; dropping the collection `next`
arms saved nothing). The size is the in-place `next` arms; #8127 makes them one shared function per family.

Tests: `tests/issue-8126-ir-collection-iterators.test.ts` (Node-agreement cases: creation and stepping, iteration
under mutation with for-of / Array.from / constructors / a TypedArray, RequireInternalSlot and the prototypes' shape and
tags, a replaced %MapIteratorPrototype%.next, a certain miss of `"next" in o`); `tests/issue-3518-native-realm-requirements.test.ts`
(the new native rows); review pins: `new Set([1]).keys().next()` alone (trapped in `__call_fn_method_0` before), and
the gate (`programObjects`: no iterators for a WeakMap program or a Map program that never iterates); `tests/issue-8083-prepared-array-from.test.ts` drops its pinned abort of
`new Int8Array(new Set(…))`, now answered. `tests/issue-8114-*`, `8119-*`, `8097-*`, `7933-*` pass unchanged.
