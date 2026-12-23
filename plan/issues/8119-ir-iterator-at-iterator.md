---
id: 8119
title: "Prepared IR path: @@iterator as held realm properties, and iteration over array iterator objects"
status: done
assignee: ttraenkler/claude
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8114, 8097, 8109, 8108, 8083, 8038]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-17 (#8119): +36 lines. The `Symbol.iterator` key kind, `DEFAULT_ITERATORS` (the owners of a default
  # iterator and their functions), `symbolKeyed`, `withSpecies` generalised to `withSymbolKeys` (species and
  # @@iterator), the row of %IteratorPrototype%[@@iterator] beside its family's rows, and one appended selector.
  # Splitting the catalog's family rows into their own modules is #7976.
---

# #8119 — @@iterator as held realm properties on the Prepared path

## Problem

Follow-up of #8114 (its "Next slice"). On the standalone Prepared path (`TEST262_COMPILER_PATH=ir`) the realm omits
every `@@iterator` property: a read of `Array.prototype[Symbol.iterator]` (or one that reaches it, `[][Symbol.iterator]`)
aborts with "the realm does not hold %Array.prototype%[Symbol.iterator]", one that reaches %TypedArray.prototype% with
"a Symbol.iterator key reaches an unmodelled builtin object", and %IteratorPrototype%'s is unheld too. A for-of,
Array.from or array pattern over an array iterator object (`a.values()`) cannot run its `next`.

## Measurement (base)

Family census, 294 files (`built-ins/ArrayIteratorPrototype/**`, `built-ins/Array/prototype/{values,keys,entries,Symbol.iterator}/**`,
`built-ins/TypedArray/prototype/{values,keys,entries,Symbol.iterator}/**`, `built-ins/Iterator/prototype/Symbol.iterator/`,
the two arguments-object `Symbol.iterator.js` files, and files under `built-ins/Array/from`, `built-ins/TypedArray*`,
`language/statements/for-of`, `language/expressions/{array,call}` that spell `Symbol.iterator`), base main `7dee6b000`
(2026-12-17, `/home/user/wt-base`, `prepared-census.mts --harness real`): see Result.

## Implementation Plan

- **Catalog** (`native-realm-catalog.ts`): the key kind `Symbol.iterator`; `DEFAULT_ITERATORS`, the owners of a default
  iterator with the function their own `@@iterator` holds (Array.prototype → `%Array.prototype.values%`,
  %TypedArray.prototype% → `%TypedArray.prototype.values%`, %IteratorPrototype% → the new native row
  `%IteratorPrototype[@@iterator]%`); `withSpecies` becomes `withSymbolKeys`, which appends both kinds of symbol-keyed
  property (one `symbolKeyed` helper); the new selector appended at the end of `NATIVE_INTRINSIC_SELECTORS`.
- **Seeding** (`native-realm-families.ts`): `SEEDED_SYMBOLS` seeds `@@iterator` beside `@@species`.
- **Held-ness** (`native-realm-requirements.ts`): `heldSpeciesGetters` becomes `heldSymbolKeyedValues` over one table
  (`SYMBOL_KEYED_VALUES`): a default iterator is held with its owner wherever the program reads @@iterator, exactly as a
  species getter is where it reads @@species. So `unheldSymbolKeyOwners` (`dynamic-symbol.ts`) drops Array.prototype
  and %IteratorPrototype% from the @@iterator owners: every walk for the key finds the property. A one-member family
  holds `%IteratorPrototype[@@iterator]%` where the IR names it.
- **GetIterator** (`dynamic-for-of.ts`, `iteratorMethodOf`): the key-path test "reaches Array.prototype / %TypedArray.prototype%"
  no longer stands for the default iterator (the owner now holds the key). Instead the method Get answers, and one
  identity ladder (`identityTest`, `builtinMethodChain`) runs a default iterator in place: Array.prototype's `values`
  and, on a TypedArray, %TypedArray%.prototype's walk the indices while %ArrayIteratorPrototype%.next is the realm's
  (`pristineNext`, only where the program holds array iterators), %IteratorPrototype%'s answers the object itself;
  any other method is called. The TypedArray brand arm and the `settled` parameter of `wellKnownSymbolGet` go away.
- **Protocol** (`dynamic-iterator-protocol.ts`): `protocolCall` runs the built-ins of `inPlaceMethods` in place —
  %GeneratorPrototype%'s as before and %ArrayIteratorPrototype%.next — through the same identity ladder; `InPlaceCall`
  (`builtin-method-algorithms.ts`) is the call shape both algorithms take. `closeDefaultIterator` reads `return` on
  %ArrayIteratorPrototype%'s chain where the program holds array iterators (#8114 let it reach that prototype).
- **Gating** (`source-plain-objects.ts`): the array-iterator family is also held where the source spells
  `Symbol.iterator` and holds arrays or TypedArrays, which then read `values` as a value (the caller's rung for
  `a[Symbol.iterator]()`); `iteratesByProtocol` counts the family. %ArrayIteratorPrototype% is held whole, so its keys
  no longer make a miss of `next` uncertain (`builtin-prototype-keys.ts`): `"next" in o` keeps its base answer.
- **Rung**: `%IteratorPrototype[@@iterator]%` called through a value answers its `this` (`dynamic-prototype-methods.ts`).
- **Module move**: `iteratedLength` and `elementAt` move from `dynamic-for-of.ts` to `dynamic-array-like.ts` (beside
  `lengthOfArrayLike`, `arrayLength`, `indexKey`), so the protocol can call `arrayIteratorNext` without an import cycle.
- **Acceptance.** Correctness: `tests/issue-8119-ir-iterator-at-iterator.test.ts` (Node agreement, including a replaced
  `Array.prototype[@@iterator]` and a replaced `%ArrayIteratorPrototype%.next`); family census with no pass → not-pass;
  the ES5 guard with no pass → not-pass. Code quality: one table for the symbol-keyed held values, one identity ladder
  for the default iterators and one for the in-place protocol methods, no new module, no import-cycle growth.

## Result

Census (`prepared-census.mts --harness real`), base main `7dee6b000` (`/home/user/wt-base`) vs this branch, 2026-12-17.
Rows that timed out or lost their child under load (60-s default, a box at load 12-20) were re-run with `--jobs 1`
and a 300-400 s timeout on both sides:

| set | base pass | branch pass | pass → not-pass |
|---|---|---|---|
| family (294 files above) | 122 | 169 | 0 |
| ES5 sample (`/home/user/lanes/s5.txt`, 1,200; base `/home/user/lanes/w8/s5-base.jsonl`) | 983 | 989 | 0 |

The 47 new passes: `built-ins/ArrayIteratorPrototype/next` 22, `Array/prototype/{Symbol.iterator,keys,entries,values}` 8,
`TypedArray/prototype/*` 7, `Iterator/prototype/Symbol.iterator` 3, `TypedArrayConstructors/from` 3, for-of 2, and
both arguments-object `Symbol.iterator.js` files. (The six ES5 "wins" are base rows that lost their child under load.)

What remains in the family, by first blocker:

| n | blocker |
|---|---|
| 18 | `Function(…)` in the resizable-buffer harness |
| 15 | for-of with a `var` head in module-init (front end) |
| 14 | %IteratorPrototype% is identity-only (its iterator helpers are unmodelled): a for-in or own-key walk over %ArrayIteratorPrototype% (`verifyProperty`'s `isEnumerable`) reaches it and the kernel aborts |
| 21 | a thrown exception: BigInt TypedArrays (no BigInt64Array) and detached buffers (the realm has no detach) |
| 8 | `yield` in for-of destructuring tests (front end) |
| 12 | dynamic-value conversions in PropertyAssignment |

### Adversarial review fixes

- The length a default iterator's walk reads follows the iterated object's brand, not the method that created it
  (§23.1.5.2.1): `byIndexedFamily` (`dynamic-array-like.ts`) picks a TypedArray's own length for a branded object, and
  both `arrayIteratorNext` and GetIterator's arm for `%Array.prototype.values%` ask it (a TypedArray whose @@iterator
  is Array.prototype's `values` iterated its redefined `length`).
- Where %ArrayIteratorPrototype%.next is not the realm's, GetIterator of a default iterator no longer calls
  `values` through the realm's caller (which holds it only where the source spells `Symbol.iterator`, else an
  unnamed trap): it runs CreateArrayIterator in place (`createArrayIterator`, shared with `arrayIteratorMethod`) and
  steps the new iterator by the protocol.
- `iterationByMethod` (`dynamic-for-of.ts`) is the identity ladder of the default iterators, lifted out of
  `iteratorMethodOf`; `pristineNext` uses `builtinMethodChain`; `holdsIteratorPrototype` (`dynamic-value-kinds.ts`)
  replaces the predicate written twice; `WHOLE_INTRINSICS` (`builtin-prototype-keys.ts`) names %ArrayIteratorPrototype%
  instead of an empty family row; `closeDefaultIterator` finds its root in `DEFAULT_ITERATOR_ROOTS`.

Tests: `tests/issue-8119-ir-iterator-at-iterator.test.ts` (six Node-agreement cases: a TypedArray whose @@iterator is
Array.prototype's `values`, and a replaced %ArrayIteratorPrototype%.next in a program that never spells
`Symbol.iterator`, besides the held properties and their
identities, for-of and Array.from over array iterator objects and over a program iterator that returns one, a replaced
`Array.prototype[@@iterator]` and `%ArrayIteratorPrototype%.next`, and a certain miss of `"next" in o`);
`tests/issue-3518-native-realm-requirements.test.ts` (the new native row); `tests/issue-8083-prepared-array-from.test.ts`
drops its pinned refusal of `Array.from` over an object whose @@iterator returns an array iterator, now answered.
`tests/issue-8114-*`, `8109-*`, `8097-*`, `8038-*` pass unchanged.
