---
id: 10933
title: "Two calls that trap: a private field's function assigned again, a mixin applied twice"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
goal: correctness
related: [9173, 8385, 8901, 9637]
---

# #10933 — Two calls that trap

## Problem

Both programs end with the WebAssembly trap `unreachable`, on both backends (main 5f209a9944, 2027-01-01):

```js
class Q { #f = (x) => x + 1; set(g) { this.#f = g; } run() { return this.#f(2); } }
const q = new Q(); q.run(); q.set((x) => x * 10); q.run();

const Mix = (B) => class extends B { m() { return super.m() + "x"; } };
new (Mix(Mix(class { constructor() { this.v = 1; } m() { return "a"; } })))().m();
```

## Implementation Plan

- **The private field.** `known-closures.ts` gives a closure whose every call it follows a contract of its own: here a number
  in, a number out. `lowerCall` uses that contract. But `lowerExpr` asks for the forms of a private name and of `super` first, and
  those call through the dispatcher, which does not know the contract. `lowerResolvedReferenceForm` now leaves such a call to
  `lowerCall`, which reads the callee as before. `super.f(2)`, where the program stores the closure on the prototype, trapped for
  the same reason.
- **The mixin.** `Functions.constructParent` keeps the classes whose parents are making an object, so that `P = class extends
  P {}` in a loop ends. It kept the class by its source, so the class that the second call of `Mix` made counted as the one
  that the first call made, its parent's constructor as never run, and the code of that constructor as not needed. It now
  keeps the class by its result, which is one per call that the analysis tells apart. Each class then counts once for an
  object, however many ways lead to it: with `if (test) D = Mix(D)` twelve times there are more ways than a compile can walk.
- Done when both programs and their relatives answer as in the JS engine on both backends, and a class that extends itself in
  a loop still compiles.

## Result

`tests/issue-10933-calls-that-trapped.test.ts`: nine programs on two backends. Of the first 14 rows, eight fail without the
change; the others guard the neighbours. `lowerResolvedReferenceStatement` is six lines shorter.

## Review

A reviewer without the author's context ran about 80 cases in 20 programs and found no wrong answer, but a compile that did
not end: eleven times `if (test) D = Mix(D)`. The rule that each class counts once for an object came from that. Eleven
classes written out one after another (`if (test) D = class extends D {…}`) did not end on main either; they now take
5 seconds.
