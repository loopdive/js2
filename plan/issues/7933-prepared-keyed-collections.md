---
id: 7933
title: "Prepared IR path: Map, Set, WeakMap and WeakSet as realm globals with native storage (ES2015 §24.1-24.4)"
status: done
assignee: ttraenkler/claude-es2015-collections
created: 2026-12-09
updated: 2026-12-12
completed: 2026-12-12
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
  as `native-realm-regexp-accessors.ts` does for RegExp.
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

See "Review" below.

## Result

See "Measurements" below.
