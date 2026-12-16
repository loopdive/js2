---
id: 8070
title: "Prepared IR path: %TypedArray.prototype%'s methods as realm functions, and Array.prototype.slice"
status: done
assignee: ttraenkler/claude
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7978, 7932, 7354]
loc-budget-allow:
  # 2026-12-16 (#8070): the catalog's own rows grow by 8 lines: %TypedArray.prototype%'s method rows (the bufferRows
  # call), its NATIVE_MEMBERS entry, `slice` in the Array list and two imports. The family's names and lengths live in
  # realm-buffer-family.ts; what remains are rows of the catalog itself, which cannot move out of it.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8070 — %TypedArray.prototype%'s methods and Array.prototype.slice on the Prepared path

## Problem

After #7978 every %TypedArray.prototype% method was a key without a value: any read of `fill`, `indexOf`, `join`, …
aborted at run time ("native-realm:…:builtins:unmodelled:%TypedArray.prototype%"). The harness function
`testWithTypedArrayConstructors` copies its factory list with `Array.prototype.slice`, which the realm held as a
function it could not call ("call through a value of a built-in the realm cannot call").

Measured on main 0af7bfaa (2026-12-16), census `scripts/ir-census/prepared-census.mts --harness real` of every third
ES2015 file under `built-ins/TypedArray/prototype/` and `built-ins/TypedArrayConstructors/` (321 files,
`.tmp/subset.txt`): see Result for the buckets. The two directories hold 962 ES2015 files, 646 of them under
`TypedArray/prototype/`; 492 of the 962 do not call the harness's `makeCtorArg` (which needs `Array.from`). About eight
files per method are the identity tests (`length`, `name`, `prop-desc`, `invoked-as-func`, `invoked-as-method`, `this-is-not-object`,
`this-is-not-typedarray-instance`, `not-a-constructor`), which need the method to be a function value whose call
validates its receiver.

## Implementation Plan

- **Catalog** (`realm-buffer-family.ts`, `native-realm-catalog.ts`): `TYPED_ARRAY_METHOD_LENGTHS` is the one table of
  the methods and their `length`; `bufferRows("TypedArray", …)` gets them as method rows (requires
  `ValidateTypedArray`), and `NATIVE_MEMBERS` marks them native. `toString` (%Array.prototype.toString% itself) stays a
  key. The rows join `TYPED_ARRAY_ROW_IDS`; the TypedArray family holds its base whole and the methods as the program
  reads them (`pinDataMethods`, as the Math statics). `slice` joins `NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`.
- **Contract** `js.object.typed-array-count(typedArray) -> Number`: [[ArrayLength]] (`elementCount`, the length
  getter's own step), beside the other TypedArray contracts.
- **Shared algorithms** (`dynamic-array-like.ts`): `Elements` / `ElementsOf` name what an Array.prototype algorithm
  asks of its receiver — the receiver step (ToObject or ValidateTypedArray) and its length (LengthOfArrayLike or
  [[ArrayLength]]). `arrayIndexOf`, `arrayJoin` and `arrayCallback` (forEach, every, filter) take one; Array.prototype
  passes `arrayLikeElements`, %TypedArray.prototype% `typedArrayElements`. No algorithm is copied per family.
- **Relative indices** (`dynamic-number-steps.ts`): `relativeIndex` / `relativeEnd` (ToIntegerOrInfinity counted from
  the end, clamped); indexOf's private `startIndex` becomes `relativeIndex`. String.prototype's `relative`
  (`string-positions.ts`) stays a separate step on purpose: it works on i32 positions, as a string's length fits an
  i32, while an array-like's length is a Number up to 2^53 - 1, so the two cannot share one representation.
- **%TypedArray.prototype%** (`dynamic-typed-array-methods.ts`, new, beside `dynamic-typed-array.ts`):
  ValidateTypedArray (`requireReceiverBrand` in `dynamic-builtin-methods.ts`, the receiver check DataView, the keyed
  collections and generators now share), then `every`,
  `forEach`, `indexOf`, `join` (the shared algorithms) or `fill` (ToNumber once, relative start and end,
  `typed-array-set`); every other method is the run-time abort `%TypedArray%.prototype.<name> on a TypedArray` after
  the validation. One rung per method in `heldBuiltinRungs`, where the realm holds the TypedArray family.
- **Array.prototype.slice** (`dynamic-array-slice.ts`, new, beside concat): relative start and end,
  ArraySpeciesCreate of the distance (`arraySpeciesCreate`, whose length is now a parameter), each present element
  defined at its offset (`copyPresent` in `dynamic-array-like.ts`, concat's copy step too), `length` Set.
- **Presence of a method's name** (`builtin-prototype-keys.ts`): %TypedArray.prototype% joins the gated intrinsics
  under the `typedArray` family, as the keyed collections' prototypes are gated, so `"set" in {}` in a program without
  a TypedArray stays a certain miss instead of the abort for an unpopulated realm property (found after the review:
  `tests/issue-7933-prepared-keyed-collections.test.ts` aborted on this branch).
- **Not yet checked: detached and out-of-bounds TypedArrays.** ValidateTypedArray and `typed-array-count` test only
  the brand and read the window, because the realm has no detach and no resizable buffer. When either lands, the
  receiver check (`requireReceiverBrand`) must add IsTypedArrayOutOfBounds and `typed-array-count` must answer 0 for
  an out-of-bounds view.

Acceptance:

- Correctness: `tests/issue-8070-prepared-typed-array-methods.test.ts` agrees with Node on the function values and
  their TypeErrors for every kind of wrong receiver, on indexOf / join / forEach / every / fill (including a
  redefined own `length`, which [[ArrayLength]] ignores) and on Array.prototype.slice over Arrays, holes, array-likes
  and a TypedArray; an unmodelled method aborts by name.
- No ES5 pass is lost (the 1,200-file sample); no pass lost on the subset.
- Code quality: one algorithm per method for both families (the `Elements` seam), one relative-index step, one
  table of method lengths, new modules beside their siblings.

## Result

Measured 2026-12-16, census `scripts/ir-census/prepared-census.mts --harness real --jobs 1`, on a loaded shared box.
Base = clean main 0af7bfaa (`/home/user/wt-base`); branch = this change on the same main. ES5 base = the sample's
census on main a68dffe5 (`/home/user/lanes/s5-main.fixed.jsonl`).

| Set | Files | Base pass | Branch pass | Pass → not pass |
| --- | --- | --- | --- | --- |
| ES2015 `built-ins/TypedArray/prototype/**`, every 3rd | 216 | 6 | 61 | 0 |
| ES2015 `built-ins/TypedArrayConstructors/**`, every 3rd | 105 | 51 | 51 | 0 |
| ES5 sample `/home/user/lanes/s5.txt`, whole | 1,200 | 978 | 988 | 0 |

The ten ES5 gains are eval / global-object files: main's commits between a68dffe5 and 0af7bfaa, not this change.

What blocks the subset's other files (branch run, 209 not passing): `Array.from` (24, the harness's `makeArray` behind
`makeCtorArg`), the constructors' unmodelled `from` / `of` keys (≈26), the run-time abort of a method without an
algorithm yet (`set` 14, `map` 12, `filter` 10, `slice` 10, `subarray` 10, `copyWithin` 9, `lastIndexOf` 6,
`reduceRight` 6, `findIndex` 5, …), %TypedArray.prototype%'s remaining keys (`@@iterator`, `@@toStringTag`,
`toString`: 18), the TypedArray internal methods #7978 refuses (14), and a getter called through a value (7: the
buffer family's getters have no call rung).

Next slices: (1) `Array.from` over an Array and an array-like with a mapper (most of the method files call the
harness's `makeCtorArg`); (2) TypedArraySpeciesCreate (the realm constructors' identity, `constructor` read) for
`slice`, `subarray`, `map`, `filter`; (3) `set`, `copyWithin`, `lastIndexOf`, `reduce`/`reduceRight`, `find*`, `some`
over the same `Elements` seam; (4) call rungs for the buffer family's getters.

Test: `tests/issue-8070-prepared-typed-array-methods.test.ts`.
