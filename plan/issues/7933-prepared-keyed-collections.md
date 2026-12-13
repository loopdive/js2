---
id: 7933
title: "Prepared IR path: Map, Set, WeakMap and WeakSet as realm globals with native storage (ES2015 §24.1-24.4)"
status: done
assignee: ttraenkler/claude-es2015-collections
created: 2026-12-09
updated: 2026-12-13
completed: 2026-12-13
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7699, 7739, 7931]
---

# #7933 — Keyed collections on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) the identifiers `Map`, `Set`, `WeakMap`
and `WeakSet` were not in scope, so every program that names one failed to compile. test262's ES2015 list
(`/home/user/es6/es2015.txt`) holds 537 files under `built-ins/{Map,Set,WeakMap,WeakSet}/`.

Measured 2026-12-09 on main a9df2da8d (local IR standalone, `tests/test262-chunk-dynamic.test.ts`), 300 of those
files (`sub300`): 0 pass, 198 compile errors, 97 fail, 5 compile timeouts.

## Implementation Plan

Target structure (one concern per module, each beside its siblings):

- `src/shared/contracts/keyed-collections.ts` (new): the one table of the four collections: name, keyed or not, weak
  or not, prototype members with their `length`, the members that have an algorithm, aliases (`Set.prototype.keys` is
  `values`). The catalog, the requirements, the IR and the backend all read this table; none repeats a name list.
- `src/runtime/contracts/native-realm-catalog.ts`: `collectionRows`, in `regexpRows`' shape. A constructor row, a
  prototype row, one row per member and the `size` getter. A member without an algorithm stays `unavailable`: it is a
  function object, and calling it stops at the realm's named abort.
- `src/runtime/wasmgc/values/realm-collection-bodies.ts` (new): the storage. A collection is an ordinary object with
  three private slots: a keys vector, a values vector (both in insertion order) and the live count. A removed entry
  becomes a tombstone, so an entry's index never moves and a running `forEach` passes over it. Bodies of
  `js.object.create-collection` and `js.object.collection-{find,next,entry,put,remove,clear}`.
- `src/backend/wasmgc/resources/native-realm-collections.ts` (new): reserves the carrier type and the `size` getters,
  as `native-realm-regexp-accessors.ts` does for RegExp, and holds the seven storage rows
  (`COLLECTION_STORAGE_ROWS`), which `native-source-objects.ts` only spreads into its table. That file and the
  catalog stay at their size limit without a grant.
- `src/ir/program/dynamic-collections.ts` (new): the algorithms over the storage contracts. `collectionMethod` is one
  prototype method behind RequireInternalSlot; `dynamicCollectionConstruction` is the constructor, which adds an array
  iterable's values through the adder it reads off the new object.
- `src/ir/program/dynamic-realm-construction.ts` (new): the family → construction switch, moved out of
  `legalizeDynamicValues`, which had reached its 300-line function budget.

Reuse, and duplicates removed:

- `slotLoop` (`dynamic-index-loop.ts`) is the one loop; `countUp` is now written with it instead of its own
  `while.loop`.
- `callbackCall` (`dynamic-realm-calls.ts`, #7931) runs `forEach`'s callback and a replaced adder.
- `defaultIteratedArray` (`dynamic-for-of.ts`) is the for-of precondition, now callable for a value that is not an
  instruction's argument.
- `familyConstructor` (`native-realm-catalog.ts`) is the one identity-only constructor row; RegExp, the buffer
  family (#7932) and the collections each wrote it out before, and since the merge with #7934 so did BigInt, Symbol
  (`familyPrimitiveRows`) and Date, which now pass it their statics. The catalog's JSON is byte-identical before and after
  (compared 2026-12-13).
- The collections' ids of `originalValueIntrinsics` are read off `collectionRows` instead of a second name list.
- `familiesOfMethodValue` replaces `realmObjectsOfMethod`: one rule for "a method name read as a value belongs to a
  built-in only where the program holds its family", for realm plain objects and collections alike.

Design decisions (the project lead was away; decided by best judgment):

- **Lookup is a linear scan** over the keys vector, by SameValue after `-0` is canonicalized to `+0`. It is correct and
  small; it is O(n) per `get`/`has`/`set`. A hash index is a follow-up and changes only the storage module.
- **Weak collections hold their keys strongly.** Without a host collector no program can observe the difference. Memory
  held by a weak collection is not reclaimed while the collection lives.
- **Removed entries are not compacted.** The vectors only grow, so a collection with heavy add/delete churn grows
  until it is dropped.
- **Symbol is another lane's.** Not implemented here, refused or aborted by name: `@@iterator`, `@@toStringTag` as an
  own property, `@@species`, Symbol keys in a weak collection.
- **Iterator-returning members** (`entries`, `keys`, `values`) exist as function objects with the right `length` and
  `name`; calling one stops at the realm's abort. They need the iterator prototype objects, which come with Symbol.
- **The constructor's iterable** must be a realm array with the default iterator. Any other iterable (a string, a Map,
  a generator) stops at the run-time abort.

Acceptance:

- Correctness: `tests/issue-7933-prepared-keyed-collections.test.ts` agrees with Node on Map and Set (SameValueZero
  keys, insertion order, `size`, array iterables, `forEach` under mutation, a replaced adder), on the weak collections
  and on the TypeErrors; a non-array iterable stops at the abort.
- No ES5 or ES2015 pass is lost.
- Code quality: one table of the four collections; one algorithm per method for all four (`put` serves `set` and
  `add`, weak or not); no per-collection copy of a body; no growth of `legalizeDynamicValues`.

## Adversarial review

**Verdict of the fresh-context review, 2026-12-13: READY.** The reviewer got the diff, the plan and the IR quality
rule, not the author's conclusion (`/home/user/es6/reviews/collections.md`). Its probes found no wrong answer and the
gates pass. It raised three quality findings and three nits; each is resolved here:

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | quality: `KeyedCollection.native` (`string[]`) and `ALGORITHMS` (`Record<string, …>`) had to list the same names, unchecked, and `ALGORITHMS[name]!` hid a drift | **Fixed.** `keyed-collections.ts` exports the union `CollectionMethod`; `native` is `readonly CollectionMethod[]`, `ALGORITHMS` is `Record<CollectionMethod, Algorithm>`, `collectionMethod` takes a `CollectionMethod`, and the `!` is gone. A name in one list and not the other no longer typechecks. |
| 2 | duplication: `b.holds(instr, x, b.admitted.filter((kind) => IS_OBJECT[kind]))` twice in `dynamic-collections.ts`, the same filter in `dynamic-regexp-test.ts` and `dynamic-comparisons.ts` | **Fixed.** `objectKinds(kinds)` sits beside `IS_OBJECT` (`dynamic-value-kinds.ts`) and `holdsObject(b, instr, value)` beside `holds` (`dynamic-value-chains.ts`). Both collection sites and `regexpTest` call `holdsObject`; loose equality and the function-operation builders (`dynamic-value-legalization.ts`, a fifth copy of the filter) call `objectKinds`. |
| 3 | duplication: `successor` (`dynamic-collections.ts`) repeated `countUp`'s step (`dynamic-index-loop.ts`) | **Fixed.** `successor` lives in `dynamic-index-loop.ts`; `countUp` and both collection loops use it. |
| 4 | nit: the collection declarations in `ordinary-object-callables.ts` sat under the orphaned "#7354 G1 new error" comment | **Fixed.** The block follows the buffer family's (#7932), and the G1 comment is back above `js.object.create-error`, which it describes (it was orphaned on main already). |
| 5 | nit: `COLLECTION_BRAND` is a second brand table beside `REALM_BRAND` on the same flags word | **Cross-referenced, not folded.** The bits do not collide. The collection table's comment names `REALM_BRAND`; since the merge with #7934 it sits beside the collection table in `src/shared/contracts/keyed-collections.ts`. Folding needs four more rows in `native-realm-catalog.ts`, which is at its 1,500-line ceiling, and `REALM_BRAND`'s keys are brand names where `COLLECTION_BRAND` is read by constructor name. |
| 6 | nit: `KEYED` lists `getOrInsert` and `getOrInsertComputed` (ES2026), so `typeof Map.prototype.getOrInsert` is "function" where Node 22 answers "undefined" | **Intended.** The member table follows the realm catalog's edition (the current specification draft), as the Set algebra members do, not the Node version of the test box. Both are function objects without an algorithm: a call stops at the realm's named abort. A program that feature-tests them sees the newer answer. |

Second probe pass, 2026-12-13, after the merge with the buffer family (#7932), 14 programs: no wrong answer. Agreeing
with Node: collections holding ArrayBuffer and DataView keys and every tag of both families in one program; key
equality (strings by value, `1` vs `"1"`, `null`, `undefined`, `NaN`, `-0`, a hole); `forEach` under delete, re-add,
`clear` and append, with a `this` argument and a throwing callback; 300 adds with 150 deletes; collections passed
through functions, object fields and other collections; array-like entries and the constructors' TypeErrors. Refused
by name: a BigInt literal key. Run-time abort, not specific to collections: the shape probe (it reads `Map.length`
and other identity-only keys), and `sum += v` under a `typeof v === "number"` test inside a callback, which aborts
the same way for `Array.prototype.forEach` on main.

First probe pass, 2026-12-12. It found three defects, all fixed in this PR:

1. **Compile failure.** A program that names a collection but creates none (`Map.name`, a method called on a foreign
   receiver) failed with "missing collection storage": the carrier was reserved only where the realm creates a
   collection. **Fixed:** `usesCollectionStorage` reserves it for any collection contract.
2. **Abort instead of a TypeError.** `Map.prototype.size` aborted in a program that creates no collection, because the
   getter had no algorithm without the carrier. **Fixed:** a held `size` getter reserves the carrier too.
3. **Wrong answer.** `String(new Map())` and `"" + new Map()` gave `"[object Object]"` where the program does not
   name `Object`: the implicit root `toString` assumed every object's tag is "Object". **Fixed:** a program that holds
   the collection family answers through `tagAnswer`, as `Object.prototype.toString.call` already did
   (`dynamic-value-chains.ts`).

Known limits, stated for the record:

- `familiesOfMethodValue` gives the ungated rung names precedence. Today only `forEach` is in both sets (measured:
  no realm plain object method overlaps a rung name), so no existing program changes.
- A `size` getter called as a function value (`descriptor.get.call(map)`) stops at the realm's named abort ("call
  through a value of a built-in the realm cannot call"), as RegExp's getters do.

## Result

Local IR standalone runs (`tests/test262-chunk-dynamic.test.ts`), re-measured 2026-12-13 after the review fixes:
base = main 7dadbffd3 (a clean worktree), branch = that main merged with this change plus the review fixes. Both sets
ran in full on both sides. "Lost" = passes on base, not on the branch.

| Set | Base | Branch | Lost |
| --- | --- | --- | --- |
| 300 of the 537 `built-ins/{Map,Set,WeakMap,WeakSet}` files (`sub300`) | 0 | 181 | 0 |
| 700 random ES5 files (`es5-700`) | 611 | 611 | 0 |
| 1,000 random ES2015 files | not run | not run | not measured |

The `sub300` branch run itself gave 178 passes and 4 compile timeouts (10 s limit, box at load 12 with other lanes'
runs). The 4 files re-run on the idle box: 3 pass, 1 fails (`WeakSet/length.js`, a constructor property descriptor),
which gives the 181 of the run before the review. On ES5 no file changed status in either direction.

Per constructor on `sub300`: Map 45 / 86, Set 65 / 106, WeakMap 39 / 60, WeakSet 32 / 48.

Not measured: the other 237 family files and the 1,000 sample. The merge queue's ES5 gate is the complete check.

What remains in the family (the 119 `sub300` files that do not pass), by cause:

- Symbol, another lane's (59): `Symbol` not in scope, Symbol keys, `@@toStringTag`, `@@species`, `@@iterator`.
- Iterator-returning members and built-ins called as values the realm cannot call (34): `entries`, `keys`,
  `values`, and a `size` getter called through `.call`.
- `Reflect` (15): `isConstructor`, cross-realm prototypes.
- A constructor's own property descriptors (`verifyProperty(Map, "length", …)`): the constructor row is
  identity-only (6).
- The rest (5): global-object descriptors, a flow rule on `WeakKey` arguments, one iterable failure.

Follow-ups, not filed as issues yet: a hash index for the storage (lookup is linear), compaction of removed entries,
the iterator members once Symbol lands.

## Merge-queue regression and fix (2026-12-13)

The queue's IR ES5 gate parked the PR: two files passed on main 7dadbffd3 and failed on the merged state, both with
the run-time abort "property presence can depend on unpopulated realm properties":

- `test/built-ins/Object/getOwnPropertyDescriptor/15.2.3.3-4-242.js` (`delete desc.get; "get" in desc`)
- `test/built-ins/Object/getOwnPropertyDescriptor/15.2.3.3-4-246.js` (the same with `set`)

Cause: `in` with a literal key answers a miss only for a key no catalog intrinsic owns (`isRealmCatalogKey`,
`src/ir/program/builtin-prototype-keys.ts`), because a catalogued key could sit on a prototype the realm did not
populate. The collection prototypes added `get`, `set`, `has`, `add`, `delete`, `clear` and `size` (and the unmodelled
members) to that set for every program, so `"get" in {}` aborted in programs that name no collection. The random
700-file ES5 sample held neither file.

Fix: `isRealmCatalogKey(key, holdsCollections)` counts the keys only the collection prototypes catalogue where the
program holds the collection family (`holdsFamily(program, "collection")`, asked by `dynamicHasProperty`). A program
without a collection has no collection prototype in any chain, so the miss is certain. With a collection, a miss of
such a key stays the named run-time abort, as for every other family's keys. No new module, one predicate extended.

Test: `tests/issue-7933-prepared-keyed-collections.test.ts`, last case: `in` and `delete` of `get`/`set`/`has`/`add`/
`delete` on a plain object and on an accessor's descriptor agree with node without a collection (misses included) and
with a Map and a Set (present keys and deletes); a miss next to a collection is the abort above.

Measured 2026-12-13, local IR standalone, base = main 7dadbffd3 (clean worktree), branch = this fix:

| Set | Base | Branch | Lost |
| --- | --- | --- | --- |
| the two parked files (branch before the fix: 0) | 2 | 2 | 0 |
| `es5-700` | 611 | 611 | 0 |
| the 22 `built-ins/Object/getOwnPropertyDescriptor/` files of the run (18 of `es5-700`, the two parked, two more with a member-named `in` key) | 22 | 22 | 0 |

The 705 files ran in one branch run (615 pass on both sides, no file changed status); the base figures for `es5-700`
are the earlier base run on the same commit. `sub300` was not re-run: the fix changes only programs without a
collection.

## Merge with the Symbol family and generators (2026-12-13)

Main ab865f9f5 added the Symbol family (#7934) and generators (#7874) to the same nine realm tables. The merge keeps
both families and main's helpers (`familyPrimitiveRows`, `isFamilyPrimitive`, `unlessTagged`). The `symbol`
construction arm moved into `dynamic-realm-construction.ts`, this change's one family switch.

`native-realm-catalog.ts` stays at main's 1,530 lines without a grant: `familyConstructor` takes a family's statics
and writes the BigInt, Symbol and Date constructor rows too, and `COLLECTION_BRAND` moved to
`src/shared/contracts/keyed-collections.ts`. The catalog's exported data is deep-equal before and after that refactor
(JSON dump of the module, 2026-12-13).

`tests/issue-3518-native-realm-requirements.test.ts` now lists the 24 collection rows the catalog implements; the
list was missing on this branch before.

Measured 2026-12-13, local IR standalone (`tests/test262-chunk-dynamic.test.ts`), full runs on both sides: base = main
ab865f9f5 (clean worktree), branch = merge commit ec027a569.

| Set | Base | Branch | Lost |
| --- | --- | --- | --- |
| 700 random ES5 files (`es5-700`) | 611 | 611 | 0 |
| 300 `built-ins/{Map,Set,WeakMap,WeakSet}` files (`sub300`) | 0 | 198 | 0 |
| 300 Symbol files (`symbol-300`, 298 judged: the runner does not run the 2 `intl402` files) | 40 | 43 | 0 |

`sub300` rose from 181 to 198 because main's Symbol family is now in scope. Of the 102 files that do not pass, 7 are
compile errors and 95 fail.

`tests/issue-7350-b3b0-wrapper-catalog.test.ts` ("String: the catalog lists the implemented methods") fails on main
ab865f9f5 as well: six String methods main implements are missing from its list. Not this change's.
