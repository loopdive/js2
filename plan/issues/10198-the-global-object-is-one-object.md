---
id: 10198
title: "A store into the global object counts as a store into every object of the language"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: globalThis
goal: performance
related: [9417, 9943, 10174]
---

# #10198 — The flow knows the global object as one object

## Problem

Only an audit (#9067) had an object for `globalThis`. For the compiler it was an open value, which can be any object of the
language. So `globalThis.program = f` was a store into `Object.prototype` and all other built-ins too: each object then
had a `program`, each read under a computed key could find `f`, and what a call of that value got was handed out.

One such line in the build of Acorn that the comparison page runs ended every proof about `String.prototype` (#10174).

## Implementation Plan

- `object-flow/built-ins.ts`: `globalObject` is the object `globalThis` with and without an audit. Nothing uses the node
  that it took for the open value, so it is a getter.
- `object-flow/program-flow.ts`: what a store puts in the global object goes to code outside the file at once. A store
  by name (`program = f`) did so before, also in an audit.
- `object-flow/outside.ts`: `mayChangeGlobal` asks that object. It shares `#isUntouched` with `leaves` (#10174).
- `object-flow/objects.ts`: `gained` is `added` without what the object inherits: a new property of `Object.prototype`
  replaces neither `parseInt` nor `String.prototype.trim`. A name that even the global object need not have can be one of
  `Object.prototype`, so a read goes on there.
- `object-flow/names.ts`: `inherited`, what the prototypes of the global object give for a name. A name that the file
  stores in the global object can also find that, once the property is deleted, and `delete name` is such a deletion. A
  `var` or a function of a script can take the place of a property of the language, so a read finds an open value too.
- `classes/sealed-facts.ts`: a sloppy function that is called without an object has the global object as `this`, which a
  direct call does not pass. It took such a `this` for bound, now that it is an object.

Code quality: no second way to describe the global object remains. `isUntouched` and `gained` are parts of functions that
were there.

## Acceptance criteria

- A store into the global object, by any way, gives no other object a property, and the flow still answers that
  `String.prototype` keeps its methods.
- Programs that change the global object, or what it inherits, answer as in Node on both memories.

## Result

Measured 2026-12-27 on the build of Acorn that the comparison page runs, Node 25.9:

| | before | after |
| --- | --- | --- |
| the flow over the program | 3.9 s | 0.8 s |
| `String.prototype` keeps its methods | not proven | proven |
| module, before Binaryen | 2.43 MB | 2.04 MB |

Acorn itself does not get faster yet: 250 parses took 7.02 s before and 7.05 s after on WasmGC, 7.75 and 7.64 s on linear
memory (minimum of alternating runs, the noise is larger than the difference).

Lodash reads `Array`, `Object` and others off the global object, and the analysis now follows them: 490,000 calls instead
of 260,000, about 6 s instead of 5, far below the limit of 2 million. Acorn's own file `acorn.js` takes 1.2 million calls
before and after.

A replaced function of the language under a key that is not spelled (`globalThis[k] = f` with `k` = "parseInt") still stops
at run time, as before. So does `function parseInt() {}` of a script that is read as `globalThis.parseInt`, and a `var`
of a script that is read as `this.x` in a function which also instances have as a method.
