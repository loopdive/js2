---
id: 10943
title: "A class without a constructor and without fields has structs"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [9637, 10771, 10808]
layer-budget-allow-middle:
  count: 8
  reason: "2027-01-01: that a `new` runs nothing is a third answer beside a known and an unknown constructor, and each of its four users has to name it"
---

# #10943 — Classes whose `new` runs no code

## Problem

A class that leaves its fields to a method has neither a constructor nor field declarations:

```js
class UnionFindNode { initNode(bb, dfsNumber) { this.parent = this; this.bb = bb; … } findSet() { … } }
```

`isPlainClass` asks for at least one class with code in the chain, so such a class, and every child of only such classes, keeps
general objects. havlak of "Are We Fast Yet" has one in its inner loop.

## Implementation Plan

- `isPlainClass` (`src/ir/classes/sealed-constructors.ts`) takes every chain whose classes have no code or plain code. A chain
  that leads to a built-in class or to null still has none (`classesOf` gives undefined).
- `Callables.ofNew` (`sealed-callables.ts`) says what `new` runs: "none" where no class of the chain has code. It is the
  question that `ofParent` asked of the parent, which now asks it too, so the walk up the chain stays written once.
- `sealed-instances.ts` then makes the instance and calls nothing. The arguments still run.
- Done when programs with such classes, their children and the special cases of `new` (before the class, `extends null`,
  `new.target`, a parent that gives another object, built-in parents) answer as in the JS engine, and `new` has no call.

## Result

`tests/issue-10943-classes-without-code.test.ts` (22 rows). havlak of "Are We Fast Yet" as bundled, on #10771 and #10808, best
of three in Node 25, both builds in turn on one busy machine, 2027-01-01: 634 ms before, 450 ms after. cd, which has no such
class, stays as it is.

## Review

A review with fresh context ran about 130 programs in Node and here. It found one fault, which is fixed and in the test: a
class used as a getter or setter (`Object.defineProperty(A.prototype, "x", { get: class { f = 1; } })`) counted as a function
with a body, so the compiler failed. Classes with a constructor had the same fault on main. The findings on quality are fixed:
a branch that could not run is gone, and `withCode` answers for "nothing runs" in one place.
