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
  family (#7932) and the collections each wrote it out before. The catalog's JSON is byte-identical before and after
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

**Not done: the PR stays a draft until it is.** Neither session that worked on this lane could start a
fresh-context review agent (the second one, 2026-12-13, had no agent tool and the `claude` CLI in the container is not
signed in). The inputs are ready for whoever runs it: the diff is `git diff origin/main...claude/es2015-collections`,
the brief is `/home/user/es6/REVIEW-brief.md`. What stands in for it until then is the author's own probes (Prepared
standalone node-agreement harness), which are not a substitute.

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

Open points for the reviewer:

- `KeyedCollection.native` (the table) and `ALGORITHMS` (`dynamic-collections.ts`) must name the same methods; nothing
  checks it at compile time.
- `familiesOfMethodValue` gives the ungated rung names precedence. Today only `forEach` is in both sets (measured:
  no realm plain object method overlaps a rung name), so no existing program changes.
- A `size` getter called as a function value (`descriptor.get.call(map)`) stops at the realm's named abort ("call
  through a value of a built-in the realm cannot call"), as RegExp's getters do.

## Result

Local IR standalone runs (`tests/test262-chunk-dynamic.test.ts`, 2026-12-13), base = main 53f3f9be5, branch = that
main merged with this change (87f137831). "Lost" = passes on base, not on the branch.

| Set | Base | Branch | Lost |
| --- | --- | --- | --- |
| 300 of the 537 `built-ins/{Map,Set,WeakMap,WeakSet}` files (`sub300`) | 0 | 181 | 0 |
| 700 random ES5 files (`es5-700`) | 611 (run only on the 89 files the branch does not pass: none passes) | 611 | 0 |
| 1,000 random ES2015 files | not run | not run | not measured |

Per constructor on `sub300`: Map 45 / 86, Set 65 / 106, WeakMap 39 / 60, WeakSet 32 / 48.

Not measured: the other 237 family files and the 1,000 sample. Base was not run on the 611 ES5 files the branch
passes, so its 611 is a lower bound that cannot hide a loss. The merge queue's ES5 gate is the complete check.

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
