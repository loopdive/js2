---
id: 9007
title: "IR path: Object.create with a function as the prototype stops the program"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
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

## Result (2026-12-24)

- An object whose prototype is a function is the linked object that #8596 made for a proxy
  (`src/ir/program/prototype-chain-links.ts`): `js.object.create-linked` already takes any value as the link. No second
  creation, and every reader follows the link by the proxy's internal methods.
- `new F` with a function or a proxy as `F.prototype` makes one, too. Before, both stopped the program.
- `instanceof`, `isPrototypeOf` and `Function.prototype[Symbol.hasInstance]` share one walk (`inheritsFrom`), which asks a
  proxy's [[GetPrototypeOf]]. `isPrototypeOf` had its own copy, now gone.
- `hasOwnProperty`, `propertyIsEnumerable` and `Object.hasOwn` ask a proxy's [[GetOwnProperty]] since #9086, an heir of a
  function's too.
- The linked object needs the proxy carrier. A program gets it where its source gives a function as a prototype
  (`src/ir/objects/function-prototypes.ts`): by a function's name or expression, `Function(…)`, `Function.prototype`, or a
  call of `getPrototypeOf`; and where it reads `Object.create` as a value and names `getPrototypeOf`, as esbuild's
  `__toESM` does (`__create(__getProtoOf(mod))`). The unchanged prelude of a CommonJS bundle runs.
- Size, unoptimized WasmGC, 2026-12-24, against main `26ca5251`: a program that gets the proxy carrier only for this grows,
  `Object.assign(Object.create(Object.getPrototypeOf(o)), o)` from 169 to 213 KB, a small `F.prototype = P` from 50 to
  107 KB. The prototype may be a function there, and the program stopped before if it was. A proxy program with six
  `instanceof` grows by 7 %.

Left out: `Object.setPrototypeOf(o, f)` on an object that exists, whose representation cannot change; a function that comes
into `F.prototype` or `Object.create` through a parameter, a property or a later assignment, in a program without a proxy.
Both stop as before. So do `for`-`in`, `JSON.stringify`, `String(o)` and `Object.freeze` of such an object, which have no
answer for any proxy yet.

## Review

A review with fresh context found no wrong answer. Corrected since: the aliased statics of a real esbuild bundle; the names
of functions are collected in the pass that visits every node, not by a walk per use; one helper reads a proxy's own
descriptor. Kept: `inheritsFrom` stays in `dynamic-function-operations.ts`, because it uses that module's
`functionChainAnswer`, and `isPrototypeOf` already imports it from there.

`tests/issue-9007-function-as-prototype.test.ts` holds eight programs that agree with Node.
