---
id: 8443
title: "TS 5.9.3 checker crash: a late-bound Symbol expando whose function writes `this` (Prepared)"
status: backlog
created: 2026-12-22
updated: 2026-12-22
priority: low
feasibility: hard
reasoning_effort: high
horizon: s
sprint: backlog
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [7806, 7824]
---

# #8443 -- TS 5.9.3 checker crash: a late-bound Symbol expando whose function writes `this` (Prepared)

## Problem

On the Prepared path a Script crashes the compiler with `Cannot read properties of undefined (reading 'flags')`:

```js
var c = {};
c[Symbol.iterator] = function () { this.e = 1; };
```

Measured 2026-12-22 on main 999d893268. TypeScript alone crashes as well: `getTypeAtLocation` of the names and `this`
keywords of the two lines, without js2wasm, throws the same error in 5.9.3. The late-bound symbol has no parent, as in
#7806 and #7824.

The write may also sit in a function nested in the assigned one (2026-12-22, on #8431's branch):

```js
var c = {};
c[Symbol.iterator] = function () { return { m: function () { this.x = 1; } }; };
```

A species function whose result writes `this.lastIndex` in its `exec` has this shape. Defined by `Object.defineProperty`
instead, it compiles and agrees with node.

These do not crash: a function that only reads `this`, a string key instead of the Symbol, a function declaration as
the holder (`function C() {} C[Symbol.iterator] = ...`), and a function declaration assigned by its name.

## Direction

A write `this.e = ...` makes TypeScript treat the function as a constructor and look up its symbol. The caller that
asks for this type is not found yet. #7806's rule holds: no catch around the query, and no fallback that skips a proof.

## Yield

A text search of test262 for an assignment to `x[Symbol.*]` of a function that writes `this` finds one file,
`built-ins/Object/prototype/hasOwnProperty/topropertykey_before_toobject.js`. It was not run.
