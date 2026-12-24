---
id: 9117
title: "One struct and one typed body for each class that a start-up helper makes"
status: in-progress
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: l
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 8948, 9045, 9083, 9099]
assignee: "ttraenkler/claude-octane"
---

# One struct and one body for each class that a helper makes

## Problem

raytrace makes all its classes with one function text:

```js
Class.create = function () { return function () { this.initialize.apply(this, arguments); }; };
```

Since [9083](9083-prototypes-that-a-helper-sets.md) the analysis tells the classes apart, but constructors, facts and
bodies are kept by declaration. One declaration is 13 constructors here, so none gets a struct and no call is direct.
[9083](9083-prototypes-that-a-helper-sets.md) ends with the plan and a rewrite by hand: 49.9 ms, 13.5 ms with structs.

## Implementation Plan

One mechanism: a constructor and a function with a typed body are *function objects* of the analysis (a declaration plus
the start-up call that made it). A declaration with one function object is the simple case of the same code.

- `analysis/object-flow/`: an object's origin names its context; `Evaluation` keeps the value of an expression for each
  context next to the joined one (`valueHere`); layouts are keyed by the object. `steady.ts` (new): expressions such as
  `Geometry.Vector.prototype.add` that give one object for good.
- `classes/sealed-facts.ts`: a *view* is what holds in some code: one for the whole source, one more for the body of each
  function told apart. `sealed-constructors.ts`, `sealed-places.ts`, `sealed-invocations.ts` (new) are split out of it.
- `classes/sealed-invocations.ts`: the forms of a direct call: `o.m(…)`, `f.call(t, …)`, `f.apply(t, arguments)`, and a
  steady callee. Arguments that are handed on are further parameters of the body, so there is one body and not one for
  each argument count.
- `classes/sealed-program.ts`: a function told apart gets a derived unit (`sealed-body`) that only direct calls reach; the
  function object keeps the generic body.
- `new C(…)` runs the typed body directly.
- `classes/sealed-addends.ts` (new): `+` on an instance is a direct call of the `toString` its class keeps.

**Quality criterion:** no name of a program in the code, no second path for functions told apart, no module above about 400
lines. **Reuse:** the views replace the maps that `sealed-facts.ts` kept by declaration.
**Correctness:** `tests/helpers/sealed-claims.ts` compares every claim, also those of each context, with a run.
