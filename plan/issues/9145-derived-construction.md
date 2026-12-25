---
id: 9145
title: "Prepared path: `new` of a class with `extends` makes one object, a compact record"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [8167, 8470, 8471, 9025, 9125]
---

# #9145: hidden classes for `class … extends`

## Problem

[9025](9025-class-instance-records.md) and [9125](9125-class-field-records.md) leave out classes with `extends`. Measured
2026-12-24 on both merged with PR 8393 (two classes that extend a third, 30,000 instances, three method calls each):
10.1 ms. The cost is in the construction:

1. `new` makes an object, a record for the `this` binding, and `super(…)` makes a second object and drops the first.
2. `super(…)` packs its arguments into a vector that the parent's constructor unpacks again.
3. The instances are ordinary hash objects, since `compact-record-sites.ts` does not know the constructors.

## Implementation Plan

| Module | Change |
|---|---|
| `derived-constructors.ts` | `leadsWithSuper`: where one `super(…)` statement comes before every use of `this` and every completion, `this` is a plain local and the unit answers it, so there is no record and the object of `new` is the one the parents run on. Every other constructor keeps the record, and each `super(…)` makes its own object (8471) |
| `dynamic-class-heritage.ts`, `dynamic-function-operations.ts` | `__ir_super_construct` takes the arguments themselves, `__ir_super_construct_list` a vector (a spread, a default constructor). Both are `new`'s construction, split into `ordinaryCreate` and `constructOn` |
| `call-operands.ts` | `operandPlace` steps over the other numeric operations, so that a constructor passed next to a comparison is found |
| `compact-record-sites.ts`, `local-origins.ts` | the keys of a derived class are its parent's, which the closure captured, then its own |

**Quality criterion:** no second [[Construct]], and one way to predict the keys of all classes.

**Acceptance criteria:** each row of `tests/issue-9145-derived-construction.test.ts` agrees with node; the tests of the
related issues pass as before; Octane and Acorn keep their answers and speed.

## Result

Measured 2026-12-24, `optimizeLevel: 3`, minimum of nine runs, 30,000 instances and three method calls each:

| | Before | After | V8 |
|---|---|---|---|
| two classes that extend a third | 10.1 ms | 6.9 ms | 0.19 ms |
| the same two classes without a parent | 5.6 ms | 5.6 ms | 0.16 ms |

The Octane modules (richards, deltablue, raytrace, splay) keep their bytes. Acorn: 23 of 23 trees, 2 of 2 API cases.

The sample module grows from 41 to 55 kB, since records and their sites come in; a program that has records already grows
little. A review with fresh context found no wrong answer in 206 random programs and 56 written groups. It found that
a base class with four constructor parameters lost its records (fixed, with a test), and its findings on structure are
applied.

What remains is not special to `extends`: a site that meets two kinds of object asks its one-entry cache in vain each
time, and each new field goes through `js.object.set`.

Not covered: the fields of a derived class still make a descriptor object each, and a class whose parent is an
expression or a built-in gets no record. As before, the `prototype` of an unusual `new.target` is read before the
arguments of `super(…)` are evaluated.
