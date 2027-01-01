---
id: 10837
title: "Octane's DeltaBlue: arrays whose elements are instances hold references to structs"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays, classes
goal: performance
sprint: current
related: [9115, 9151, 9480, 10720, 8948, 10795]
assignee: "ttraenkler/claude-octane"
layer-budget-allow-middle:
  count: 77
  reason: "2027-01-01: two kinds of elements are new to the arrays: what proves them, how a value becomes one, and the gap behind a store"
layer-budget-allow-built-ins:
  count: 11
  reason: "2027-01-01: the vector helpers reserve the type of the header, which their third element refers to"
---

# Octane's DeltaBlue: arrays whose elements are instances hold references to structs

## Problem

DeltaBlue takes 0.17 to 0.19 ms per run, V8 0.07 to 0.12 ms (2027-01-01, main ebb6fe0c19). It lives on lists of constraints
and variables. Such a list had a vector of dynamic values, so every element that was read went through a conversion from
`externref`, a test for null, and a cast to the struct that the program needs. With `--experimental-wasm-assume-ref-cast-succeeds`
the program ran 12 % faster on main. Changing the finished module by hand, so that the vectors hold references to the common
header of all structs, gave 23 %.

## Implementation Plan

Target structure:

- **What an array holds** is decided where it is decided for numbers, in `analysis/object-flow/proven-arrays.ts`. Two new kinds
  stand beside `int32`, `number` and `value`: `instance` (structs and undefined) and `instance-or-null` (also null). Only the
  facts about sealed constructors know what becomes a struct, so `provenArrays` takes the question `isStruct`, and `sealedFacts`
  asks for the arrays a second time once the constructors are known. That second run changes no other fact.
- **The type of the element** is a reference to the header that all structs start with. The header's class was derived from the
  first unit of each program. It is now one constant (`core/sealed-header.ts`), so that the vector helpers can name it and nobody
  has to hand it on. This removes `headerShape` and `convertedStructs`. Every kind of array keeps a class of its own, also where
  the structs look the same, because a printed array is known by its class.
- **The helpers on vectors** (`elem-set`, `slice`, `fill`) get a third element beside f64, i32 and externref. The tests which
  element a layout has were written out five times in `runtime/vector-callables.ts` and its users; `vectorElementOf` replaces them.
- **Values of elements** stay in `classes/proven-array-elements.ts`. An array without null stores undefined as the null
  reference. With null in it, the null reference is null, and undefined is an instance without a prototype, as in the slots of
  structs that can have both (`sealed-values.ts`). Behind the end of such an array lies null, not an undefined: only a store behind a
  gap has to fill the gap.

Acceptance: DeltaBlue gains, the other seven programs of Octane lose nothing; arrays with null, undefined and holes answer as in V8;
linear answers the same; no arm is copied for the new kinds.

## Result

DeltaBlue runs 13.5 ±1.8 % faster than main 563c37da64 (24 processes of each in turns on one box, 2027-01-01: 0.142 ms per run).
Richards, RayTrace, Crypto, Splay, NavierStokes, EarleyBoyer and Box2D stay within the noise of the same method.

Nothing here changes an array that the program asks for what no reference can tell: with `concat`, `join` or a hole that a
method passes over, arrays were no proven ones before, and are none now.

`sort` (#10807), `reverse` and `fill` (#10831) work on such arrays as well.

What brought nothing: to hold the two meanings of a null reference apart in the kind of the array only, with a conversion at each
read and store. That gave 8 % instead of 15 %, because each `pop` allocated an undefined.
