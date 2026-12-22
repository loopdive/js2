---
id: 8397
title: "Prepared IR path: %Iterator% as an abstract constructor"
status: in-progress
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: m
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8371]
related: [8142, 8167, 8358, 8371]
---

# #8397 — %Iterator%'s [[Call]] and [[Construct]]

## Problem

#8358 made %Iterator% a realm function, but without the steps of §27.1.3.1. On that branch, 2026-12-22:

- `Iterator()` and `new Iterator()` must throw a TypeError. Both end in the named abort "call through a value of a
  built-in the realm cannot call", and so does `Reflect.construct(Iterator, [])`.
- `class C extends Iterator {}` must construct an ordinary object with `C.prototype`; `super()` ends in the same abort.

Files that stop at one of the three, by `prepared-census.mts --harness real` on #8371, 2026-12-22:
`built-ins/Iterator/newtarget-or-active-function-object.js`. The subclassing files stop at other causes too.

## Implementation Plan

1. **`src/ir/program/dynamic-iterator-constructor.ts`**, the one place for §27.1.3.1. Its [[Call]] is a rung without a
   name, so only the realm's built-in caller holds it; `new Iterator()` ends in that caller as well. Its [[Construct]] for
   another new.target is OrdinaryCreateFromConstructor, with %IteratorPrototype% as the default.
2. **Reuse.** `createLinked` is taken out of `ordinaryConstruct` (`dynamic-function-operations.ts`): the object linked to
   a read `prototype`. `reflectConstruct` takes the built-in target's [[Construct]] instead of the text of its refusal.
3. **`super()`** (`dynamic-class-heritage.ts`): %Iterator% joins `Object` as a parent that answers the new object itself.
4. Held only where the source may hold an iterator (`reachesIteratorPrototype`), so other programs keep their bytes.

**Code quality.** No second OrdinaryCreateFromConstructor, no new flag, no identity test at a `new` site.

**Not in scope.** The global name `Iterator`: still a compile error. It is a row in the checker's global tables, which the
direct backend shares, and test262 binds the name by a shim, so no row waits for it. `new` of a bound %Iterator% stays a
named abort.

## Acceptance criteria

- Call, `new`, `Reflect.construct` and subclassing agree with node; no pass lost on at least 300 related files.
