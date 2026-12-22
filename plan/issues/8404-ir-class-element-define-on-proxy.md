---
id: 8404
title: "Prepared IR path: a class field defined on a Proxy runs its defineProperty trap"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
language_feature: class-fields
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8336]
---

# #8404 — a class field defined on a Proxy

## Problem

A parent constructor may return any object, and the derived class then defines its instance fields on it. On the
Prepared path the define throws a TypeError ("incompatible native builtin function") where that object is a Proxy:

```js
class P { constructor() { return new Proxy(this, {}); } }
class D extends P { x = 1; }
new D().x; // Node: 1
```

`defineElement` (`src/ir/classes/class-values.ts`) calls the realm's `js.object.descriptor-define`, which takes an
ordinary object or a function object. `Object.defineProperty` itself reaches a Proxy's `defineProperty` trap in
`src/ir/program/dynamic-object-statics.ts`, in front of that intrinsic. Three files of the public-field cluster stop
here (census of 2026-12-21, base f7a235c5be).

## Implementation Plan

- A realm helper `__ir_define_field(target, key, attributes)` in `src/ir/program/dynamic-realm-calls.ts`, whose
  algorithm asks whether the target is a Proxy and then takes the [[DefineOwnProperty]] of
  `src/ir/program/dynamic-proxy.ts`, else `definePropertyOrThrow`. Both exist; no second define is written.
- Only an instance initializer calls it: the other class elements are defined on an object the class just made.

Acceptance: the example and a trapping handler agree with Node, one order of trap calls per field; no change of bytes
for a class without instance fields. Code quality: no new Proxy algorithm, one caller.
