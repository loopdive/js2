---
id: 8586
title: "Prepared IR path: Promise.withResolvers, Promise.allKeyed and Promise.allSettledKeyed"
status: done
completed: 2026-12-22
assignee: "ttraenkler/ir-promise-statics"
created: 2026-12-22
updated: 2026-12-24
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8091, 8096, 8420, 8333]
# 2026-12-22: the catalog holds every realm row; what grows is the list of the five ids whose selectors are appended.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8586 — the remaining Promise statics

## Problem

`Promise.withResolvers` (ES2024, §27.2.4.9) has a catalog row without an algorithm. `Promise.allKeyed` and
`Promise.allSettledKeyed` (the await-dictionary proposal) have no row at all.

## Implementation Plan

### Measurement

`TEST262_COMPILER_PATH=ir`, standalone, main `e5731fa4c2`, 2026-12-22: 194 of the 729 files of `test/built-ins/Promise`
do not pass. `allKeyed` 45, `allSettledKeyed` 44, `any` 23, `prototype` 15, `race` 15, `allSettled` 12, `all` 12, `try`
12, `withResolvers` 6, other 10. The keyed files count: `classifyTestScope` holds no entry for `await-dictionary`, so the
runner reports them as standard.

### Target structure

- `src/ir/program/dynamic-promise-statics.ts`: the combinators' differences become one table (`COMBINATORS`): what a
  combinator visits, the two arguments of `then`, and the collection its values go to. The name comparisons inside the
  shared shape go away. A collection is an Array by index or an object without a prototype by property key; the element
  records and element functions are the same for both. `withResolvers` stands beside `reject`.
- `src/ir/program/dynamic-copy-properties.ts`: the visit of an object's own enumerable properties is the walk that spread,
  `Object.assign` and `Object.entries` run, with the signature of `forEachIterated`, so the shared shape takes either.
- `src/ir/objects/source-plain-objects.ts`: the combinators are a row of the statics that iterate their first argument, so
  a direct call `Promise.all(v)` on a value typed as a string finds the String iterator. A program that names a keyed
  combinator makes an object without a prototype, so it holds the root, as one with `Object.groupBy` does.
- The keyed combinators' element functions are rows of their own, which only a program that names one of the two holds,
  as Await's closures are. The selectors of the five new ids stand past the second
  `%Object%`, beside `%AggregateError%`, not at the end of the list, so that landings do not conflict.

### Quality criterion

One combinator, one element record and one element function for all six; no arm copied for the keyed ones.

## Result

2026-12-22, `scripts/ir-census/prepared-census.mts --harness real`; the base is PR 8447's branch with main `71ede5c91a`.

| Files | Base | This branch | with PR 8480 (#8414) merged in |
| --- | --- | --- | --- |
| `allKeyed`, `allSettledKeyed` (89) | 0 | 31 | 79 |
| the other Promise files that did not pass on main (105) | 38 | 49 | 52 |
| control set of passing Promise files (165) | 165 | 165 | not run |

2026-12-23, with PR 8447 at `d2b4b147eb` and main `a70f8de88f` merged in: 79 of the 89 keyed files pass, 75 of the
other 105, and all of a control set of 75. No file that passed before is lost.

Most keyed files include `asyncHelpers.js`, which asks whether the global object owns `$DONE`; that lookup is #8414.

What the rest needs: `class … extends Promise` or `Error` (#8167), `Reflect.construct` of a built-in, a BigInt literal,
`eval` as a value, a proxy as the argument of a keyed combinator (answered since the merge below), `==` on operands of any type (`promiseHelper.js`),
and `$262.createRealm`.

Bytes: nine programs without a Promise keep their size; four of them that name a later selector (iterators, `Symbol`)
hold a different selector number, the other five are byte-identical. A program with one grows by about 1.7 kB (1.6 to 1.8
percent), the two new members of the Promise constructor, which is held whole.

Measured again on 2026-12-23 on `5f64dd68b1` (PR 8442, which holds #8420, #8401 and main `5e2d1d8225`): 81 of 89 keyed
files, 89 of the other 105 and all of a control set of 75. No file that passed at `a70f8de88f` is lost.

2026-12-24, merged with main `6c8d06ab00` and PR 8490: the module this change had for the visit of own properties
(`dynamic-own-properties.ts`) is gone, as main's walk in `dynamic-copy-properties.ts` does the same and runs a proxy's
traps, so a proxy is an argument like any other object now.

Measured on that merge, `TEST262_COMPILER_PATH=ir`, standalone, against main with PR 8490: of the 89 keyed files
87 pass (0 on main); of 272 files (the keyed ones, `withResolvers` and every eighth of `built-ins/Promise`,
`Object/assign` and `for-of`) 266 pass, 174 on main, none lost. The 805 programs of the byte-identity check are unchanged.

## Limits

- An `arguments` object as the argument of `allKeyed` or `allSettledKeyed` traps, as `{ ...arguments }` does on main.
- A TypedArray as the argument of `allKeyed` or `allSettledKeyed` is the named run-time abort: the realm lists no index
  keys of a TypedArray (#8174).
- A string as the argument of `all`, `allSettled`, `any` or `race` iterates only in a direct call on a value typed as a
  string (`Promise.all("ab")`). `Promise["all"]("ab")`, `Promise.all.call(Promise, "ab")` and an untyped parameter abort
  by name unless the program iterates a string elsewhere. In a program without another array, a method of the result
  (`v.join()`) aborts.
- `v instanceof C` traps in a program that names `Symbol` and a keyed combinator, as it does on main beside
  `Object.assign` of a parameter or an object rest: the own-key list completes Function.prototype, whose own
  @@hasInstance `ordinaryHasInstanceTest` then takes for a method of the program.
- The keyed combinators are a proposal; the steps are those the test262 files quote.
