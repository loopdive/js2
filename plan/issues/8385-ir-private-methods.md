---
id: 8385
title: "Prepared IR path: private methods and accessors, kept in the class's record behind a brand"
status: in-progress
assignee: ttraenkler/claude-es2022-class-elements
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
language_feature: private-methods
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8336, 8356]
related: [7961, 8124, 8421]
---

# #8385 — private methods and accessors on the Prepared path

## Problem (measured)

A class with a private method or accessor is refused at select ("has a private name"). The ES2022 class cluster, 4,765
files that do not pass on the IR path (official run on main 16b7a835, 2026-12-21), grouped by the syntax each file
uses, on head 37ee961319, 2026-12-22:

| Group | Files |
| --- | --- |
| Private methods or accessors only | 1,463 |
| The same with async class methods (#8423, #8433) | 944 |
| Private fields | 582 |
| Private methods and private fields | 215 |
| Private fields with async class methods | 177 |
| Async class methods only | 113 |
| A static block (one with a private field) | 35 |
| Negative tests | 9 |
| None of these | 1,227 |

## Implementation Plan

1. **The class's record** (`classes/class-record.ts`, new): the record of #8356 becomes the one place where an
   evaluation of a class keeps what its members' code needs, with one question who holds it (`holdsClassRecord`) and
   one who takes it (`takesClassRecord`). A member unit that refers to a private name takes it as a leading parameter
   (`leadingClassRecord`), from its own function object, which holds it. In a unit it is a scope binding, so a closure
   captures it like any other. A derived constructor takes it the same way; the slot #8356 gave it in the record of the
   `this` binding goes.
2. **Private elements** (`classes/private-elements.ts`, new): the record holds each private method's function object,
   made by the call that makes a public one's (`emitSourceCallableObject`), and per placement a **brand**, a realm
   collection of the objects that have them. The initializer unit of the placement adds the receiver before the fields
   (§7.3.34 steps 2 and 3), a TypeError on a second add (§7.3.29). Nothing the program can reach holds either, so no
   property access, `Reflect.ownKeys` or Proxy trap sees a private name, and a frozen object can have one.
3. **References** (`lowering/reference-forms.ts`, new): the forms of a reference (read, call, `=`, compound, `++`,
   destructuring target) that `with` lowers for its object environment serve a private reference too. Both give a
   base, a read and a write; the forms exist once.
4. **Syntax** (`shared/private-names.ts`, new; `shared/class-syntax.ts`): which member a name refers to, whether code
   refers to one, and `runsInitializer`, the one question whether a class has an initializer unit.
5. **Select** (`prepared-class-refusals.ts`): a private method or accessor is an element like a public one. Refused by
   name: a private field, an async method, a private name in a computed key.

How a method is installed (public, private, static) stays apart from what kind of body it has, so the async methods of
#8423 and #8433 need no code here.

Known costs: a brand lookup is a linear scan, and a brand keeps its objects alive as long as the class, as the realm's
collections do. #8421 lowers the members of a class outside the top level as closures; they capture the record as any
closure does.

Acceptance: the files of the first group pass where nothing else blocks, no guard file is lost, a program without a
private name keeps its bytes except a derived class with an explicit constructor and evaluated field keys (its record
is a parameter now), and `tests/issue-8385-*.test.ts` agrees with Node. Code quality: one record per class, one
lowering of reference forms, no private-only copy of a method's function value, contract or trampoline.
