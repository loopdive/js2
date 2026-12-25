---
id: 9364
title: "Prepared path: f.apply(x, arguments) builds an arguments object only to read it back"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [7560, 7562, 9328]
related: [8900]
---

# #9364: pass the arguments on

## Problem

`this.initialize.apply(this, arguments)` is how prototype.js's `Class.create` makes each object of Octane's raytrace. Of the
program's time, 45 % is in that call: it copies the arguments into an object, passes the object to the built-in caller, and
`apply` there reads its length and every element back as properties into a new vector.

## Implementation Plan

- `forwarded-arguments.ts` finds the arguments objects of a function that nothing but the list of one `apply` reads, outside
  every loop (a second call could tell a new object from the old one).
- `dynamic-prototype-methods.ts`: the arm of `Function.prototype.apply` stands beside that of `call`. It calls with the vector
  the entry took. The other arm, a method `apply` of the program or a proxy, makes the object there and calls as before.
- `dynamic-value-legalization.ts` drops the creation that moved.

Nothing the program can see changes: the length and the elements of an unread arguments object are its own data properties,
so reading them runs no code, and the callee gets a copy of the vector for its own `arguments`.

Acceptance: the answers agree with Node for each kind of target, raytrace is faster. Quality: the call with a vector is the
existing `callWithList`; the analysis is its own module.

## Result

2026-12-25, Node 22, on #9328, interleaved, least time of 18: raytrace 59.0 to 30.3 ms per run.

A review with fresh context ran about 540 results against Node and found no wrong one. Left open: the test for a null vector is
also emitted where the function has a formal, whose vector is never null.
