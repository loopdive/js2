---
id: 9189
title: "Prepared IR path: Object.setPrototypeOf of a class, and bind of a function with a changed prototype"
status: done
assignee: ttraenkler/claude-es2015
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: classes
goal: standalone-mode
sprint: current
parent: 6651
related: [8167, 8901, 9020]
---

# #9189 — changing the [[Prototype]] of a class

## Problem

Three open ES2015 test262 files stop at two run-time aborts that #9020 left (main `28c6ba0ef`, 2026-12-25, IR path):

1. `Object.setPrototypeOf(C, …)` of any class, because `super(…)` constructs the heritage that the class's trampoline
   captured at its definition: `delete/super-property-null-base.js`, `super/call-proto-not-ctor.js`.
2. `bind` of a function whose prototype is an ordinary object or null: `bind/instance-length-default-value.js`.

## Implementation Plan

- `classes/derived-constructors.ts`: a derived constructor's frame leads with its `parentSource`. That is the captured
  heritage as before, or, where the program may change prototypes, the constructor itself; `superConstructor` then
  asks its link. `super(…)` takes it before its arguments (§13.3.7.1). `super.x` already asks the link.
- The front end learns the fact from the resolver (`changesPrototypes`, `ProgramObjects.setsPrototypeOf`), as it does
  `createsFunctionValues`.
- `superConstruct` tests [[Construct]] of the parent there: a class definition checked its heritage, a change does not.
- `bind`'s `targetPrototype` links any function, ordinary object or null, by kind, instead of naming the realm
  prototypes it accepts.

Acceptance:

- The programs in the test agree with node; a class in a program that changes no prototype compiles to the same bytes.
- Code quality: the class test of `dynamic-set-prototype.ts` and the realm operation only it used
  (`js.object.owns-read-only`) go away; one place decides where the parent comes from.

## Result

Measured on main `28c6ba0ef`, 2026-12-25, IR path, standalone:

- 418 test262 files that use `super`, subclasses, `bind`, `new.target` or a prototype change: five newly pass (the three
  above and `assignment/target-super-{computed,identifier}-reference-null.js`), none is lost.
- The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes as before.
- `bind` in a program with a proxy, a generator, an error or a derived class grows by 60 to 94 bytes: it now tests
  the kind of the prototype.
- V8 reads the parent of `super(…)` after the arguments; this path reads it before them, as the specification says.

## Limits, each a named run-time abort

- A built-in as the new parent of `super(…)` that no class names as its heritage.
- A built-in function as the target; a function as the new prototype of an ordinary object; a proxy as either.
- `bind` of a function whose prototype is a proxy or another exotic object.
- `C.__proto__ = …` of a class (Object.prototype's accessor is missing for functions).
