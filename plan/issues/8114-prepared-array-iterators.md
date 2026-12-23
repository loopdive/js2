---
id: 8114
title: "Prepared IR path: array iterator objects (Array.prototype / %TypedArray%.prototype keys, values, entries and %ArrayIteratorPrototype%)"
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
related: [8038, 8097, 8109, 8070, 8100, 7933]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-17 (#8114): +44 lines. %ArrayIteratorPrototype%'s rows (`arrayIteratorRows`) beside `generatorRows`, whose
  # row helper is hoisted for both (`iteratorObject`), the brand bit, the kinds and the contract list, the native
  # members and two appended selectors. Splitting the catalog's family rows into their own modules is #7976.
  - src/backend/wasmgc/resources/native-source-objects.ts
  # 2026-12-17 (#8114): +9 lines. The import and spread of ARRAY_ITERATOR_STORAGE_ROWS and the dependency interface,
  # as the generators' (the rows themselves live beside their carrier, `native-realm-array-iterators.ts`).
---

# #8114 — array iterator objects on the Prepared path

## Problem

On the standalone Prepared path (`TEST262_COMPILER_PATH=ir`) the realm has no array iterator: `Array.prototype.keys`,
`values` and `entries` are function objects without an algorithm (a call is "call through a value of a built-in the
realm cannot call"), %TypedArray%.prototype's abort after ValidateTypedArray, and no program reaches
%ArrayIteratorPrototype%. The for-of and Array.from lowerings walk an array's indices in its place
(`dynamic-for-of.ts`), so only a program that holds an iterator object needs one.

Census of the family (124 files: `built-ins/ArrayIteratorPrototype/**`, `built-ins/Array/prototype/{values,keys,entries,Symbol.iterator}/`,
`built-ins/TypedArray/prototype/{values,keys,entries,Symbol.iterator}/**`), base main `16a125da4` (2026-12-17,
`/home/user/wt-base`, `--harness real`): 32 pass. Buckets of the rest:

| n | refusal |
|---|---|
| 20 | call through a value of a built-in the realm cannot call (`keys`/`values`/`entries` called) |
| 17 | the realm does not hold `%Array.prototype%[Symbol.iterator]` |
| 14 | `Function(…)` (dynamic code; the resizable-buffer harness) |
| 10 | a Symbol.iterator key reaches an unmodelled builtin object (`%TypedArray.prototype%[@@iterator]`) |
| 4 | `%TypedArray%.prototype.{keys,entries}` on a TypedArray |
| 19 | other (BigInt literals, detached buffers, timeouts) |

## Implementation Plan

Slice 1 (this issue): array iterator objects created by `keys`, `values` and `entries`, and their `next`. The
`@@iterator` properties (`Array.prototype[@@iterator]`, `%TypedArray%.prototype[@@iterator]`, an arguments object's)
and a for-of over an array iterator object are the next slice (below).

- **The array iterator is a realm object** (`$RealmArrayIterator`, a final subtype of the ordinary object, in the
  shape of #8038's `$RealmGenerator`): `[[IteratedObject]]` (`null` once exhausted), `[[ArrayIteratorNextIndex]]`
  (`f64`), `[[ArrayIterationKind]]` (the kind's selector), brand `REALM_BRAND.arrayIterator`, [[Prototype]]
  %ArrayIteratorPrototype%.
  - `src/runtime/wasmgc/values/realm-array-iterator-bodies.ts`: create, a field read, advance (sibling of
    `realm-generator-bodies.ts`).
  - `src/backend/wasmgc/resources/native-realm-array-iterators.ts`: the carrier and `ARRAY_ITERATOR_STORAGE_ROWS`
    (sibling of `native-realm-generators.ts`), wired in `native-realm.ts`, `native-builtin-functions.ts` and
    `native-source-objects.ts` as the generators are.
- **Catalog:** %ArrayIteratorPrototype% (`next`, `@@toStringTag` "Array Iterator"; [[Prototype]] %IteratorPrototype%)
  in `generatorRows`' shape, sharing its row helper (`iteratorObject`); `ARRAY_ITERATION_KINDS` (`keys`, `values`,
  `entries`) are Array.prototype's native algorithms; selectors appended at the end of `NATIVE_INTRINSIC_SELECTORS`.
- **Held-ness (gated):** the realm holds the family by its contracts (`ARRAY_ITERATOR_CONTRACTS`); the legalization
  holds `arrayIterator` where an array or TypedArray program reads `keys`/`values`/`entries` off anything but the
  global `Object` (`source-plain-objects.ts`; `Object.keys` creates no array iterator). %ArrayIteratorPrototype% is a gated intrinsic and %IteratorPrototype% is gated by
  either iterator family (`GATED_INTRINSICS` now maps an id to its families), so a miss on `next` stays certain in
  every other program.
- **The algorithms:** `src/ir/program/dynamic-array-iterators.ts`. `arrayIteratorMethod(kind, elementsOf)` is one
  arm for both prototypes: the receiver step of `ElementsOf` (ToObject, or ValidateTypedArray), then CreateArrayIterator.
  `arrayIteratorNext`: RequireInternalSlot (`requireReceiverBrand`), then the length (`iteratedLength` by the
  TypedArray brand), and the kind's result (`elementAt`, `createDataElement`), answered by `iterResult`
  (CreateIterResultObject, now exported from `dynamic-generators.ts`). Rungs beside their siblings:
  `ARRAY_ALGORITHMS`, the TypedArray `ALGORITHMS`, and `next` under the family in `heldBuiltinRungs`.
- **Shared object header:** `nativeObjectHeader` (`ordinary-object-storage-bodies.ts`) builds the ordinary fields of a
  native subtype's `struct.new` (the cast [[Prototype]] and empty branded storage) for the array iterator's create and
  for the buffer, collection, date and promise bodies that repeated it.
- **Tag:** `dynamic-object-tag.ts` answers `[object Array Iterator]` beside `[object Generator]` (one list).
- **Refused by name:** `Array.prototype.{keys,values,entries}` of a String or String object aborts (the realm reads no
  String object's indices through [[Get]]).
- **Acceptance.** Correctness: `tests/issue-8114-ir-array-iterators.test.ts` (Node agreement); family census with no
  pass → not-pass; the ES5 guard with no pass → not-pass. Code quality: one parameterised method arm for six methods,
  no copy of the receiver step, the length or the index read; the carrier and its rows in their siblings' shape.

## Next slice

`@@iterator` as held properties (`%Array.prototype.values%` under `Array.prototype[@@iterator]` and
`%TypedArray%.prototype[@@iterator]`, an arguments object's), `%IteratorPrototype%[@@iterator]`, and a for-of /
spread / Array.from over an array iterator object (a brand arm in `iteratorMethodOf`, running a pristine `next` in
place as `protocolCall` runs a generator's). That needs the walk over indices to check that
%ArrayIteratorPrototype%.next is pristine once the program can reach it. Then %TypedArray%.prototype
reduce/reduceRight/lastIndexOf/set/copyWithin over the Array algorithms (`typedArrayElements`).

## Result

Census (`prepared-census.mts --harness real`), base main `16a125da4` (`/home/user/wt-base`) vs this branch, 2026-12-17;
rows that timed out or lost their child under load were re-run with `--jobs 1`:

| set | base pass | branch pass | pass → not-pass |
|---|---|---|---|
| family (124 files above) | 32 | 42 | 0 |
| ES5 sample (`/home/user/lanes/s5.txt`, 1,200; base `/home/user/lanes/w7/s5-base.jsonl`) | 988 | 989 | 0 |

The ten new passes are `Array.prototype.{keys,values,entries}` and `%TypedArray%.prototype.{keys,values,entries}`
files that call the method and step the iterator. What remains in the family: `@@iterator` (35, the next slice),
`Function(…)` in the resizable-buffer harness (18), `next` called through a value of an arguments object's
`@@iterator` (8), detached-buffer files (the realm has no detach, 8), BigInt literals and other front-end gaps.

`next` follows ES2015's algorithm (§22.1.5.2.1): the index advances before the element's Get (a Get that throws leaves
the next step at the next index; the current closure-based algorithm would complete the iterator), and an exhausted
iterator clears its object and reads no length again (V8 re-reads an array-like's: 3 length reads where the lowering
makes 2). Those two cases are pinned to expected values instead of Node's; no test262 file observes either.

Tests: `tests/issue-8114-ir-array-iterators.test.ts` (six Node-agreement and abort cases),
`tests/issue-3518-native-realm-requirements.test.ts` (the new native rows).

## Review fixes (2026-12-17)

A fresh-context adversarial review (verdict FIX-FIRST) found one major and five minor issues; all are fixed:

| finding | resolution |
|---|---|
| the family switched on for any member named `keys`/`values`/`entries`, so `Object.keys` made `"next" in o` abort | `source-plain-objects.ts` ignores a read off the unchanged global `Object`; pinned in the test file |
| `next` followed V8 for a throwing Get but the spec for exhaustion | one rule, ES2015 §22.1.5.2.1, stated in the module; both cases pinned to expected values |
| `iteratorObject` sat between `generatorRows`' doc comment and `generatorRows` | moved above it |
| `lengthOf` repeated `branded` | `branded` takes the result type (default the carrier) |
| `"next"` repeated | `ARRAY_ITERATOR_METHODS` beside `ARRAY_ITERATION_KINDS` |
| the create prefix repeated in five body files | `nativeObjectHeader` (above); gc and Prepared output unchanged |

After the fixes: family census 32 → 42 (0 pass → not-pass), ES5 sample 988 → 989 with 0 pass → not-pass (full
1,200 files, `/home/user/lanes/w7/s5-8114.jsonl` against `s5-base.jsonl`, main `16a125da4`), and
`scripts/prepared-byte-identity.mts` gives identical bytes for all 805 proving programs on base and branch.
