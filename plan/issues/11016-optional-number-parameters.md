---
id: 11016
title: "A function inside another one keeps its numbers as general values, and compares them as such"
status: done
created: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
language_feature: closures
goal: performance
related: [9115, 10764, 10975]
layer-budget-allow-middle:
  count: 15
  reason: "2027-01-01: a case that an existing rule left out, and the reuse of a box; nothing beside them is a duplicate"
---
# #11016 — Parameters and comparisons of numbers that may be missing

    function find(x) { while (parent[x] !== x) x = parent[x]; return x; }

inside the function that owns `parent`. What an array answers is a number or `undefined`, for which there is a slot (an
f64 whose hole is `undefined`, #9115). Still `x` was a general value, and each turn made two number boxes.

## Cause

1. `parameterStorage` (`src/ir/classes/sealed-locals.ts`) leaves annotated parameters alone. The parameters of a function
   inside another one carry an `any` that the compiler gave them, so none of them ever got a slot of its type.
2. `===` of two such values gave up where both may be missing. #10975 repaired that at the same time, and more
   completely: its rule is the one on main.

## Implementation Plan

1. `any` is no annotation there.
2. A parameter that nobody writes keeps the value it arrived as, whose box the general uses take.

Acceptance: `find` makes no number box in its loop; random programs agree with Node.

## Result

ms per run (median of 25, Node 22, one machine, 2027-01-01), main with #10975 → with this change:

| Program | WasmGC | linear memory |
| --- | --- | --- |
| union-find | 48.8 → 13.4 | 93 → 15 |
| an element handed on to a function that takes anything, in a loop | 22 → 12 | 30 → 22 |
| an element stored into a general array 1,000 times per call | 9.1 → 8.8 | 13 → 15 |
| the same where the function also writes the parameter | 9.1 → 27 | 14 → 31 |

The last one is the price of the slot, which a `let` pays too: each general use boxes what the slot holds. What is left in
union-find are the boxes of arguments and results at the calls.
