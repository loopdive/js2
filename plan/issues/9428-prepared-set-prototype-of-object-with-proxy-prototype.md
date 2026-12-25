---
id: 9428
title: "Prepared: changing the prototype of an object created with a proxy as its prototype stops"
status: backlog
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: low
horizon: m
feasibility: hard
reasoning_effort: high
task_type: bug
area: ir
language_feature: proxy
goal: ir-full-coverage
related: [8596, 8211, 9155]
---

# #9428 — `setPrototypeOf` on `Object.create(proxy)`

## Problem

#8596 links an object to a proxy prototype with an immutable link; a real change of that prototype is a documented
abort there ("a real change is the named abort, as the link is immutable"). No open issue tracked it. Rechecked on main
`2ccbcec4f1` (2026-12-25), Prepared path, standalone, Node 22.23.5:

```js
var C = Object.create(new Proxy({}, {}));
Object.setPrototypeOf(C, null);   // node: works; here RuntimeError: unreachable
```

| Program | node | Prepared path |
|---|---|---|
| `Object.setPrototypeOf(C, null)` | `true`, `done` | `RuntimeError: unreachable` |
| `Reflect.setPrototypeOf(C, {})` | `true` | `RuntimeError: unreachable` |
| `C.__proto__ = {}` | `true` | `RuntimeError: unreachable` |

The abort surfaces as a bare `unreachable` in the run.

Other proxy gaps that Session E listed next to this one agree with node on this main (probes: `instanceof` with a proxy
of a constructor or of its prototype, a write through a proxy or through `C` to an own non-enumerable or
non-configurable property, `Reflect.construct` with a proxy as `newTarget`, also with a `get` trap for `prototype`).

## Implementation Plan

To be written by the owner. The question to answer first: whether the link of #8596 can become a mutable
[[Prototype]] slot of the object, so that `OrdinarySetPrototypeOf` (#8211) applies unchanged, without a cost for
objects that never had a proxy prototype. PR 9058 (#9155, `__proto__` accessor) touches the same operation.

Acceptance: the three programs equal node; a program without proxies is byte-identical.
