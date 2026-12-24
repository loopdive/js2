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

1. `src/shared/typeof-comparison.ts` takes a `typeof A == "tag"` apart, in either order; `realm/ambient-typeof.ts` and
   `dom/dom-operation-census.ts` each did that on their own and use it now. A new module `store-where-missing.ts` recognizes the statement at the top of the file, with `typeof` or with `!A.b`.
   Names, properties and statements ask it; none of them looks at the syntax itself.
2. **Names:** a `var` in such a statement counts like one in a statement of its own: undefined only before it.
3. **Properties:** after the statement, the object has the property. Other than after `A.b = v;`, an earlier value may
   still be there. `PropertyValues.settle` gets told which of the two holds, where it had a flag.
4. **Statements:** the store is not walked where the analysis knows that the condition is false. What it knows only
   grows, so a store that turns out to be possible is walked in a later round. A built-in counts as possibly missing,
   since an older engine may lack it: a polyfill is walked.
5. Reading a `var` too early no longer makes it undefined for the code after its statement.

**Quality:** one place knows the syntax, no second notion of a certain store, no file above 400 lines.

**Correct where** a store can fail or the value comes from elsewhere: accessors, frozen objects, prototypes that have or
get the name, `delete`, a condition and a store that mean two objects, code that runs before the statement. Each has a
program in `start-up.js` that also runs.

## Results (2026-12-24)

- `raytrace`: 88 of 165 calls have one known target. The others are 72 calls in code that never runs, 4 that really have
  several targets and one hook that a benchmark can leave out. Every call of the ray tracer that runs and has one target
  is known. The other Octane programs and Acorn give the same figures as before.
- Correct at run time: five Octane programs (3,514 places) and 576 programs of test262 (30,312 places). One wrong claim is
  older: `Map.prototype.getOrInsert` is in the list of built-ins, and Node 22 lacks it.
- Tests: `tests/issue-8869-object-flow.test.ts` runs the programs of `start-up.js` and `layouts.js` against their claims,
  `tests/issue-8944-object-flow-in-compiler.test.ts` pins the fields and the call targets.

**Review with fresh context:** 56,000 random programs and about 130 written by hand. Found and fixed: a crash on
`A.__proto__ = {}` at the top of the file (older), polyfills whose body counted as code that never runs, a prototype with
a property `Infinity`, and the third copy of the `typeof` comparison. Kept: `topStatementOf` in `clock.ts`, because the
moments of that clock are those statements.

**Known gap, older:** a built-in called under a computed name, such as `Object["free" + "ze"](a)`, does not count as one
that can freeze `a` or change its prototype.
