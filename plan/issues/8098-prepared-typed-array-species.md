---
id: 8098
title: "Prepared IR path: %TypedArray%.from/of, TypedArraySpeciesCreate (map, filter, slice, subarray), some/find/findIndex"
status: done
assignee: ttraenkler/claude
created: 2026-12-16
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
related: [8070, 8083, 7978, 7354]
depends_on: [8070, 8083]
loc-budget-allow:
  # 2026-12-16 (#8098): the catalog's own rows grow by 12 lines: %TypedArray%'s `from` and `of` (their method rows,
  # identity keys and NATIVE_MEMBERS entry) and the nine TypedArray constructors written as complete rows instead of
  # identity-only ones, so a key they lack is read on %TypedArray%. The names and lengths live in
  # realm-buffer-family.ts; what remains are rows of the catalog itself.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8098 — %TypedArray%.from / of and the species-creating %TypedArray.prototype% methods on the Prepared path

## Problem

After #8070 every %TypedArray.prototype% method is a realm function that validates its receiver, but `map`, `filter`,
`slice`, `subarray`, `some`, `find`, `findIndex` (and `set`, `copyWithin`, `lastIndexOf`, `reduce*`, `reverse`) end at
the run-time abort "%TypedArray%.prototype.<name> on a TypedArray". %TypedArray%'s statics `from` and `of` were not
modelled: `Int8Array.from` was the compile refusal "Int8Array.from is not reachable on this path yet", and a read of
`from` on a TypedArray constructor reached through a value aborted in the kernel (the nine constructors were
identity-only rows, so a key they lack could not be read on %TypedArray%).

## Implementation Plan

Measured base: census `scripts/ir-census/prepared-census.mts --harness real` on main 44b62993 (2026-12-16) of every
8th ES2015 file under `built-ins/TypedArray/**` and `built-ins/TypedArrayConstructors/**` without the BigInt
directories (`.tmp/sub8.txt`, 125 files). See Result.

- **Contracts** (`realm-buffer-family.ts`, `ordinary-object-callables.ts`, `manifest.ts`, bodies in
  `realm-typed-array-bodies.ts`): `js.object.typed-array-element` (its element type, as `create-typed-array` takes
  it), `js.object.typed-array-buffer` ([[ViewedArrayBuffer]]) and `js.object.typed-array-byte-offset(ta, index)` (the
  byte offset of the element at `index`). Slot reads only, beside `typed-array-count`.
- **Catalog**: `TYPED_ARRAY_STATIC_LENGTHS` (from 1, of 0) beside `TYPED_ARRAY_METHOD_LENGTHS`; %TypedArray%'s row holds
  them (native members, method rows, identity keys); `TYPED_ARRAY_ROW_IDS` includes them and the requirements pin them
  as read, as the prototype's methods. The nine constructors are complete rows (length, name, prototype,
  BYTES_PER_ELEMENT are all their own keys), so `TA.from` walks to %TypedArray%.
- **Shared TypedArray steps** (`dynamic-typed-array-elements.ts`, new, below the constructor, the statics and the
  methods so that no module cycle forms through `dynamic-for-of.ts`): `fromBuffer` (moved), `realmElementOf` (the
  element type of a realm constructor value, the test `constructTypedArrayThroughValue` had inline) and
  `setTypedArrayElement` (ToNumber then the write: the constructor's copy, the element [[Set]] and every new method use
  it).
- **TypedArrayCreate / TypedArraySpeciesCreate** (`dynamic-typed-array-species.ts`, new, beside
  `dynamic-array-species.ts`): a realm constructor allocates by element type; %TypedArray% is its [[Construct]]'s
  TypeError; any other constructor is constructed (`constructOr`) and its result validated (brand, length).
  SpeciesConstructor reads `constructor` once: `undefined` is the exemplar's own type, a realm constructor its own,
  %TypedArray% the TypeError (one `unlessAbstract` for both operations), any other built-in function the named abort
  (`unlessBuiltin`: the realm models no @@species, and %Array%, %Map%, %Promise%, … answer themselves, whose
  construction is the TypeError), any other object the default unless the program can name `Symbol`, where its own
  @@species is the named abort (`unlessSymbolProtocol`, as ArraySpeciesCreate). The allocation of a length is one
  `allocated` Creation (`dynamic-typed-array-elements.ts`) for the constructor, the copies and TypedArrayCreate.
- **from / of** (`dynamic-typed-array-from.ts`, new, beside `dynamic-array-from.ts`): IsConstructor of `this` before
  the source is read (`whereConstructor`, `dynamic-function-operations.ts`: the realm's IsConstructor bit, shared with
  Reflect.construct's newTarget test, and `constructValue`, `new`'s steps, for TypedArrayCreate); reuse Array.from's steps, which
  this change exports instead of copying: `mapperOf` (mapfn validation and call, was inline in `arrayFrom`) and
  `iterableOrArrayLike` (GetMethod(@@iterator) by kind, was `fromItems`); `listOf` (IterableToList, the constructor's)
  and `callArguments` (`dynamic-index-loop.ts`: the argument count and visit Array.of had inline). Get of an index is
  `getIndex` (`dynamic-array-like.ts`, beside `indexKey`).
- **Methods** (`dynamic-typed-array-copies.ts`, new): `map` and `filter` as `Iteration`s of the shared callback method
  (`callbackMethod`, `dynamic-array-callback.ts`), filter over Array.prototype.filter's own selection (`selectInto`,
  extracted) into a list before TypedArraySpeciesCreate; `slice` and `subarray` over `relativeRange`
  (`dynamic-number-steps.ts`, extracted from Array.prototype.slice, which now uses it). `some`, `find`, `findIndex` are
  Array.prototype's algorithms (new `Iteration`s in `dynamic-array-callback.ts`, every and some share one search),
  taken by %TypedArray.prototype% over `typedArrayElements`.

Acceptance:

- Correctness: `tests/issue-8098-prepared-typed-array-species.test.ts` agrees with Node on from/of (each kind of
  `this`, mapfn, iterable and array-like sources, a custom constructor), on map/filter/slice/subarray with a changed
  `constructor` (another TypedArray, `undefined`, a non-object, %TypedArray%, a misaligned view) and on some/find/
  findIndex; a program @@species aborts by name.
- No ES5 pass lost (the 1,200-file sample); no pass lost on the subset.
- Code quality: no second copy of the mapper, the source-kind dispatch, the realm-constructor test, the element write
  or the relative range; new modules beside their siblings; no new import cycle.

## Result

Measured 2026-12-17, census `scripts/ir-census/prepared-census.mts --harness real --jobs 3 --timeout-s 240`, after
merging main f8bd650f (which carries #8097's iterator protocol and #8096's Promise.any). Base = clean main f8bd650f
(`/home/user/wt-base-tas2`); branch = this change merged with it. ES5 base = the sample's census on main a68dffe5
(`/home/user/lanes/s5-main.fixed.jsonl`). One subset file ended in a worker crash ("child exited", the box ran out of
memory); it fails on base too.

| Set | Files | Base pass | Branch pass | Pass → not pass |
| --- | --- | --- | --- | --- |
| ES2015 `built-ins/TypedArray/**` + `built-ins/TypedArrayConstructors/**` (no BigInt), every 8th | 125 | 45 | 53 | 0 |
| ES5 sample `/home/user/lanes/s5.txt`, first 300 lines | 300 | 240 | 242 | 0 |

The first run (2026-12-16, base 44b62993, before the merge) measured the subset 42 → 52 and the whole 1,200-file ES5
sample 978 → 988 with 0 pass → not pass. The subset's gains: `from` / `of` (custom constructor, mapfn `this`,
zero-length, a constructor making no TypedArray, `invoked-as-func`, `from/length`) and the constructors' own `length` /
`name` files, which the complete constructor rows answer. Since the merge %TypedArray%.from lists a program iterator
(#8097's protocol, `listOf` over a `ValueLoop`) before it creates its result.

What blocks the subset's other files (branch run, 72 not passing):

- 19: `the realm does not hold %Array.prototype%[Symbol.iterator]`, read by the harness's `makeIterable` argument
  factory (`testWithTypedArrayConstructors` runs every test body once per factory). Most method files that now have an
  algorithm (map, filter, slice, subarray, some, find, findIndex, from, of) stop here.
- 5: a program @@species (`speciesctor-get-species-custom-ctor*`), the named abort.
- Methods without an algorithm yet: `set` 5, `copyWithin` 4, `lastIndexOf` 2, `reduce` 2, `reduceRight` 2, `sort` 2,
  `toLocaleString` 2, `includes` 1.
- %TypedArray.prototype%'s remaining keys (`@@iterator`, `@@toStringTag`, `toString`): 7; internal methods #7978
  refuses: 2; others (Reflect, class extends, the global object): 1-2 each.

Refused by name: a built-in function other than the TypedArray constructors as the species constructor
(`TypedArraySpeciesCreate with a built-in constructor`; Node answers a TypeError for %Array%, %Map%, %Promise%,
%RegExp%, %ArrayBuffer%; no test262 file of the four methods sets one), a program @@species, and IsConstructor of a
bound `this` of `from` / `of`.

Out of scope: Array.prototype's `some`, `find` and `findIndex`. This change writes their algorithms (shared with
%TypedArray.prototype%) but registers them for TypedArrays only; registering them for Array adds catalog rows and
rungs to every program that holds the Array family, so it is its own change with its own ES5 guard:
[#8100](8100-prepared-array-some-find-findindex.md).

Next slices: (1) `set`, `copyWithin`, `lastIndexOf`, `reduce` / `reduceRight`, `reverse`, `includes` over the same
`Elements` seam (Array.prototype's own algorithms where the specification shares them); (2) %Array.prototype%
[@@iterator] as a value, then re-measure: most method files then run.

Test: `tests/issue-8098-prepared-typed-array-species.test.ts`.
