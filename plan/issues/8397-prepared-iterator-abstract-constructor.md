---
id: 8397
title: "Prepared IR path: %Iterator% as an abstract constructor"
status: done
completed: 2026-12-22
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
  built-in the realm cannot call".
- `Reflect.construct(Iterator, [])` must throw it too. It ends in "Reflect.construct of a built-in target".
- `class C extends Iterator {}` must construct an ordinary object with `C.prototype`. `super()` ends in "super() of a
  realm built-in constructor other than Object".
- The global name `Iterator` is a compile error ("identifier "Iterator" is not in scope"). test262 binds it by a shim.

No test262 file changes with this alone. The harness declares its own `function Iterator() {}` with %Iterator%'s prototype
and statics (`scripts/test262-iterator-binding.mjs`), so the tests call and extend that function, not %Iterator%.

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
direct backend shares. `new` of a bound %Iterator% stays a
named abort.

## Acceptance criteria

- Call, `new`, `Reflect.construct` and subclassing agree with node; no pass lost on at least 300 related files.

## Result

2026-12-22, over #8371:

- Call, `new`, `Reflect.construct` and subclassing of %Iterator% agree with node (5 tests).
- 393 iterator files, census: 222 pass before and after. 260 passing files on classes, `super`, `Reflect.construct`,
  Object and Function: 257 pass, 3 skipped, 0 lost.
- `built-ins/Iterator/newtarget-or-active-function-object.js` asserts exactly these TypeErrors and still fails: it calls the
  harness's function. It needs a global `Iterator` binding, and a harness that declares none where the global exists.

**Size.** An iterator program that changes grows by about 200 bytes (`g().map(f)`: 99,102 to 99,302), one with
`Reflect.construct` by up to 515 and one with a derived class by up to 11 (the last two measured in the review);
`Array.from(g())` and a program without either keep their size.

## Merged with main (2026-12-24)

Main has since gathered the [[Construct]] of every built-in for another new.target in `dynamic-builtin-construction.ts`
(#8441, #8593). %Iterator%'s is one of them now, for `super()` and `Reflect.construct` alike, so points 1 to 3 of the plan are
replaced: `dynamic-iterator-constructor.ts` holds its [[Call]] only, and there is no `createLinked`. It is held only where the
source reads a `constructor` (by name, by a computed key or from a descriptor), the one way to %Iterator%.

Two cases abort: a new.target whose `prototype` is a function, and `Reflect.construct(C, [], N)` for a class `C` that extends
%Iterator% where `N.prototype` is no object.
