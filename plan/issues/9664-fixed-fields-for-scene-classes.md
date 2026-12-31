---
id: 9664
title: "The classes of a three.js scene keep general objects"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9150, 9547, 9589]
related: [9611, 9631, 9656]
---

# #9664: The classes of a three.js scene keep general objects

## Problem

`Object3D`, `Scene`, `Group` and with them `Matrix4`, `Vector3`, `Quaternion` and `Euler` get no structs. Updating the matrices of a
scene takes 38 ms on WasmGC, V8 takes 1.9 ms (2026-12-26, branch of PR 9427). With the places below taken out of the source by hand it
takes 6.6 ms.

1. `if (typeof __THREE_DEVTOOLS__ !== "undefined")` hands objects to code that only a browser has.
2. `Object.defineProperty(this, "id", { value })` and `Object.defineProperties(this, { … })` count as general uses of `this`.
3. Functions that a constructor makes (`rotation._onChange(…)`).
4. Objects in messages: `error("…", object)` ends in `"THREE." + params.shift()` and `params[0] += …`.
5. A parent without a constructor and fields (`EventDispatcher`) is not a sealed class, so none of its heirs is.
6. `super.toJSON(meta)` counts as a general use of `this`.
7. `var X = class _X { … }`, which only a bundler writes.

## Implementation Plan

Each place is answered where the fact belongs, and none gets a list of names of three.js.

- Place 1 and the text of a struct (`+`, `+=`): main answers them since #10051 and #10199, so nothing of this issue is left there.
- `classes/sealed-callables.ts`: `ofParent` is the one answer to what `super(…)` runs: a body, nothing, or unknown. It replaces the
  lookups of `constructorOf`, `hasCallableParent` and `superCall`.
- `classes/general-uses.ts`: a read through `super` of a spelled key that runs no accessor does not look at `this`.
- Place 2, `object-flow/own-definitions.ts`: a definition on `this` whose descriptor is known gives a field of the class, with its
  attributes in `StartOrder.hidden`. Everything else about descriptors stays general.
- Place 4, printing. The console library reads objects reflectively, which no struct can answer. Rather than a second formatter for
  structs, the compiler gives the library one function, the view: for a struct an ordinary object with the same prototype, fields, order
  and attributes, made only while it prints.
  - `object-flow/printing.ts` and `text-methods.ts` say which objects reach a print call, whether the order of their fields is one, and
    which methods the text of an object could call (`toJSON` only if a text of the program has `%j`).
  - `classes/sealed-printing.ts` builds the view, `stdlib/console/structs.ts` uses it. A program without printed structs gives none.
  - The assumption `keepsBuiltIns` (`object-flow/known-types.ts`): every library in the program is proven to leave the built-ins as they
    are, so `console.log` is the library's own. The proof (`scripts/lib/library-proof.mts`) takes the view for a function that changes
    nothing: it is the compiler's, and its code only reads.
  - Code of the program that printing runs keeps its objects general: conversion methods, getters under `%j` or of an error, a class
    name that the program stores. Under `%j` a `toJSON` gets the key, so everything printed stays general beside one.
- Printed arrays: a proven array with a vector takes undefined for a hole, which Node prints differently. An array that is printed and
  stores undefined gets the form `dense` (`array-forms.ts`): its vector has no holes, and whatever would leave one goes to the second
  array that the growing form has already. The view then knows both without a test on any read or write below the length.
- Place 3, functions in constructors: a body for direct calls is a further body of the same source, so the functions in it need
  identities of their own. `isFurtherBody` on the resolver makes `allocateLoweredLiftedFunctionArtifact` derive them, as it does for other
  cloned closures. `sealed-callables.ts` (`hasOneUnit`) names the kinds that may have several: plain functions and arrows.
- Place 7 stays for later: the source of three.js declares its classes.

### Acceptance criteria

- The programs of `tests/issue-9664-scene-classes.test.ts` answer as in the JS engine, the claims of the facts hold at run time, and the
  classes named there have structs.
- A name that another part of the program can create (a plain store, the global object, `Object.prototype`) keeps its branch.
- Code quality: no second lookup of a parent's code, no second walk over conditions, no function over its size budget.
- Printed text equals Node's (`tests/issue-9664-printed-structs.test.ts`), and a constructor that makes functions behaves as in the JS
  engine (`tests/issue-9664-functions-in-constructors.test.ts`).

## Result

All nine classes of the scene have structs, with the source as it is. Median of the second half of 1.5 s, same result as V8, Node 25.9
(2026-12-31, on main f1651b61cb):

| | main | this change | V8 |
| --- | --- | --- | --- |
| scene, WasmGC | 28.5 ms | 3.2 ms | 1.9 ms |
| scene, linear memory | 24.1 ms | 2.2 ms | 1.9 ms |
| matrix, WasmGC / linear memory | 0.81 / 0.98 ms | 0.82 / 0.98 ms | 0.8 ms |
| vector, WasmGC / linear memory | 1.67 / 2.34 ms | 1.75 / 2.35 ms | 1.6 ms |

A format that the program puts together so that no text of it shows the `%j`, for a struct with `toJSON`, throws and says so. An object that is a key or a value of a printed `Map` stays general.

Each printing call has a function of its own with one arm for each class that it can print. 200 calls that print 40 classes compile in
23 s instead of 14.5 s; calls could share the function.
