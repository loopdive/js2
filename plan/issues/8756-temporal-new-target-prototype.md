---
id: 8756
title: "Temporal constructors read newTarget.prototype too early and fall back to Object.prototype"
status: ready
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
language_feature: Temporal
goal: ir-full-coverage
parent: 8341
related: [8504, 8516, 8520, 8527, 8594, 8755]
depends_on: [8579]
---

# Temporal constructors read newTarget.prototype too early and fall back to Object.prototype

The eight types are written as classes. A class without `extends` creates its object with OrdinaryCreateFromConstructor(newTarget,
"%Object.prototype%") before its body runs. The specification converts the arguments first and then creates the object with the
prototype of the type as the fallback. The two differ in two ways:

```js
function F() {}
F.prototype = null;
Object.getPrototypeOf(Reflect.construct(Temporal.Instant, [0n], F));
// specification: Temporal.Instant.prototype, library: Object.prototype

const G = new Proxy(function () {}, { get(target, key) { if (key === "prototype") throw new Error("prototype"); } });
Reflect.construct(Temporal.Instant, ["x"], G);
// specification: the SyntaxError of the argument "x", library: the Error of the getter
```

Found by the reviews of #8504 and #8520 on 2026-12-23. test262 checks neither, so nobody has measured how many programs notice.

## Implementation Plan

To be written before the work starts. It has to answer one question first: which form of a constructor gives the right order on the
Prepared path without a cost for the usual `new Temporal.Instant(0n)`.

## Acceptance

- Both programs above answer as the specification says, in node and compiled on the standalone Prepared path, for all eight types.
- The compiled table of issue 8712 is unchanged.
