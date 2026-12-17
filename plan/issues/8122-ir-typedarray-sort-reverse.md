---
id: 8122
title: "Prepared IR path: %TypedArray.prototype% includes, reverse and sort, with Array.prototype includes and sort"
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
related: [8120, 8100, 8070, 8056, 7354]
depends_on: [8120]
loc-budget-allow:
  # 2026-12-17 (#8122): NATIVE_ARRAY_PROTOTYPE_ALGORITHMS gains `includes` and `sort`, one line each (+2): the
  # catalog's own rows; every algorithm lives in src/ir/program/.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8122 — %TypedArray.prototype% includes, reverse and sort, with Array.prototype includes and sort

## Problem

After #8120, `%TypedArray%.prototype.{includes,reverse,sort,toLocaleString}` still end at the run-time abort
"%TypedArray%.prototype.<name> on a TypedArray". Array.prototype has no `includes` and no `sort` on the Prepared
path at all (the realm does not hold them).

## Implementation Plan

Measured base: census `scripts/ir-census/prepared-census.mts --harness real --jobs 1` on main 90d4304f6 (2026-12-17,
`/home/user/wt-base`) of the 75 ES2015-list files of `built-ins/TypedArray/prototype/{includes,reverse,sort,
toLocaleString}/` (`.tmp/ta.txt`): 28 pass. Not passing: includes 13, sort 11, toLocaleString 9, reverse 4 (the
abort above), `prop-desc` of unmodelled keys 4, calls through a value of a built-in the realm cannot call 4, other 2.
Array.prototype.sort and includes have no file in the ES5 list and two (sort) in the ES2015 list; they come along
because the algorithms are the same.

- **includes** (`dynamic-array-index-of.ts`): `elementSearch` (indexOf / lastIndexOf) gains its `Match`: how an
  element is compared and what the search answers. indexOf's is the present element strictly equal, the index or -1;
  includes' reads every index (no HasProperty) and compares by SameValueZero, `js.value.strict_eq` or
  `js.object.same-value` (Object.is's realm call; it adds exactly the pair NaN, NaN), and answers a Boolean. indexOf and includes share
  one range (`fromRelativeIndex`). Registered for Array.prototype (catalog row) and %TypedArray.prototype%.
- **reverse** (`dynamic-array-reverse.ts`): `arrayReverse` becomes `reverseOf(elementsOf, unswappable?)`;
  Array.prototype's keeps its String-object guard as its `unswappable`, a TypedArray needs none. `Elements.receive`'s
  `onString` becomes optional, as `arrayLikeReceiver`'s already is.
- **sort** (new `dynamic-array-sort.ts`, `dynamic-merge-sort.ts`): Array.prototype.sort did not exist on the Prepared
  path, so one algorithm serves both: IsCallable of comparefn first, the receiver step and its length,
  SortIndexedProperties into a realm Array list, a stable bottom-up merge sort of the list (its own module: it knows
  nothing of either receiver), then the sorted values Set back. The two differ only in a `SortOrder`: an Array skips
  holes (and deletes the indices past its sorted values) and sorts `undefined` last before either comparison, its
  default comparison is ToString by code units; a TypedArray reads every index and its default order is numeric
  (NaN last, -0 before +0, without a branch). comparefn's order (ToNumber of its answer above +0) is shared.
  Neither `src/stdlib/array-sort.ts` (Timsort) nor `src/codegen/merge-sort.ts` is reused: both sort a typed raw
  Wasm array (Timsort per element kind with a fixed numeric order; merge-sort emits legacy `Instr`s into a codegen
  `FunctionContext`), while this sort runs on the Prepared path in IR instructions over carrier values in a realm
  Array, where each comparison may be a comparefn call that throws.
- **Shared append**: filter's selection and sort's list append through one `appendAt(b, slot, list, value)` in
  `dynamic-array-like.ts` (CreateDataProperty at the slot's index, then its successor).
- **toLocaleString** is left out: every test262 file of it also needs Array.prototype.toLocaleString and
  Number.prototype.toLocaleString, which the realm does not hold (next slice).

Acceptance:

- Correctness: `tests/issue-8122-ir-typedarray-sort-reverse.test.ts` agrees with Node on includes (SameValueZero,
  holes, fromIndex conversion, empty receiver), TypedArray reverse, TypedArray sort (NaN / -0 ordering, comparefn
  stability, NaN answers, the comparefn TypeError and a throwing comparefn) and Array.prototype.sort (ToString order,
  undefined last, holes deleted, array-likes, stability).
- No ES5 pass lost (the 1,200-file sample); no pass lost on the subset.
- Code quality: no copied search, reverse or sort loop; includes is a `Match` beside indexOf's; one sort algorithm
  for both receivers, parameterised by data (`SortOrder`), its merge sort a module of its own; no new import cycle.

## Result

Measured 2026-12-17, census `scripts/ir-census/prepared-census.mts --harness real --jobs 1 --timeout-s 240`.
Base = clean main b98475422 (with PR #8221, `/home/user/wt-base`); branch = this change merged with that main
(after the review fixes).

| Set | Files | Base pass | Branch pass | Pass → not pass |
| --- | --- | --- | --- | --- |
| ES2015 `.tmp/ta.txt` (`TypedArray/prototype/{includes,reverse,sort,toLocaleString}`) | 75 | 28 | 52 | 0 |
| ES5 files touching filter (16 of the sample, `appendAt`) and the 3 ES5 files that call sort | 19 | 17 | 17 | 0 |
| ES5 sample `/home/user/lanes/s5.txt` (base `/home/user/lanes/w9/s5-base.jsonl`, main 90d4304f6; before the review fixes) | 1,200 | 989 | 989 | 0 |

By method (base → branch): includes 7 → 19 of 21, sort 7 → 16 of 20, reverse 7 → 10 of 13, toLocaleString 7 → 7
of 21. The 1,200-file ES5 sample holds no file that calls sort, reverse or includes; the ES5 list's three files
that call sort keep their verdicts: `built-ins/Object/getOwnPropertyDescriptor/15.2.3.3-4-44` pass → pass,
`language/expressions/property-accessors/S11.2.1_A4_T4` pass → pass, `language/statements/function/S13.2.1_A5_T1`
fail → fail ("call through a value of a built-in the realm cannot call", on base too).

What still blocks the subset (branch, 23): `toLocaleString` 14 (the method's own abort 9, calls through a value of
Number.prototype's and Array.prototype's toLocaleString, which the realm does not hold, 4, other 1); `prop-desc` of a
prototype with unmodelled keys 3; `$DETACHBUFFER` (no detach in the realm) 3; a Symbol key on a TypedArray 1; a
computed `[Symbol.toPrimitive]()` method 1; `sort/stability` (a closure capturing an arrow, a backend setup gap) 1.

Refused by name: a String receiver of Array.prototype.sort or includes whose String object has characters (the
existing `STRING_ELEMENTS` / index-property aborts). Known limit, not this change's: a comparefn (or any callback)
whose own nested function captures a parameter traps (`[2, 1].map(function (x) { return { valueOf: function () {
return x; } }; })` traps on main too).

Next slice: `toLocaleString` (Array.prototype's and %TypedArray.prototype%'s, one algorithm: `joinElements` with
Invoke(element, "toLocaleString") per element), which needs Number.prototype.toLocaleString in the realm.
