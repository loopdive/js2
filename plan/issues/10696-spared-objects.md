---
id: 10696
title: "Vectors and colours that only carry numbers between functions are heap objects"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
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
- Two changes also reach `inlineSmall`: `canCopy` lets a function with variables into a loop if it writes them before it
  reads them, and `inline-cfg.ts` takes a block that throws as an arm of an `if`.

### Acceptance criteria

- No vector or colour in raytrace that only another step of the arithmetic reads; at least 10 % faster on both backends.
- Every other program of `check:speed` takes as long as before.
- Random programs with objects answer like Node on both backends.
- One concern per module, no second copy of a predicate, no function over 100 lines.

## Results

Raytrace, `-O4`, best of 3 processes, Node 25 on an x64 cloud box, 2026-12-31, against main 87027bf27b:

| | main | after | by hand |
| --- | --- | --- | --- |
| WasmGC, ms per picture | 0.52 | 0.44 | 0.36 |
| linear memory, ms per picture | 0.56 | 0.46 | 0.37 |
| objects per picture | 70,308 | 42,337 | |
| WasmGC module, bytes | 167,359 | 174,590 | |
| linear module, bytes | 261,684 | 260,244 | |

V8 takes 0.55 ms (2026-12-25). `check:speed` against main: raytrace 1.15 times as fast, crypto and deltablue within 2 %,
Acorn, richards, navier-stokes and splay the same code. The pass takes 0.9 % of the time to compile deltablue.

Left: `IntersectionInfo` with its first colour (about 27,000 objects) and boxed numbers (3,700).

## Review

An agent with fresh context compared about 1,500 programs with Node and found no wrong answer, but a crash (a body made of
several blocks kept the number of values of the callee, so ids were given twice) and a compile that took 22 s in the
place of 3 s for 300 variables (each took a round of its own). Both are fixed, the second one takes 4 s now. The conditions
that it found without a test have one, or are gone where they changed nothing. The second table of places is replaced by
`packed/places.ts`. Not changed: `emitIfElseValue` keeps its two flags as parameters, because six callers in other
modules give the first one.

Tests that read the code of a function now keep the objects they give it. Otherwise the function has no body left.
