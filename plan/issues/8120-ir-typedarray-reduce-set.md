---
id: 8120
title: "Prepared IR path: %TypedArray.prototype% reduce, reduceRight, lastIndexOf, set and copyWithin"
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
related: [8070, 8098, 8212, 7978, 7354]
depends_on: [8070, 8098]
---

# #8120 — %TypedArray.prototype% reduce, reduceRight, lastIndexOf, set and copyWithin on the Prepared path

## Problem

After #8070 and #8098 every %TypedArray.prototype% method is a realm function that validates its receiver, but
`reduce`, `reduceRight`, `lastIndexOf`, `set` and `copyWithin` (and `includes`, `reverse`, `sort`, `toLocaleString`,
`at`, `findLast*`, `toReversed`, `toSorted`, `with`) still end at the run-time abort
"%TypedArray%.prototype.<name> on a TypedArray".

## Implementation Plan

Measured base: census `scripts/ir-census/prepared-census.mts --harness real --jobs 1 --timeout-s 240` on main
7dee6b000 (2026-12-17, `/home/user/wt-base`) of every 3rd file of a 299-file list (`.tmp/sub3.txt`, 100 files): the
ES2015 files of `built-ins/TypedArray/prototype/{set,copyWithin,reduce,reduceRight,lastIndexOf,reverse,sort,
toLocaleString,includes}/` plus 70 of `built-ins/TypedArrayConstructors/`. See Result for the refusal buckets.

- **reduce / reduceRight / lastIndexOf** (`dynamic-typed-array-methods.ts`): the specification defines them as
  Array.prototype's with [[ArrayLength]] for the length, so they are Array.prototype's own algorithms
  (`arrayReduce`, `arrayLastIndexOf`, #8212 / #8100) over `typedArrayElements`, as every/forEach/indexOf already are.
  No new code beyond the table rows.
- **Range copies** (`dynamic-typed-array-elements.ts`): `copyElements` (Get then Set of each element of a range onto a
  TypedArray, from a target index) moves here from `dynamic-typed-array-copies.ts`, gaining the target index, and
  replaces the constructor's own copy loop (`fromArrayLike` in `dynamic-typed-array.ts`, which had a second copy of it
  as `eachIndex`). `copyThroughClone` copies a TypedArray range through a new TypedArray of its element type: the
  clone SetTypedArrayFromTypedArray takes of a source on the receiver's buffer, and copyWithin's overlapping move. No
  program code runs between the two copies, so one clone serves both, every time. Where source and target have one
  element type (always for copyWithin) the clone and both copies are of Uint8 views of the two ranges, so each
  element's bit pattern is kept (a NaN's payload; the spec's byte copy).
- **set / copyWithin** (`dynamic-typed-array-set.ts`, new, beside `dynamic-typed-array-copies.ts`): set converts the
  offset (RangeError where negative), then a TypedArray source (brand test) is copied through the clone after its
  RangeError, any other value after ToObject and LengthOfArrayLike element by element in order (Get and Set
  interleaved, as the spec observes). copyWithin is the relative target, then `relativeRange` of start and end,
  then `copyThroughClone` of `min(count, length - to)` elements.
- **ToObject of an array-like** (`dynamic-array-like.ts`): `arrayLikeObject`, the kind chain `arrayLikeReceiver` had
  inline, now shared with set's source. It no longer answers a Symbol or BigInt receiver with ToObject's TypeError
  (wrong: both have wrapper objects); they are the named abort "… of a symbol: Symbol objects are not implemented",
  worded as `Object(v)`'s (`dynamic-object-constructors.ts`).

Acceptance:

- Correctness: `tests/issue-8120-ir-typedarray-reduce-set.test.ts` agrees with Node on reduce/reduceRight (with and
  without an initial value, the empty TypeError, the callback's arguments), lastIndexOf (fromIndex forms, NaN, -0),
  set (array-like with getters observing the interleaving, TypedArray sources of other types, the same buffer
  overlapping either way, every RangeError and TypeError), copyWithin (overlap both ways, negative and clamped
  arguments, conversion order); same-type copies keep NaN payloads; a String object source (and a String where the
  program holds String objects) reads its characters; a String where it holds none aborts by name.
- No ES5 pass lost (the 1,200-file sample); no pass lost on the subset.
- Code quality: no new copy loop (one `copyElements` for constructor, slice, filter, set, copyWithin's clone); the
  three Array algorithms reused unchanged; the new module beside its siblings; no new import cycle.

## Result

Measured 2026-12-17, census `scripts/ir-census/prepared-census.mts --harness real --jobs 1 --timeout-s 240`. Base =
clean main 7dee6b000 (`/home/user/wt-base`); branch = this change on the same main. The box ran out of memory during
the first runs: every file that ended in "child exited" or a timeout on either side (27) was run again on both, and
the branch's `set` files once more after the final refactor; the table holds the last verdict of each file.

| Set | Files | Base pass | Branch pass | Pass → not pass |
| --- | --- | --- | --- | --- |
| ES2015 `.tmp/sub3.txt` (TypedArray prototype methods + constructors, see plan) | 100 | 41 | 47 | 0 |
| ES5 sample `/home/user/lanes/s5.txt` (base: `/home/user/lanes/w8/s5-base.jsonl`, main 7dee6b000) | 1,200 | 983 | 989 | 0 |

The six ES5 "gains" are files that ended in "child exited" (out of memory) in the base run, not changes; one branch
file that ended so (`language/directive-prologue/14.1-1-s.js`) passes when run again alone.

Subset gains: `copyWithin/get-length-ignores-length-prop`, `lastIndexOf/get-length-uses-internal-arraylength`,
`reduce/get-length-uses-internal-arraylength`, `reduceRight/name`, `set/array-arg-src-tonumber-value-conversions`,
`set/array-arg-target-arraylength-internal`.

What blocks the subset's other files (branch, 53 not passing):

- 25: `the realm does not hold %Array.prototype%[Symbol.iterator]`, read by the harness's `makeIterable` argument
  factory in `testWithTypedArrayConstructors`. Nearly every set, copyWithin, reduce*, lastIndexOf file now has its
  algorithm and stops there (lane #8119's area, array @@iterator).
- Methods without an algorithm yet: `includes` 4, `sort` 4, `toLocaleString` 3, `reverse` 2.
- `$DETACHBUFFER` (the realm has no detach; the harness throws Test262Error itself): 3; `prop-desc` of a prototype
  whose remaining keys are unmodelled: 4; calls of a built-in through a value after `Object.setPrototypeOf` of a
  TypedArray: 3; others (an unconverted `new` argument, Reflect.set with another receiver, a Symbol key): 1-2 each. Three files that ended in "child
  exited" twice on the loaded box were run alone at the end: each fails with a named abort, as on base.

Refused by name: a primitive source of set (a String included) whose wrapper the program does not hold
(`%TypedArray%.prototype.set source needs an unheld primitive wrapper`); a Symbol or BigInt receiver of an
Array.prototype method or source of set (`… of a symbol: Symbol objects are not implemented`).

Behaviour change on Symbol / BigInt receivers: `Array.prototype.<m>.call(Symbol())` (and of a BigInt) now aborts by
name instead of throwing ToObject's TypeError. The base was right by accident for methods whose callback check
throws a TypeError anyway (reduce, forEach, map) and wrong for every, indexOf, join (which answer normally in a
spec realm). No test262 file of the ES5 or ES2015 sample is affected.

Always cloning a TypedArray source of set (also where it shares no buffer with the receiver) and copyWithin's range is
accepted for this slice: the clone is unobservable. A follow-up may skip it where the buffers differ (the spec's own
test) or copy in the safe direction.

## Adversarial review (2026-12-17)

Verdict READY with minor findings; all fixed:

| Finding | Resolution |
| --- | --- |
| 1 same-type Float32 copy quiets signalling NaNs | same element type copies bytes through Uint8 views (`byteView`, `viaClone` in `dynamic-typed-array-elements.ts`); pinned |
| 2 String primitive source aborts, String object works | set passes no `onString`; a String takes ToObject's wrapper (the unheld-wrapper abort where the program holds none); tests updated |
| 3 Symbol/BigInt abort said "unheld primitive wrapper" | worded as `Object(v)`'s: "Symbol objects are not implemented" |
| 4 hand-rolled offset step | kept, with a one-line why: ToIntegerOrInfinity, not ToIndex (ToIndex's RangeError past 2^53 - 1 would precede the source's length read) |
| 5 one-use aliases ReadLength / Copy | inlined; the always-clone follow-up is recorded above |

Next slice: `includes` (and Array.prototype.includes: `elementSearch` in `dynamic-array-index-of.ts` parameterised by
its match — SameValueZero without HasProperty — and answer), `reverse` (Array.prototype.reverse over `ElementsOf`),
`sort`, `toLocaleString`.
