---
id: 8558
title: "a[k]() does not pass the array as this"
status: ready
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: m
feasibility: medium
task_type: bugfix
area: codegen
goal: core-semantics
related: [4625]
---

# a[k]() does not pass the array as this

Measured on main 6609241946 with `target: "standalone"`. "Ordinary" is `compile(...)`, "legacy" is the same with
`experimentalIR: false`, "Prepared" is `compilePreparedBenchmark(...)`.

## Problem

```ts
const a: any[] = [1, function (this: any) { return this[0]; }];
a[0] = 6;
let k = 1;
a[k]();                                                       // JS: 6, ordinary and legacy throw

const b: any[] = [function (this: any) { return this === undefined ? 3 : 4; }];
b[0]();                                                       // JS: 4, ordinary and legacy 3
```

The function gets `undefined` as `this`. Declared as `any` instead of `any[]`, the first program is right, and so is
`o["f"]()` on an object. Prepared is right in the programs it takes.

## Implementation Plan

Find where a call of an element of a typed array is lowered to a call of the plain function value, and pass the array as the
receiver there, as the `any` route does. #4625 did the same for string-literal keys. A function that does not use `this`
should cost nothing more. Done when both programs are right on all paths.

Semantic fixes to the old direct-AST path are frozen (`plan/method/ir-only-development-freeze.md`). First find out which of these
programs the ordinary path lowers through the IR or shared code, and fix them there. The rest needs a decision of the owner.
