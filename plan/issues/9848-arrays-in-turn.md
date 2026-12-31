---
id: 9848
title: "Proven arrays: `for-of`, `map` and `Array.from` with a length"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
related: [9115, 9151, 9383, 9480, 9518, 9562]
depends_on: [9562]
# 2026-12-26: the hook for the loop and two callbacks for the lowering; the loops are in src/ir/arrays and src/ir/classes.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# #9848 — Proven arrays: `for-of`, `map` and `Array.from` with a length

The demo of TypeScript with Python (#9518) spends its time in arrays. A profile of 2026-12-26 on main (`measure` of the demo,
1,000 readings): every array of its TypeScript is a hash table of the realm with a boxed number for each element. The
arrays of `proven-arrays.ts` (#9115) are the right base, since they cover module variables, `push`, `a.length = 0` and
calls between functions. But a single `for-of`, `map` or `Array.from` made the proof give up.

## Implementation Plan

- **`for (x of a)`** is one more access that such an array answers, where the program leaves the iterator of arrays as it
  is (`iteratesByIndex`, #9528). The loop asks for the length before each step and reads by index. `elementsInTurn`
  (`arrays/place-loops.ts`) is the loop for these arrays and for the dynamic one, which had it spelled out.
- **`Array.from({ length }, f)`** is one more maker. Which code makes an array moves out of `proven-arrays.ts` into
  `array-makers.ts`, which the lowering asks too. ToLength applies; a length above 2^32-1 throws a RangeError. The function
  is called with undefined and the index. The type flow no longer says that `Array.from` turns its function's results into
  texts, which kept every array inside from being proven.
- **`a.map(f)`** runs on such an array and makes another one, or an ordinary one where that is used in other ways, as by
  `join`. Refused where a hole can be passed over (an undefined element, or an array that gets shorter), where `f` is not
  a function of the program, with a `this` for `f`, and where the program changes the species or the constructor of arrays.
  A result is refused if the array it maps is.
- Not here: arrays in programs without a struct (`areWorthStructs`), `forEach`, `filter`, `join`, `Array.isArray`.

Acceptance: the programs of the test answer as in Node on both backends, with exactly the named arrays proven; the demo in
TypeScript alone gets at least twice as fast; one loop helper for the two kinds of array.

## Result

Time of one round of `measure`, best of 25 runs of 300 rounds, Node 22, one container, 2026-12-26:

| µs | before | after |
| --- | --- | --- |
| TypeScript alone, standalone | 61.9 | 14.8 |
| TypeScript alone, linear | 65.4 | 17.3 |

With Python the lists are still copied at the border, which is the next step.

## Review

A review with fresh context (270 programs by hand, 200 random ones; no wrong answer that main does not give) found one
unsound fact and seven points of structure:

- `Array.from.call(Uint8Array, …)` converts the elements, so only the built-in `Array` as `this` counts as keeping them.
- What the program leaves of `Array` is asked once and has its own module, `array-prototypes.ts`. The proof takes 0.1 s
  instead of 0.3 s for 2,000 functions with two `map` each.
- The array that `map` makes stands beside the call (`SealedArrayCall.made`), so `madeAt` needs no exception.
- Kept: `new Array(x)` does not use `arrayToFill`, because undefined is an element there.

The review of #9872 found one more: `A().from({ length }, f)` and `new (n++, Array)(3)` made a proven array and left out
what the callee does. Only `Array` itself, undeclared in the file, counts now (`isSpelled`).
