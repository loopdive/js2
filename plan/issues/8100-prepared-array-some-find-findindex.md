---
id: 8100
title: "Prepared IR path: Array.prototype some, find, findIndex, map, reduce, reduceRight and lastIndexOf"
status: done
assignee: ttraenkler/claude
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8098, 8070, 8083]
depends_on: [8098]
loc-budget-allow:
  # 2026-12-17 (#8100): NATIVE_ARRAY_PROTOTYPE_ALGORITHMS gains seven names, one line each (+7): the catalog's own
  # rows; every algorithm lives in src/ir/program/.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8100 — Array.prototype some, find, findIndex, map, reduce, reduceRight and lastIndexOf on the Prepared path

## Problem

#8098 writes the `some`, `find` and `findIndex` algorithms in `dynamic-array-callback.ts` (Array.prototype's, shared
with %TypedArray.prototype%) but registers them for TypedArrays only. Array.prototype lists none of the three in
`NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`, so a call through a value of the realm's method is the run-time abort.

Measured 2026-12-17, census `scripts/ir-census/prepared-census.mts --harness real --jobs 1` of all 219
`built-ins/Array/prototype/some/**` files on the #8098 branch (base main 44b62993): 5 pass, 209 fail, 5 compile
errors. 207 of the 209 fail at "call through a value of a built-in the realm cannot call".

A check of the other callback and search methods while there: `every`, `forEach`, `filter` and `indexOf` are
registered; `map`, `reduce`, `reduceRight` and `lastIndexOf` (all ES5) are not, and fail the same way.

## Implementation Plan

Measured base: census `--harness real --jobs 2 --timeout-s 240` of every file under
`built-ins/Array/prototype/{some,find,findIndex,every,forEach,reduce,reduceRight,lastIndexOf}/**` (1,391 files) and
`{map,indexOf}/**` (417), on main ff07cf77 (2026-12-17). See Result.

- **Registration** (`NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`, `native-realm-catalog.ts`; `ARRAY_ALGORITHMS`,
  `dynamic-prototype-methods.ts`): `some`, `find`, `findIndex` map to `arrayCallback(name, arrayLikeElements)`, as
  `every` and `forEach`: no new algorithm, #8098's `Iteration`s. The rungs stay under `holdsFamily(program, "array")`;
  `some`, `find`, `findIndex` and `map` were already ungated value names through %TypedArray.prototype%'s row.
- **map** (`dynamic-array-callback.ts`): one more `Iteration` beside `filter`, which it mirrors: ArraySpeciesCreate
  (`arraySpeciesCreate`, `isArrayValue`) of the length before the first visit, then `createDataElement` of each
  present element's answer at its own index.
- **Loop direction** (`dynamic-index-loop.ts`): `countUp` becomes `count` over a `Direction` (`UP`, `DOWN`: the bound
  test and the step), which `indexLoop`, `indexSearch` and `successor` take with `UP` as the default, so every
  current caller is unchanged; `descending(length)` gives the first index and the end of a count down.
  `passedArgument(call, position)` answers whether the call passes an argument by the argument count (from
  `callArguments`, so a call through the realm's caller counts its vector), which both reduce's initial value and
  lastIndexOf's fromIndex need (an explicit `undefined` is passed).
- **reduce / reduceRight** (`dynamic-array-reduce.ts`, new, beside `dynamic-array-callback.ts`): one
  `arrayReduce(direction, elementsOf)`. The receiver step, the length and IsCallable are the callback methods' own:
  `callbackMethod` splits into `withCallback` (those steps, then an arm) and the visitor it builds, so reduce reuses
  both, and the `Visitor`'s call takes an optional leading accumulator instead of a second call path.
- **lastIndexOf** (`dynamic-array-index-of.ts`): `arrayIndexOf` becomes `elementSearch(method, direction, range)`,
  whose `range` gives the first index and the end; indexOf's is the relative index up to `length`, lastIndexOf's is
  `descending` with ToIntegerOrInfinity of a passed fromIndex (`truncatedNumber`, `nonNegative`; absent is
  +Infinity, so both clamp to `length - 1`).
- Tests: `tests/issue-8100-prepared-array-methods.test.ts` (Node agreement), rows in
  `tests/issue-3518-native-realm-requirements.test.ts`.

Acceptance:

- Correctness: Node agreement over arrays with holes, array-likes through `.call`, thisArg, the TypeErrors (not
  callable, reduce of an empty list), the argument-count cases (`reduce(f, undefined)`, `lastIndexOf(x, undefined)`)
  and lastIndexOf's fromIndex edge values (-0, NaN, ±Infinity, out of range).
- No pass lost on the measured directories; the ES5 sample (`/home/user/lanes/s5.txt`, 1,200 files) loses none, since
  every program that holds the Array family gets the new rungs.
- Code quality: no second copy of an algorithm or of the callback prologue (`withCallback`), one parameterised arm
  for reduce/reduceRight and one for indexOf/lastIndexOf, one loop with a direction rather than a count-down twin.

## Result

Measured 2026-12-17, census `scripts/ir-census/prepared-census.mts --harness real --timeout-s 240`. Base = clean main
ff07cf77 (`/home/user/wt-base-some`); branch = this change on it. Every file of each directory under
`built-ins/Array/prototype/`.

| Directory | Files | Base pass | Branch pass | Pass → not pass |
| --- | --- | --- | --- | --- |
| `some` | 219 | 5 | 205 | 0 |
| `find` | 23 | 4 | 18 | 0 |
| `findIndex` | 23 | 4 | 18 | 0 |
| `map` | 216 | 5 | 195 | 0 |
| `reduce` | 260 | 3 | 248 | 0 |
| `reduceRight` | 260 | 4 | 247 | 0 |
| `lastIndexOf` | 198 | 4 | 184 | 0 |
| `every` | 218 | 206 | 206 | 0 |
| `forEach` | 190 | 178 | 178 | 0 |
| `indexOf` | 201 | 187 | 187 | 0 |
| **Total** | 1,808 | 600 | 1,686 | 0 |

ES5 sample (`/home/user/lanes/s5.txt`, 1,200 files) on the branch against its census on main a68dffe5
(`/home/user/lanes/s5-main.fixed.jsonl`): 978 → 988 pass, 10 gained, 0 pass → not pass.

What still fails in these directories (branch), by reason: an own-property operation on a String object with an index
key (22), `var` without an initializer in the resizable-buffer tests (15), a call through a value of a built-in the
realm cannot call (14, TypedArray methods on resizable buffers), `Function(…)` (14), ToPrimitive of an array, whose
`toString` the realm lacks (13), a program's own `@@species` (5, refused by name), the `on a String` abort of
indexOf/lastIndexOf (6), `Number.MAX_SAFE_INTEGER` (3) and smaller single-digit buckets. None is specific to the
new algorithms.

ES5-classified files of `built-ins/Array/prototype/{some,every,forEach,map,reduce,reduceRight,lastIndexOf,indexOf,filter}/**`
(`es5.txt` lists only `every`, `filter` and `forEach` there, 108 files), census 2026-12-17 on main dcec14cf6 and on the
branch after the review fixes: 105 → 105 pass, 0 pass → not pass.

### Adversarial review

Fresh-context review: READY, four minor findings, all fixed in the follow-up commit:

1. Argument count of a built-in's call: one `argumentCountOf(call, count)` beside `argumentCount` in
   `dynamic-realm-calls.ts`, used by `callArguments`, `passedArgument` (moved there) and `arrayPush`.
2. Loop bounds: `ascending(first, end)` beside `descending` in `dynamic-index-loop.ts` (one `Bounds` type), used by
   `arrayReduce` and `arrayIndexOf`'s range; `arrayReduce(method, direction)` takes its method name like `elementSearch`.
3. Slot types: `INDEX` and `VALUE` exported by the loop module, replacing the local copies in `dynamic-array-reduce.ts`
   and the inline ones in `dynamic-array-callback.ts`.
4. `Visitor.call` takes `leading: readonly IrValueId[] = []` instead of an optional accumulator.
