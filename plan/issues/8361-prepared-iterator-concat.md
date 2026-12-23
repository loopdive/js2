---
id: 8361
title: "Prepared IR path: the lazy iterator object and Iterator.concat"
status: done
completed: 2026-12-23
assignee: ttraenkler/session-g
created: 2026-12-22
updated: 2026-12-23
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8634]
related: [8358, 8371, 8397, 8360]
# 2026-12-23: the rows of %Iterator% and %IteratorHelperPrototype%, their ids and selectors. The catalog is one table; its
# row builders are in realm-catalog-rows.ts.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8361 — The lazy iterator object and Iterator.concat

## Problem

The realm has no `%Iterator%`: `constructor` of %IteratorPrototype% is an accessor whose call aborts. So
`Iterator.concat` (ES2026, §27.1.3.2.1) cannot be read.

This issue was first built on top of #8358 (eager helpers), #8371 (lazy helpers) and #8397 (the abstract constructor),
as PR 8543. Those three wait for each other. `concat` needs none of the helpers, so this version takes only what it
uses and stands on the brand table (#8634).

Yield, official runner (`TEST262_COMPILER_PATH=ir`, standalone), the 32 files of `built-ins/Iterator/concat` on PR 8543's
branch `54a7f92dd0`: **21 pass** (2026-12-22; measured again by another session on 2026-12-23). The other 11 need other
features. The run on this branch is under "Result".

## Implementation Plan

**What is taken over**

| From | What | What stays there |
|---|---|---|
| #8358 | `%Iterator%` with the keys `from` and `concat`; the two getters of %IteratorPrototype%'s accessors | the eager helpers |
| #8371 | the helper object: kinds, `next`, `return` | the lazy helpers, `from` and its wrapper object |

**Modules**

1. `src/shared/contracts/iterator-members.ts` (new): `%Iterator%`, its statics, the accessors (moved from the catalog)
   and the kinds of a helper object. `from` is held as an unmodelled function: a call of it aborts, as before.
2. `native-realm-iterator-accessors.ts` (new, backend): the two getters, in the shape of `native-realm-species.ts`.
3. `iterator-objects.ts`: `LAZY_ITERATOR_OBJECTS`, a second table beside `ITERATOR_OBJECTS`, with brand number 11
   (`iteratorHelper`). Both tables use one row builder in the catalog and one in the storage resource.
4. `dynamic-iterator-helper-object.ts` (new): the state of a helper object, « inner, source », and its creation. `source`
   belongs to the kind, and the core does not look into it.
5. `dynamic-lazy-iterators.ts` (new): %IteratorHelperPrototype%'s `next` and `return`. `next` runs the inner iterator until it
   is done, then asks the kind's row in `PULLS` for more.
6. `dynamic-iterator-concat.ts` (new): the check of the arguments, and `concat`'s row: open the next iterable.
7. `dynamic-for-of.ts`: `iteratorMethodOf` reads @@iterator and iterates at once. `concat` reads it at the call and calls it
   in `next`, so the read becomes `iteratorMethod`, which `iteratorMethodOf` uses.

**When it is held.** A program holds helper objects where it holds iterators and reads a member `concat` that the checker
does not find declared by another type (an Array's, a String's), and can read a `constructor`: by name, by a computed
key or from a descriptor. An async function's frame is of the generator family too, but no iterator the source can hold, so
it does not count. Otherwise every `x.concat(…)` would bring them in. A read of `concat` the source does not
spell (`var { concat } = I`, a computed key) aborts by name.

**What #8371 has to add for its helpers.** `map`, `filter`, `take`, `drop` and `flatMap` hold an underlying iterator, which
`concat` does not. They need more than a row in `PULLS`: a `return` that closes the underlying iterator too (and closes it
where flatMap's inner one throws), a state for « not started », where `return` completes the object before it closes, a
start count for `take` and `drop`, and their functions on %IteratorPrototype% instead of %Iterator%. None of it has a user
here, so it comes with them.

**Acceptance.** Correctness: the 21 files pass; order, laziness, closing and re-entrancy agree with the specification;
nothing is lost under `built-ins/Iterator` and in the iterator tests. Quality: no copy of the @@iterator lookup, the
protocol steps or the iterator carrier; each new module has one concern; a program outside "When it is held" grows by no
more than the getters.

**With #8358 merged (PR 8703, 2026-12-23).** `%Iterator%`, the accessors with their getters, the member list and the tag of
%IteratorPrototype% are #8358's; this issue adds `concat` to its list of statics, the helper object and its prototype.
Points 1, 2 and 7 above are therefore no longer this issue's: `concat` reads @@iterator through the shared `symbolMethodOf`.
A helper object inherits #8358's eager helpers.

## Result

With main merged (`6e143a4f`, 2026-12-23), **29 of 32** files of `built-ins/Iterator/concat` pass, as
`scripts/ir-census/prepared-census.mts --harness real` counts them. The numbers below are from before that merge.

**test262**, 1,149 files (`built-ins/Iterator`, the iterator prototypes, `for-of`), `TEST262_COMPILER_PATH=ir`, standalone,
2026-12-23: 432 pass on the base `07f22762`, **541** on `4f3bf0e0`, none lost.

- `built-ins/Iterator/concat`: 0 before, 23 of 32 now.
- Most of the other 86 read a property of a function that was there before (`Iterator.prototype.map.length`). The runner's
  `Iterator` binding reads `%IteratorPrototype%.constructor` first, and that read aborted. The helpers themselves still abort
  when called. 7 of the 86 test `includes`, `chunks`, `windows` or `join`, which the realm does not have: they expect a
  TypeError and get it for the missing function.

The nine files of `concat` that do not pass: four hold a BigInt literal, two add to a dynamic value (`+=`, PR 8499), two
spread an array into a literal or into a built-in's call (PRs 8339 and 8539), and `prop-desc` finds the property enumerable on
the runner's own `Iterator` object, which copies it with an assignment (in the realm it is not enumerable).

**Size** of the compiled program, base `07f22762` against this branch (`4f3bf0e0`), 2026-12-23:

| Program | Base | Now |
|---|---:|---:|
| `for-of` over an array | 59,152 | 59,152 |
| `x.concat([1])`, `x` untyped, no iterator | 68,080 | 68,080 |
| a generator and one `next()` | 61,458 | 62,439 (+1.6 %) |
| an array iterator and one `next()` | 90,195 | 91,169 (+1.1 %) |
| the same with an untyped `x.concat([1])` | 101,842 | 113,151 (+11.1 %) |
| the same, and a read of `constructor` | 105,285 | 120,758 (+14.7 %) |

The last but one reads no `constructor`, but by a key that is not a name (`[Symbol.iterator]`). Any such key counts, also
`a[0]`. Telling the harmless ones apart would help few programs: most that are larger read `a[i]`.
