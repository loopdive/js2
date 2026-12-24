---
id: 9007
title: "IR path: Object.create with a function as the prototype stops the program"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: object-create, prototypes
goal: ir-full-coverage
related: [8463, 8596, 8372]
origin: "Small programs compared with Node, 2026-12-24"
---

# #9007 — IR path: Object.create with a function as the prototype stops the program

## Problem

```js
function f() {}
const o = Object.create(Object.getPrototypeOf(f));
o.a = 1;
console.log(typeof o, String(o.a), String(o instanceof Function)); // node: object 1 true
```

On the Prepared path this compiles and then stops with `unreachable`; the abort site says `Object.create with a function
prototype`. `Object.create(f)` stops as well. The ordinary path answers `object 1 false`, so its `instanceof` is wrong.
Measured on main `5d460360d`, 2026-12-24, WasmGC, against Node 22.

It matters because bundlers write this line for every CommonJS module that is imported from an ES module (esbuild's `__toESM`):

```js
target = mod != null ? __create(__getProtoOf(mod)) : {};
```

When the module's export is a function, `__getProtoOf(mod)` is `Function.prototype`. A bundle that imports a CommonJS
module exporting a function stops there. With an object as the export, the line is right.

## Cause

`src/ir/program/dynamic-object-statics.ts`, case `"create"`: the prototype may be an ordinary object, `null` or a proxy. For a
function it writes the abort, because a function is not an ordinary object and the realm's creation takes only those.

## Implementation Plan

1. Give the new object a link to a function value, as #8596 did for a proxy. Look at `js.object.create-linked` first: if its
   link can carry any object, extend it instead of adding a third way to create an object.
2. Reading, `in`, `for`-`in`, `instanceof`, `Object.getPrototypeOf` and `isPrototypeOf` must follow that link to the function's
   own properties and on to `Function.prototype`.
3. The same answer must serve `Object.setPrototypeOf(o, f)`; check what that does today.

## Acceptance criteria

1. The program and `Object.create(f)` answer as Node does on WasmGC and linear memory.
2. A bundle with `__toESM` around a module that exports a function runs.
3. Quality: one linked creation for proxies and functions, no arm per reader.
