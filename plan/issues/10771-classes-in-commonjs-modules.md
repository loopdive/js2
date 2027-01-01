---
id: 10771
title: "Structs: the classes of a module that a bundler puts into a function"
status: done
completed: 2027-01-01
sprint: current
created: 2026-12-31
updated: 2027-01-01
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9658, 10754]
layer-budget-allow-middle:
  count: 268
  reason: "2027-01-01: two new facts that no older code had in part: which function a helper runs once (single-runs.ts) and what a body does before any function of it can run (first-calls.ts). Four older rules now ask them instead of having cases of their own."
---

# #10771 — The classes of a module that a bundler puts into a function

## Problem

esbuild runs a CommonJS module, and an ECMAScript module that a CommonJS one asks for, through a helper:

```js
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var require_vec = __commonJS({ "vec.js"(exports) { var Vec = class _Vec { … }; exports.Vec = Vec; } });
```

To the compiler that is a method of a literal that a parameter calls, so its classes could exist many times. None had a
struct, and every access took the way of a dynamic object. The bundles of "Are We Fast Yet" needed 10.7 times as long as V8
(geometric mean).

## Implementation Plan

One question per module, each asked by several older rules:

- `object-flow/single-runs.ts` (new): whether a function runs once at most because a parameter of a helper lets no second
  call through. It proves the shape instead of knowing esbuild's text: one call reaches the function; `latch || f(latch =
  { … })` or `latch && f(latch = 0)` guards it; the helper itself runs once with that function; what opens the latch again
  (`catch (e) { throw mod = 0, e; }`) ends the file. `Contexts.isOnlyOne` and `names-of-one-run.ts` ask it.
- `object-flow/first-calls.ts` (new): the statements of a body before any function that it creates can run or get out.
  `stores-found.ts` used to say that a function reads what is there when it is made, so a class that another one above it
  uses counted as possibly undefined. It now reads what is there when the first function can run.
- `start-up.ts`: `(() => { … })()` is start-up code as `(function () { … })()` is. esbuild's format `iife` writes that.
- `names-of-one-run.ts`: also the names of a pattern (`var { Vec } = require_vec()`), and numbers, in a typed global. The
  facts count values, and the lowering can have the number as a dynamic value: `stores-into-proven.ts` converts it.
- `sealed-facts.ts`: `new` of a class that may be missing is a direct call behind a test (`mayBeNullish`), as method calls are.
- `sealed-callables.ts`: a class with neither fields nor a constructor runs that of its parent. `new` of it was dynamic.
  A property name that a class uses is no name from around it (`isFromAround`).
- `conversions.ts`, `listed-names.ts`: `Object.getPrototypeOf` and `getOwnPropertyDescriptor` hand out nothing that an object
  holds, and a number has no names. esbuild's `__toESM` and `__esm` need both.
- `sealed-constructors.ts`: in a module of a helper, the class and its instances come from one call, so a method counted as "there
  only once it is stored", and each call of it asked. Whether it is there is now asked for the moment of the first instance.
- Done when bundles of esbuild (plain, minified, as an ECMAScript module) have the structs of the same program without a
  bundler, and programs that call such a module twice, early or again after an exception answer as in the JS engine.

## Result

Time in ms on the unchanged bundles of runtimes.js.org, best of two runs, 2027-01-01, on main 5dd054dc51 with #10754:

| Program    | Before | Now | V8 (Node 25) |
| ---------- | -----: | --: | -----------: |
| havlak     |   3887 | 677 |          201 |
| richards   |   3878 | 439 |          128 |
| nbody      |   4788 | 107 |           82 |
| cd         |   1774 | 292 |           95 |
| storage    |    913 | 229 |           98 |
| json       |    737 | 239 |           68 |
| deltablue  |    369 | 121 |          101 |
| mandelbrot |    138 | 134 |          141 |

The geometric mean against V8 falls from 10.7 to 2.1 times.

Tests: `tests/issue-10771-commonjs-modules.test.ts` (bundles of esbuild, 24 programs that try to run a module twice, both
helpers that esbuild has had, heirs without code), `tests/issue-10771-before-first-call.test.ts` (30 ways to get to a
function before the class it uses is there, each in a plain function and in a module) and
`tests/issue-10771-numbers-in-globals.test.ts` (25 ways to store a number, or something else, each in both settings).

Two older tests name one more struct each: an heir without code of its own (`issue-10154`), and a class whose variable is
set to null later (`issue-10400`), since a callee that may be undefined or null is tested now instead of refused.

## Review

A reviewer without the author's context ran about 190 programs, 2027-01-01. Four faults, all fixed and in the tests:

1. A number in a typed global did not compile where the lowering had it as a dynamic value (`list.length`,
   `"…".split(" ").length`, a pattern, a `for … of`). Every store into such a name now converts.
2. A class's own name was not counted as a way to its code: `var A = class _A { static one = new _A() }` runs the
   constructor before the statements below.
3. A helper that runs other code between its test and its store (`mod || (before(), run(…))`) let a module run twice. The
   call must now be the first thing that is evaluated behind the operator.
4. `throw mod = 0, report(e)` runs code after the module may run again. Only names of the caught exception pass now.

Quality: two stores into globals became one (`storeIdentifierWrite`), `mayBeNullish` replaces four copies, a name of a list
is found by `nameInList` alone, a cast and stale comments are gone, and names that said the same in several ways are one.
Kept: the state `#kept` in `stores-found.ts`, because classes and functions nest in the statements that the walk visits.

A second review looked at the last rule alone (methods are there when the first instance is) and found no fault.
