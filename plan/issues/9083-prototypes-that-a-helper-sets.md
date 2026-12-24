---
id: 9083
title: "Prototypes that a start-up helper sets are known, and so are the methods on them"
status: in-progress
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 8948, 9045]
assignee: "ttraenkler/claude-octane"
---

# Prototypes that a start-up helper sets

## Problem

[9045](9045-direct-calls-on-sealed-instances.md) calls a method directly where every receiver finds it on its prototypes
before the first instance exists and for good (`keptKeys`). deltablue sets the prototypes of its constraints in a helper:

```js
Object.prototype.inheritsFrom = function (shuper) {
  function Inheriter() {}
  Inheriter.prototype = shuper.prototype;
  this.prototype = new Inheriter();
  this.superConstructor = shuper;
};
UnaryConstraint.inheritsFrom(Constraint);
```

The analysis takes a store in a function's body for one that can happen at any time, so each constraint seems to inherit
from its first prototype too, and `new Inheriter()` counts as one of many objects. At the branch point (9d030ea3a2) none
of the four constraint constructors keeps a method.

## Implementation Plan

All in `src/ir/analysis/object-flow/`, except for the last two points.

- `start-up.ts` (new): the shape of start-up code. Which statement evaluates an expression for certain, whether a call of
  a function always reaches one of its statements, whether a statement makes one call.
- `clock.ts`: a moment is a statement at the top of the file plus a fraction. The function that the statement calls runs
  its own statements in order within it (`inOrder`). What the statement itself stores comes after all of them. Where the
  statement makes several calls, their order is not told: all that they store is there when the statement ends.
- `evaluation.ts`: the body of a function that has a context of its own (`contexts.ts`: one call of start-up code) is
  walked with the statement that calls it, not after the file.
- `stores.ts`: a store in such a body is certain where the call is (it calls this function and no other), and no
  statement before it can return.
- `functions.ts`: the object of `B.prototype = new A()`, and of `new F()` in a helper where `F` does nothing, is an object
  of its own (`HEIR`) and not one of the constructor's instances: it is the only one where its place runs once, and the
  constructor can still have a struct. `Object.create` gives one object for each call too.
- `sealed-facts.ts`: a prototype that never has the key need not be the only one of its place; the function that a key
  finds is read at the moment of the first instance.
- `sealed-callables.ts`, `sealed-calls.ts`: a receiver that has no such method gets an arm that throws. deltablue's
  `OrderedCollection` holds variables and constraints, so its calls have both kinds of receivers.
- **Check:** `tests/helpers/sealed-claims.ts` compares the prototype of every instance, each kept key and the function of
  each call with the run, over the Octane programs and over random programs of prototypes set in all these ways.
- **Quality criterion:** no name of a helper in the code; no module above 400 lines; the special cases for a store at the
  top of the file and one in a helper are one path.
