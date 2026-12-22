---
id: 8575
title: "Prepared path: Array.from and TypedArray.from once per program instead of at every `x.from(…)`"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
parent: 8509
related: [7777, 8083, 8098, 8363, 8455, 8509, 8538, 8585]
---

# `from` once per program

Step 3 of 8509, on top of 8585.

## Problem

A call `x.from(v)` tests whether its callee is `Array.from` or `%TypedArray%.from` and writes the algorithm of both at its
site. Each asks every kind of source for its iterator, walks each family of iterators, calls the mapper and constructs
the result. Counted in lines of WAT on `5d825e0c60` (8585), 2026-12-22, in `TypedArray/prototype/reverse/name.js` with its
harness: 14,275 lines for `Array.from`, 21,041 for `%TypedArray%.from`. `makeArray` of `testTypedArray.js` has two such
sites and was 71,546 of 312,654 lines, 23 % of the module.

## Why not every built-in method

The first plan was one shared function per built-in method and operand count. A prototype of it (every method call but
`call`) was measured on 2026-12-22 against 8585, loops of 60,000 to 400,000 calls, median of 7 processes, one round:

| Loop | Change |
|---|--:|
| `hasOwnProperty` | +18.2 % |
| `slice` of an array | +12.9 % |
| `charCodeAt` | +9.6 % |
| `indexOf` of a string | +8.9 % |
| `slice` of a string | +6.7 % |
| `Map.prototype.get` | +5.4 % |
| `RegExp.prototype.test` | +3.6 % |
| `push` | −12.7 % |

One round decides no single row, but seven of eight are slower, six by more than the 5 % that 8509 allows. The bodies are
short as well: all but the two `from` and `String.prototype.replace` (2,597) are under 1,500 lines. So the other methods
stay at their sites.

## Implementation Plan

The pattern exists: `Array.prototype.toString` (#8142) and `JSON.stringify` (#8363) are written by the call of a helper
symbol, whose shared function `to-primitive-variants.ts` names. The two `from` join that table. No new family, no new
selector.

| Module | Change |
|---|---|
| `src/ir/program/to-primitive-variants.ts` | the two helper symbols and their functions `__array_from`, `__typed_array_from` |
| `src/ir/program/dynamic-array-from.ts` | `sharedFrom`, the call at a site of either `from`; `sharedFromBody`, the body of the function |
| `src/ir/program/dynamic-typed-array-from.ts` | the same two for `%TypedArray%.from`; the values are copied by one loop, over the list or the array-like, instead of one per kind of source and family of iterators |
| `src/ir/program/dynamic-typed-array.ts` | the TypedArray constructor (`fromObject`) copies by one loop in the same way; it gets no function of its own |
| `src/ir/program/dynamic-value-kinds.ts` | `sharesConverting`: whether a site calls the shared function of an algorithm that converts objects, out of `dynamic-construct.ts`, which now asks it too |

- The site keeps the identity test. A `from` of the program's own is called as before.
- The function takes the constructor, the source, the mapper and its `this`. An argument the site does not pass is
  `undefined`, which means the same (§23.1.2.1, §23.2.2.1), so there is one function for every operand count.
- The realm's built-in caller (8455) reaches `from` through the same algorithm, so it calls the same function.
- In a program that names a `Symbol` of its own, the site keeps the algorithm, so that the refusal stays the one of its
  function (8585).

- A run-time abort inside `from` (a proxy as the source, say) has the shared function as its innermost frame. The function
  that called it no longer is, as with 8585. A refusal at compile time stays where it was.

Acceptance:

- The results of `from` agree with node for every kind of source, with and without a mapper, for constructors of the
  program, and where `from` is reached through a value.
- Two sites, and a call through a value, share one function; a program with neither `from` nor a TypedArray made from an object is byte-identical.
- A loop over `Array.from` or `%TypedArray%.from` is at most 5 % slower, as far as the noise lets one tell.
- Code quality: no second table of shared functions, no copied algorithm, %TypedArray%.from and the constructor list and copy alike.
