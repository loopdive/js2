---
id: 9002
title: "An array with instances of two classes calls the first class's method on both"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
language_feature: classes, methods, dynamic-dispatch
goal: core-semantics
related: [4295, 8937]
origin: "Small programs compared with Node, 2026-12-24"
---

# #9002 — An array with instances of two classes calls the first class's method on both

## Problem

```js
class A { constructor() { this.x = 1; } m() { return this.x; } }
class B { constructor() { this.y = 2; } m() { return this.y; } }
const list = [new A(), new B()];
console.log(String(list[0].m()), String(list[1].m())); // node: 1 2
```

Ours calls `A`'s `m` on the `B`, which then stops with `TypeError: Cannot access property on null or undefined`. The usual form
fails as well:

```js
const list = []; list.push(new A()); list.push(new B());
for (const o of list) console.log(String(o.m()));
```

Measured on main `5d460360d`, 2026-12-24, `standalone` and `wasi`, ordinary path, against Node 22. The Prepared path is right. TypeScript with
`const shapes: Shape[]` and an interface is right too.

## Cause

Not traced. The likely reason is that the element type of the array is taken from its first instance, so the call has one known
class and never reaches the dispatch by run-time class that #4295 built for untyped receivers. In the Wasmtime backtrace the
failing frame is `A_m`.

## Implementation Plan

1. Find where the element type becomes one class while the array also receives another.
2. Such an element is an untyped receiver and takes the dispatch of #4295. Do not add another one.
3. Test an array literal, `push`, `for`-`of`, an index, and three classes of which one inherits from another.

## Acceptance criteria

1. Both programs answer as Node does on `standalone` and `wasi`, with a root test that fails on main.
2. An array with instances of one class keeps its direct call and its bytes.
