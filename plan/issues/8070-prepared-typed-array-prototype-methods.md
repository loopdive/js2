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
`.tmp/subset.txt`): see Result for the buckets. Of the 646 ES2015 files under `TypedArray/prototype/`, 492 of 962 in
the two directories do not call the harness's `makeCtorArg` (which needs `Array.from`); about eight per method are the
identity tests (`length`, `name`, `prop-desc`, `invoked-as-func`, `invoked-as-method`, `this-is-not-object`,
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
  the end, clamped); indexOf's private `startIndex` becomes `relativeIndex`.
- **%TypedArray.prototype%** (`dynamic-typed-array-methods.ts`, new, beside `dynamic-typed-array.ts`):
  ValidateTypedArray (`requireBrand` from `dynamic-buffer.ts`, DataView's RequireInternalSlot), then `every`,
  `forEach`, `indexOf`, `join` (the shared algorithms) or `fill` (ToNumber once, relative start and end,
  `typed-array-set`); every other method is the run-time abort `%TypedArray%.prototype.<name> on a TypedArray` after
  the validation. One rung per method in `heldBuiltinRungs`, where the realm holds the TypedArray family.
- **Array.prototype.slice** (`dynamic-array-slice.ts`, new, beside concat): relative start and end,
  ArraySpeciesCreate of the distance (`arraySpeciesCreate`, whose length is now a parameter), each present element
  defined at its offset, `length` Set.

Acceptance:

- Correctness: `tests/issue-8070-prepared-typed-array-methods.test.ts` agrees with Node on the function values and
  their TypeErrors for every kind of wrong receiver, on indexOf / join / forEach / every / fill (including a
  redefined own `length`, which [[ArrayLength]] ignores) and on Array.prototype.slice over Arrays, holes, array-likes
  and a TypedArray; an unmodelled method aborts by name.
- No ES5 pass is lost (the 1,200-file sample); no pass lost on the subset.
- Code quality: one algorithm per method for both families (the `Elements` seam), one relative-index step, one
  table of method lengths, new modules beside their siblings.

## Result

(see below)

Test: `tests/issue-8070-prepared-typed-array-methods.test.ts`.
