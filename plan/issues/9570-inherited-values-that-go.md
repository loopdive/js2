---
id: 9570
title: "Structs answer with an inherited value that is no longer there"
status: done
sprint: current
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: [9150]
---

# #9570: structs answer with an inherited value that is no longer there

Found by the review of #9395; older than it. Two programs in which an instance is a struct:

```js
Object.prototype.k = 5;
function A(v) { this.v = v; }
function read() { return new A(1).k; }
read(); delete Object.prototype.k; read(); // 5 again, not undefined
```

```js
class A { constructor(v) { this.v = v; if (v > 1) this.k = v; } }
A.prototype.k = "old";
class B extends A { constructor(v) { super(v); } }
var b = new B(1); Object.setPrototypeOf(B.prototype, {}); b.k; // "old", not undefined
```

## Cause

A value that every instance inherits is read once (`keepsInherited`, `sealed-constructors.ts`), and a field that only some
instances store starts with the inherited value (`canChange`, `sealed-layouts.ts`). Both asked whether a later statement
stores the name in the chain. Neither asked whether one deletes it from `Object.prototype` (deleting from an object of the
program already ends the claim), and `canChange` did not ask whether the chain itself stays.

## Implementation Plan

1. `AbstractObject.hasOneChain` (`objects.ts`): each object of the chain has one known prototype. It replaces the same test
   inside `keepsInherited`.
2. `keepsInherited` and `canChange` also ask `isRemoved(name)` of each object above; `canChange` asks `hasOneChain`. Both
   only matter for a name that the instance does not always have itself.

Acceptance: the programs above and their variants answer as the engine does (`tests/issue-9570-…`); no second place that
tests the chain; the structs of the measured programs stay.
