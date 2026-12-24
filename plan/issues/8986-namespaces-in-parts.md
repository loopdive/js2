---
id: 8986
title: "Object flow: a namespace that each part of a file starts again keeps its call targets"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 8869]
---

# Known call targets through `if (typeof A == "undefined") A = {}`

## Problem

The analysis of 8944 knows the one function of 22 of the 165 calls in Octane's `raytrace` (main `c83ff4cc18`,
2026-12-24). 67 more are calls of the ray tracer that fail for one reason. Every part of that program starts with

```js
if (typeof(Flog) == 'undefined') var Flog = {};
if (typeof(Flog.RayTracer) == 'undefined') Flog.RayTracer = {};
```

The analysis takes both branches of every `if`. So `Flog` can be undefined for all code, and it can be any of 14 objects
of which only the first ever exists. Each method read through it then can be missing.

## Implementation Plan

1. A new module `store-where-missing.ts` recognizes the statement at the top of the file, with `typeof` or with `!A.b`.
   Names, properties and statements ask it; none of them looks at the syntax itself.
2. **Names:** a `var` in such a statement counts like one in a statement of its own: undefined only before it.
3. **Properties:** after the statement, the object has the property. Other than after `A.b = v;`, an earlier value may
   still be there. `PropertyValues.settle` gets told which of the two holds, where it had a flag.
4. **Statements:** the store is not walked where the analysis knows that the condition is false. What it knows only
   grows, so a store that turns out to be possible is walked in a later round.
5. Reading a `var` too early no longer makes it undefined for the code after its statement.

**Quality:** one place knows the syntax, no second notion of a certain store, no file above 400 lines.

**Correct where** a store can fail or the value comes from elsewhere: accessors, frozen objects, prototypes that have or
get the name, `delete`, a condition and a store that mean two objects, code that runs before the statement. Each has a
program in `start-up.js` that also runs.
