---
id: 11016
title: "A function inside another one keeps its numbers as general values, and so does a comparison of two elements"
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
related: [9115, 10764]
layer-budget-allow-middle:
  count: 6
  reason: "2027-01-01: two cases that an existing rule left out; nothing beside them is a duplicate"
---
# #11016 — Parameters and comparisons of numbers that may be missing

    function find(x) { while (parent[x] !== x) x = parent[x]; return x; }

inside the function that owns `parent`. What an array answers is a number or `undefined`, for which there is a slot (an
f64 whose hole is `undefined`, #9115). Still `x` was a general value, and each turn made two number boxes.

## Cause

1. `parameterStorage` (`src/ir/classes/sealed-locals.ts`) leaves annotated parameters alone. The parameters of a function
   inside another one carry an `any` that the compiler gave them, so none of them ever got a slot of its type.
2. `sameNumber` (`src/ir/classes/sealed-values.ts`, #10764) gave up where both sides may be missing.

## Implementation Plan

1. `any` is no annotation there.
2. Two such values are equal as numbers, or where both are the hole. By `==` too.

Acceptance: `find` makes no number box in its loop; random programs agree with Node.

## Result

Union-find with 40,000 elements, ms per run, Node 22, one machine, 2027-01-01 (V8 1.3): WasmGC 5.1 → 3.5 to 4; linear
memory 7 to 10 → 5.5 to 7.4 (noisy). What is left are the boxes of arguments and results at the calls.
