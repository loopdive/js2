---
id: 9028
title: "Prepared path: TypedArray set from a proxy or a function, and classes that extend a TypedArray held in a variable"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [8120, 8168, 8441, 8593, 8653, 8692]
---

# #9028 — TypedArray `set` from a proxy, and a TypedArray as an unnamed heritage

## Problem

Two causes keep seven ES2020 and ES2022 test262 files open (CI run of `cbb0964c`, 2026-12-24):

1. `typedArray.set(source)` traps with `illegal cast` where `source` is a proxy or a function. `js.object.has-brand`
   reads an ordinary object's flags, and `typedArraySet` asks it of every object. Four files.
2. `class C extends Base` where `Base` holds `Uint8Array` stops at `super(…)`: only built-ins that some `extends` clause
   spells are constructed. Three files, and every mixin over a TypedArray.

## Implementation Plan

1. `typedArraySet` (`dynamic-typed-array-set.ts`) splits the source's object by kind, as `fromObject` of the
   constructor does: the brand is asked of an ordinary object only, and a function or a proxy is read as an array-like.
2. `builtinSuperTests` (`dynamic-builtin-construction.ts`) gets the test `Reflect.construct` has: any value may be a
   TypedArray constructor, where the program holds that family. Both use one `typedArrayTest`, and the constructions per
   named TypedArray constructor go away, so `constructed` has no case for them.

Acceptance: the forms agree with node; no test262 file is lost; programs without a TypedArray or without a class
heritage keep their bytes; one test for a TypedArray constructor and one place that says which constructors are named.

## Result

Measured on 2026-12-24, IR path, standalone, on the branch of #8994:

- Of 535 test262 files with typed arrays or class heritage, 20 newly pass (some through changes on main since that CI
  run) and none is lost.
- The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes as before.
- `tests/issue-9028-typed-array-sources-and-heritage.test.ts` compares the forms with node.
- Cost: a program with both a derived class and a TypedArray holds the TypedArray construction once more, also where
  every heritage is spelled. `class B extends A` beside `new Uint8Array(2)`: 107,952 to 112,592 bytes, not optimized.
- Still a named stop: `set("34")` and `set(5)` in a program that makes no such wrapper object; `extends` of
  %TypedArray% itself; a newTarget whose `prototype` is no object.
