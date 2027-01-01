---
id: 10944
title: "Lists, trees and boxes of a program's own classes keep what each maker puts into them"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9637, 9782, 10771, 10808]
layer-budget-allow-middle:
  count: 238
  reason: "2027-01-01: a second run of the object flow that keeps the objects of container classes apart by their makers is an analysis the compiler did not have: who such classes are (holders.ts), which object a method runs for (receivers.ts) and how answers of the second run become answers of the first (types-by-holder.ts)"
---

# #10944 — Container classes

## Problem

A program with one list class of its own makes lists of numbers, of texts and of nodes with it:

```js
class Vector { constructor() { this.storage = []; } append(e) { … } at(i) { return this.storage[i]; } }
```

The object flow has one object for all of them, so `at` gives a value of any of these kinds, and every user of any list works on
values of unknown kind. In "Are We Fast Yet" this is what is left of the distance to V8 in cd (`Vector`, `RedBlackTree`) and
havlak (`Vector`, `Dictionary`, `IdentitySet`).

## Implementation Plan

- `object-flow/holders.ts` finds the classes of this kind in the first analysis: several `new`s make them, and a field that
  methods share holds values of several kinds. What only methods of such a class make belongs to it, as the nodes of a tree do.
- Where there are some, `object-flow/types-by-holder.ts` runs the analysis a second time, with at most eight times the calls of
  the first. `object-flow/receivers.ts` tells the objects of these classes apart by the `new` that makes them and follows a method
  once for each of them, in a context of its own (`ReceiverContext` in `contexts.ts`).
- The second analysis only answers what an expression or a name has. Its objects are translated into those of the first, so
  each class keeps one layout and one code, and no other part of the compiler learns about the second analysis.
- Done when cd and havlak gain, programs without such classes compile to the same bytes and take no second analysis, and
  programs that mix, pass on, inherit and change such objects answer as in the JS engine.

## Result

Milliseconds of the two bundles on V8 (Node 25, best of four, all in turn, 2027-01-01, on top of #10943), which V8 itself runs
in the last column:

| program | without | with the second analysis | the JavaScript in V8 |
| --- | --- | --- | --- |
| cd | 227 | 132 | 86 |
| havlak | 385 | 252 | 176 |

The Wasm of cd grows by 3 KB (1 %), that of havlak by 9 KB (2 %). deltablue and json have such classes too and run as fast as before.
mandelbrot, nbody, richards and storage have none and keep their bytes.

`tests/issue-10944-classes-that-hold-others.test.ts` (22 rows on both backends).

## Review

A review with fresh context compared every type that the second analysis narrows with what 138 random programs really compute,
and found two faults, which are fixed:

- A closure made in a method runs in the context of that method and not in one of its call. The second analysis was asked in the
  context of the call, where such a closure had not run, so its types were too narrow. It is now asked over all runs, and what
  counts is what both analyses say.
- The limit on who made the maker of an object had no effect, so that objects of two classes that make each other multiplied
  until the second analysis gave up. An object is now told apart by its `new` and by one maker. Two makers bring nothing: cd, json
  and deltablue compile to the same bytes, and havlak is no faster.

After that no narrowed type is wrong in those programs, and the second analysis ends in 134 of 138 of them (before in 82). The
findings on quality are fixed: `holders.ts` is in smaller units, and `types-by-holder.ts` has one way to start again.
