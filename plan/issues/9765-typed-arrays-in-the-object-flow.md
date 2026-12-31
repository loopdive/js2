---
id: 9765
title: "IR: js2's own flow knows what typed arrays hold"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: critical
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: ir-full-coverage
related: [9554, 8869, 8891, 8964, 8965, 9110, 9163]
depends_on: [9554]
assignee: "ttraenkler/number-loops"
origin: "Number tests that fail on main since 2026-12-26, found by repeating them after each merge."
---

# #9765 — js2's own flow knows what typed arrays hold

## Problem

Since #9554 js2's own flow types the values of JavaScript files, where TypeScript did before. The flow had no entry for
typed arrays: `new Int32Array(16)` was an unknown object, its elements were `any`, and each read of one became a call that
gives a dynamic value. No answer was wrong, and no check of the merge queue saw it.

Measured on 2026-12-26 with Node 25.9 on linear memory after `wasm-opt`, median of five processes, main `8337bc255`
(before #9554) against main `6ca14d3dc`:

| Program (wasm.fyi) | before #9554 | main | module |
| --- | --- | --- | --- |
| btree-index | 2.17 ms | 17.46 ms | 5 kB to 139 kB |
| lz77-codec | 0.32 ms | 7.6 ms | |
| sha256-merkle | 0.40 ms | 8.5 ms | |
| raytracer, nbody-sim (no typed arrays) | same | same | |

46 tests of number loops fail for the same reason (8891, 8964, 8965, 9110, 9163), found by a bisection over the merges:
the first bad one is that of #9554.

## Implementation Plan

| Change | Where |
| --- | --- |
| A typed array is an object whose elements have one type for good: what is stored there is converted, so it adds nothing to them | `Shape.element` in `objects.ts` |
| Constructors of typed arrays, buffers and `DataView`, in the table that the other constructors are in | `built-ins/buffers-and-views.ts` (new) |
| Methods: those that do what the method of an array does take its row, the others make another typed array | `built-ins/typed-arrays.ts` (new) |
| `%TypedArray%`, from which all of them inherit, next to `%Iterator%`; one table says what inherits from it and what from `Error` | `engine-properties.ts`, `built-ins.ts` |
| What a store or a method converts runs its `valueOf`, and a constructor reads the getters of what it gets | `#put` in `program-flow.ts`, `insert` and `listedIn` in `built-ins/calls.ts` |
| A callback gets `undefined` for an element of a buffer that was shortened during the call. The flow says so where the program shortens a buffer, or code outside the file has one | `missing` in `built-ins.ts` |
| A variable that starts as an element, which may be missing, counts as a number that the compiler checks itself, also through other variables and conditionals. #9554 did this for the element itself | `found-types.ts` |

Reused: the rows of `Array.prototype`, the table of constructors, the way in which `map` finds the constructor of a
subclass. Folded: what `Array.from` and `%TypedArray%.from` take, the search for a prototype in the chain, the list of
what built-in kinds inherit from, and the test helper that turns what a program shows into a number.

### Acceptance criteria

- The five test files pass, but for the one test in 8965 that fails since #9191 for another reason.
- The programs above are as fast as before #9554.
- `checkClaims` finds no wrong claim in programs that use every function of typed arrays.
- Code quality: a method that arrays have too is described once.

## Result

- 45 of the 46 tests pass. The last one needs the change for conditions that are tested twice.
- btree-index, lz77-codec, sha256-merkle, raytracer and nbody-sim have the same bytes as before #9554 on linear memory.
  Ten kinds of loops (elements, parts, `map`, fields, views, callbacks, `for of`) have as many operations as before
  #9554, or fewer.
- 30 programs in `tests/fixtures/type-view/programs/typed-arrays.js` compare each claim with a run, and by hand the
  answers of 29 on both backends with those of the engine (`structuredClone` needs a host). They found wrong claims that
  main makes too, and this change fixes:
  - `[[[1]]].flat()`, `flat(0)` and `flatMap` lost the arrays that stay in the result;
  - `[].concat(new Set([1]))`, `concat(arguments)` and `[set].flat()` took apart what is no array, and `concat` did not
    ask for `Symbol.isConcatSpreadable`;
  - `for (const each of list)` gave the elements also where the file stored another `Symbol.iterator` on the prototype of
    a built-in.
- Compiling these programs takes as long as before #9554.

## Review

A fresh reader got the diff and this plan and looked for reasons why the goals are not met. 15 findings, 13 of them
repaired:

- `found-types.ts` did not end for `var a = b, b = a`, and took exponential time for chains of conditionals. Each
  declaration is now asked once.
- Not seen: getters of what a constructor gets, a replaced `constructor` or `Symbol.species` (also by a built-in one),
  a method called on an object from outside, `isConcatSpreadable = false`, a replaced `Symbol.iterator`.
- Too coarse: `flat(1)` and `flat(Infinity)`.
- Two tables described the kinds, and four names said something else than the code did. One table is left.
- No tests for cycles and chains of declarations. There are now.

Two were answered. An instance of a class of the file has no `element` of its own, since the parent of a class can
change at run time: its elements are those that the constructor fills in. And `buffers` and `missing` stay two facts:
the first is what `.buffer` gives, the second whether an element can go missing during a call.

## Not done

- A buffer that code outside the file made and shortens during a callback. A program without a host has none.
- Loops over a part (`subarray`), over a typed array on a given buffer, with `for of` and with `forEach` use dynamic
  values, as they did before #9554.
