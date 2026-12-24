---
id: 8661
title: "Reflect.construct with a Proxy only as the third argument throws a TypeError"
status: wont-fix
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [7979, 8645, 8652]
---

# Reflect.construct with a Proxy only as the third argument throws a TypeError

**Duplicate of issue 8645**, which covers the constructors of proxies as a whole. The analysis below is input for it.

Found in the review of issue 8652; the fault is on main too (373a3c8478, 2026-12-22).

```js
function F(a) { this.a = a; }
function G() {}
var P = new Proxy(G, {});
Reflect.construct(F, [7], P); // node: an object with a = 7; Prepared path: TypeError
```

It is a wrong result, not an abort, and it breaks the usual trap `construct(t, a, n) { return Reflect.construct(t, a, n); }`.

## Implementation Plan

By reading, not yet tried:

- `reflectConstruct` in `src/ir/program/dynamic-function-operations.ts` tests the new.target with `whereConstructor`, which
  accepts only a function value. A Proxy needs the test of its innermost target, as `whereBaseConstructs` in
  `src/ir/program/dynamic-proxy-invocation.ts` does. Use that one, no copy.
- `constructList` takes the read of `prototype` since issue 8652: pass `prototypeReader` of the same module.

### Acceptance

- The program above and the trap agree with node; so does a Proxy of an arrow function as third argument (TypeError).
- One test for new.target, also through two Proxies. No second IsConstructor test for proxies.
