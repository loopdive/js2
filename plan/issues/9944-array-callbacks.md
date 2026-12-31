---
id: 9944
title: "Proven arrays: `forEach`, `filter`, `reduce`, `some`, `every`, `find` and `findIndex`"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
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
related: [9115, 9848, 9888]
depends_on: [9888]
---

# #9944 — Proven arrays: `forEach`, `filter`, `reduce`, `some`, `every`, `find` and `findIndex`

One call of a method that the proof of #9115 does not know refuses the array and all arrays that meet it: they become hash
tables. After `map`, `slice` and `[...a]` (#9848, #9888) these seven are the ones that programs use most. A chain such as
`a.filter(f).map(g).reduce(h, 0)` was lost at its first call.

## Implementation Plan

- **Which methods there are** is said in one table, `analysis/object-flow/array-methods.ts`: those that call a function for
  the elements, those that make another array, those that change the array. Before, three modules each had a list.
- **The proof** asks the same of all that call a function: it is one of the program, there is no `this` for it, and the
  array has no holes and does not get shorter. They pass over holes, and nothing tells a hole from undefined in a proven
  array. `find` and `findIndex` visit holes as undefined, but the flow does not say so, so they are refused too.
- **`filter`** makes a proven array as `map` does, by the rules of `array-copies.ts`.
- **At run time** (`classes/proven-array-callbacks.ts`) there is one loop with an exit, `indexLoop`, and one arm per method.
  `map` moved there. `some`, `every`, `find` and `findIndex` are one search.
- `arrays/vector-method-lowering.ts` lowers the same methods for number vectors, in files without such classes. The two share
  the error of `reduce` only: there the body of the callback stands in place of the call, no callback changes the array, places
  are words and everything is an f64.
- **Only what the function reads is passed.** Each argument becomes an object. The first version made one for the index too,
  and `forEach`, `find` and `findIndex` were up to twice as slow as on a hash table.

Not here: `concat`, `join`, `includes`, `indexOf`, `sort`. Nor a call of the function without objects for numbers, which is
what the rest of the distance to V8 comes from: that needs functions with typed parameters.

Acceptance: the programs of the test answer as in Node on both backends with exactly the named arrays proven; one list of
methods; faster than on a hash table on the whole.

## Test Results

µs per call on an array of 100 numbers, best of 15 runs of 100 calls, Node 22, one container, 2026-12-27:

| | V8 | standalone before | after | linear before | after |
| --- | --- | --- | --- | --- | --- |
| `map`, `filter`, `reduce` in a chain | 2.9 | 4.1 | 3.6 | 7.3 | 4.0 |
| `every` | 0.64 | 1.57 | 1.29 | 1.89 | 0.92 |
| `filter` | 0.90 | 2.17 | 1.26 | 3.21 | 1.55 |
| `find` | 0.57 | 1.07 | 1.20 | 1.58 | 0.83 |
| `findIndex` | 0.55 | 1.07 | 1.3 to 2.1 | 1.60 | 0.83 |
| `forEach` | 0.72 | 1.22 | 2.08 | 2.57 | 2.22 |
| `reduce` | 0.71 | 1.14 | 1.00 | 2.06 | 1.27 |
| `some` | 0.58 | 1.28 | 0.7 to 1.3 | 1.83 | 0.86 |

`find`, `findIndex` and `forEach` look slower on standalone where all eight run one after the other in one process. Each in a
process of its own, warm, five times with the same result: `forEach` 1.18 before and 1.04 after, `find` and `findIndex` 0.64
and 0.59, `some` 0.79 and 0.59, `reduce` 1.12 and 0.98. The review measured `forEach` with another small function,
`(x) => { s += x; }`: 1.15 before and 1.30 after. A hash table holds the elements as objects already, here each call makes one.

The 32 programs of `issue-9944-array-callbacks.test.ts` and 169 random programs answer as Node does (50 of
`random-array-program.ts`, which now uses these methods, on both backends).

## Review

A review with fresh context compared 189 programs and 87 random ones with Node, on both backends, and found no wrong answer
and no wrong claim. One fault: an array literal with a function expression in it, `[(x) => x + 1]`, no longer compiled with
these methods. `for-of` and `map` had the same fault on main; repaired by #9961. Also worked in: comments that named only `map`
and `slice`, one place for the error of an empty `reduce`, the order of the values that a function gets, and the
measurement of `forEach` above.
