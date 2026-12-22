---
id: 8470
title: "Prepared IR path: `super(…)` calls a parent made with `bind` instead of constructing it"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
parent: 7838
related: [8167, 8337, 8340]
---

# #8470 — Prepared IR path: `super(…)` calls a parent made with `bind` instead of constructing it

## Problem

`superConstruct` (`src/ir/program/dynamic-class-heritage.ts`) takes a bound function for a source function, since both
have a source closure's layout, and calls it. Its bound `this` then receives the parent's writes. Found in the review
of PR 8484 (2026-12-22, head 474d83a909, standalone Prepared path):

```js
var t = {};
function Q(a, b) { this.s = a + "/" + b; }
var X = Q.bind(t, "b");
X.prototype = {};
class B extends X { constructor(...a) { super(...a); } }
new B("c").s; // node: "b/c"; Prepared: undefined, and t.s is "b/c"
```

With a bound class as the parent it throws a TypeError where node constructs. Older than #8337; the spread plays no
part.

## Direction

A bound function's [[Construct]] (§10.4.1.2) is its target's, with the bound arguments first and new.target unchanged.
`unwrapConstructor` (`src/ir/program/dynamic-bound-construction.ts`) does that walk for `new` and `Reflect.construct`.
