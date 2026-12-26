---
id: 9664
title: "The classes of a three.js scene keep general objects"
status: in-progress
sprint: current
created: 2026-12-26
updated: 2026-12-26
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

## Implementation Plan

Each place is answered where the fact belongs, and none gets a list of names of three.js.

- `object-flow/conditions.ts`: `mayHold`, next to `decided`. It only leaves out what no value found so far reaches, which stays right
  while the analysis goes on: values are only added. Used by `Evaluation.decided`, so `if`, `?:` and `&&` ask one place.
- `classes/sealed-callables.ts`: `ofParent` is the one answer to what `super(…)` runs: a body, nothing, or unknown. It replaces the
  lookups of `constructorOf`, `hasCallableParent` and `superCall`.
- `classes/general-uses.ts`: a read through `super` of a spelled key that runs no accessor does not look at `this`.
- Places 2 to 4 follow on the same branch, with their plan here before the code.

### Acceptance criteria

- The programs of `tests/issue-9664-scene-classes.test.ts` answer as in the JS engine, the claims of the facts hold at run time, and the
  classes named there have structs.
- A name that another part of the program can create (a plain store, the global object, `Object.prototype`) keeps its branch.
- Code quality: no second lookup of a parent's code, no second walk over conditions, no function over its size budget.
