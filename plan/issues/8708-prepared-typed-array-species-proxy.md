---
id: 8708
title: "Prepared: a proxy as a TypedArray constructor or species is a wrong TypeError"
status: backlog
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
sprint: backlog
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
parent: 7354
related: [8460, 8602, 8684]
---

# Prepared: a proxy as a TypedArray constructor or species is a wrong TypeError

## Problem

On the Prepared path a proxy of a constructor is taken for no constructor by the TypedArray algorithms, a TypeError the
program can catch where node answers:

```js
var a = new Uint8Array(2);
a.constructor = new Proxy(Uint8Array, {});
a.slice(1);
Uint8Array.from.call(new Proxy(Uint8Array, {}), [1, 2]);
```

Measured 2026-12-23 on a5d2dd89b0 (PR 8584), found in the review of issue 8684.

## Direction

`whereConstructor` in `dynamic-typed-array-species.ts` and `dynamic-typed-array-from.ts` answers a function alone. Construct
through `constructAnyOr` (issue 8684), or first stop by name for a proxy around a built-in constructor.
