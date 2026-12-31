---
id: 10696
title: "Vectors and colours that only carry numbers between functions are heap objects"
status: in-progress
created: 2026-12-31
updated: 2026-12-31
priority: high
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
language_feature: objects
goal: performance
sprint: current
horizon: m
es_edition: ES5
assignee: ttraenkler/claude
related: [8530, 9568, 9609, 9936]
loc-budget-allow:
  # 2026-12-31: a property of `if` belongs to its declaration.
  - src/ir/core/nodes.ts
---

# #10696: No object that only carries numbers from one function to another

## Problem

Octane's raytrace makes a new object for each step of its arithmetic:

```js
var dst = Vector.prototype.subtract(ray.position, this.position);
var B = dst.dot(ray.direction);
```

Counted on main c3ff185da4, 2026-12-31, WasmGC `-O4`: 70,308 objects per picture, 26,298 of them vectors and 25,042
colours. Rust has none of them on the heap. `passes/scalar-instances.ts` (#9936) removes an instance that stays inside of
one function. Here one function makes it and another one reads it, and both are too large for `inline-small.ts`.

Upper bound, measured by writing the arithmetic of raytrace out by hand: 0.52 -> 0.36 ms per picture on WasmGC, 0.56 ->
0.37 ms on linear memory. 0.04 ms of that is the colour that every `IntersectionInfo` starts with, which is not part of
this issue.

## Implementation Plan

A pass of its own in front of `inlineSmall`, for a different question: not whether a callee is small, but whether its copy
spares an object. The copying itself (`BodyCopier`, `applyCopies`), the versions of a function for known objects
(`instance-versions.ts`) and the removal of the instance (`scalar-instances.ts`) exist and are shared.

- `passes/spare-objects.ts`: walks the program, callees first, with the limits for size and place.
- `passes/object-copies.ts`: which calls of a function make an object, or only read one, so that their copies spare it.
- `passes/object-variables.ts`: a variable that holds nothing but new objects of one class (`color = add(color, more)`)
  becomes one variable per field.
- `passes/instance-uses.ts`: what a function does with an instance, taken out of `scalar-instances.ts`, so that it can be
  asked for the answer of a call and for a parameter, too.
- `passes/equal-objects.ts`: a second object with the same contents, for code that cannot tell the two apart.
- `passes/failing-code.ts`: code that ends with a `throw`. An object that nothing but such code hands on is made there. In
  a copy, a call of the function takes the place of such code, where nothing has changed before it.
- `IrInstrIf.fillsCache`: the first use of a constructor looks up its `prototype` and keeps it. Once the object is gone,
  nobody needs the lookup, and dead code may go.

### Acceptance criteria

- No vector or colour in raytrace that only another step of the arithmetic reads; at least 10 % faster on both backends.
- Every other program of `check:speed` takes as long as before.
- Random programs with objects answer like Node on both backends.
- One concern per module, no second copy of a predicate, no function over 100 lines.
