---
id: 8460
title: "concat and slice throw a TypeError where the Array's constructor is a Proxy (Prepared)"
status: backlog
created: 2026-12-22
updated: 2026-12-22
priority: low
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: backlog
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [7934, 8108]
---

# #8460 -- concat and slice throw a TypeError where the Array's constructor is a Proxy (Prepared)

## Problem

On the Prepared path `ArraySpeciesCreate` answers a TypeError for a `constructor` that is a Proxy, and never calls its
`get` trap for `@@species`:

```js
class A {}
var keys = [];
var q = new Proxy(A, { get: function (t, k, r) { keys.push(typeof k); return Reflect.get(t, k, r); } });
var a = [1];
a.constructor = q;
a.concat([2]); // node: no error, keys is ["symbol"]; here: TypeError, keys is empty
```

Measured 2026-12-22 on main 999d893268: the same for `slice`, for `function A() {}` as the target, and in a program that
names `Symbol`. No name of a refusal appears, so the program sees a wrong error it can catch.

## Direction

`arraySpeciesCreate` in `src/ir/program/dynamic-array-species.ts` admits `undefined`, `object` and `function` as the
constructor; the kind `proxy` falls into the TypeError meant for a primitive. The first step is an abort by name for a
Proxy, the second the Get of `@@species` through its trap, as the named read of a Proxy already does.
Check the other users of a `constructor`: `speciesConstructor` (`dynamic-promise-capability.ts`) and TypedArray's.

## Yield

Not measured.
