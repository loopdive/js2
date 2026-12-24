---
id: 8976
title: "Prepared IR path: a class extends a built-in kept in a local, and a built-in's methods are called without being named"
status: done
completed: 2026-12-24
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: classes
goal: node-compatibility
sprint: current
parent: 8802
related: [8441, 8593, 8805]
---

# #8976 — built-ins under a local name

## Problem

Both are in Node's `primordials.js`, and each stops the program at run time:

```js
const { Map } = primordials;
class SafeMap extends Map {}          // new SafeMap(): "super() of a realm built-in constructor no class names …"

const desc = Reflect.getOwnPropertyDescriptor(Map.prototype, key);
if (desc.value.length === 0) FunctionPrototypeCall(desc.value, new Map());   // "… a built-in the realm cannot call"
```

A program holds the construction of a built-in with another prototype, and the body of a built-in's method, only where
its source names them. For the first it asked for the pristine global as the heritage; for the second nothing names
`clear`, `entries`, `keys` and `values`.

## Implementation Plan

1. `src/ir/objects/source-plain-objects.ts`: `newTargetSurvey`, beside the two surveys of names. It takes the heritage (or
   the target of a `Reflect.construct`) by its spelling, `Map` or `x.Map`, where the program reads that global anywhere.
   It replaces the read of the pristine global, so there is one rule.
2. `src/ir/objects/renamed-builtin-names.ts` (#8805, the names a source does not spell): `usesUnspelledMethods`, whether
   the source calls or passes on the `value` of a descriptor under a computed key. The program then holds the methods of
   the keyed collections. Not every method: that made `path` compile in 360 s instead of 160 s and 10 MB instead of 6 MB.

3. `src/ir/program/dynamic-function-operations.ts`: `value instanceof f` in a program that lists the own keys of an object
   it does not name stopped with the same "a built-in the realm cannot call". Function.prototype is a complete row there,
   with its `[Symbol.hasInstance]`, which the operator now knows as the realm's own, as it does beside a proxy.

Acceptance: the programs answer as in Node; a program without either keeps its bytes; what the spelling misses stays the
named stop, never a wrong answer. Quality: no second rule for which constructors a `super(…)` makes.

## Result

RESULT8976
