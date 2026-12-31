---
id: 9674
title: "Proven arrays beside accessors, `apply` and constructors that return arrays"
status: done
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: m
complexity: S
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9658, 9115, 9151, 8869]
assignee: "ttraenkler/claude-octane"
---

# Proven arrays beside accessors, `apply` and constructors that return arrays

## Problem

Measured 2026-12-26 on 2fea01520c: of the 366 element accesses in Octane's box2d, 151 were those of proven arrays, and 112 never run. The rest had
three causes:

1. The analysis let every built-in function read and write the properties of all its arguments, and so run their accessors with any value.
   box2d hands its instances to `apply`, and its prototypes to `Object.defineProperty`. So the setters of its contact ids got "any value", which
   went on into indexes, vertices and impulses.
2. box2d makes its arrays of numbers with `new Vector_a2j_Number(n)`, a function of its own that returns an array. The analysis took the result
   for the array or the object that `new` made.
3. `new Array(1, true)`, an array of its arguments, was no proven array.

## Implementation Plan

1. `analysis/object-flow/conversions.ts`: `accessedBy` says what a built-in reads or writes the properties of, beside `convertedBy`, which says what
   it converts. `call` accesses nothing, `apply` its list, `defineProperty` its descriptor, `push` its receiver.
2. `program-flow.ts` `construct`: where a function never names `this` and returns only objects, `new` gives only those.
3. `array-makers.ts` and `proven-array-making.ts`: several arguments of `Array` are the elements.
4. With better facts, more code turns out to end before some of its stores. Its types leave those stores out, so the lowering must not rely on them:
   `sealed-facts.ts` gives no type to a parameter that no call gives a value. (That `sealed-values.ts` boxes a number which such a store puts in
   place of an instance is on main already.)

Quality: each built-in's effect stands in one place, and no arm is added to the lowering of arrays.

## Acceptance criteria

- [x] All element accesses of box2d that run are proven, except those of its list of start-up functions.
- [x] No stated type is wrong in random programs, and compiled ones answer as node does.
- [x] The other Octane programs do not change.

## Result

Measured 2026-12-26 on a 4-core cloud box:

- 251 of 366 element accesses are proven; three of the others run. box2d falls from 51 to about 45 ms per run (V8 5.2).
- crypto, splay, richards, deltablue, raytrace, navier-stokes and earley-boyer: the emitted Wasm is byte-identical.
- 900 random programs state no wrong type. 188 compiled ones answer as node does, 21 were refused as on the base.

Tests: `tests/issue-9674-accessors-and-arrays.test.ts`.

## On main

The figures above are from 2026-12-26, on branches that never landed by themselves. The change came to main together with
[9658](9658-names-of-one-run.md), which has the figures of 2026-12-31. There, `array-makers.ts` finds the arrays, and `new` of a variable that
holds nothing but `Array` counts too (`namedBuiltIn`). A `var` with an initializer that each read comes after does not start as undefined.
