---
id: 9003
title: "A class method replaced through the prototype is not called"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-24
updated: 2026-12-25
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
language_feature: classes, prototypes
goal: core-semantics
related: [7210, 8937]
origin: "Small programs compared with Node, 2026-12-24"
---

# #9003 — A class method replaced through the prototype is not called

## Problem

```js
class A { f() { return 1; } }
const a = new A();
A.prototype.f = () => 5;
console.log(String(a.f())); // node: 5   ours: 1
```

The assignment is silently ignored. Libraries that patch a class, test doubles and polyfills depend on it. Measured on main `5d460360d`, 2026-12-24,
`standalone` and `wasi`, ordinary path, against Node 22. The Prepared path is right. A method that the class does not declare
(`A.prototype.g = …`) works on both paths.

## Cause

Not traced. The likely reason is that a call of a declared method on a receiver with a known class is a direct call, whatever
the program writes to the prototype.

## Implementation Plan

1. Collect the method names the program writes on a class prototype, including `Object.defineProperty`, `Object.assign` and
   computed keys, where every name counts.
2. A call of such a method, on that class or one that inherits from it, looks the method up at run time. All others stay direct.
3. Reuse the existing scan for prototype writes in `src/codegen/class-proto-toplevel-write.ts` if it can answer this.

## Acceptance criteria

1. The program answers 5, also when the write is in a function, comes through a subclass or uses a computed key. A root test
   fails on main.
2. A program that writes to no prototype keeps its bytes.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, its repro `tests/fixtures/closed-issue-repros/9003.js` agrees with Node on standalone (`tests/issue-9516-closed-issue-repros-3.test.ts`).
