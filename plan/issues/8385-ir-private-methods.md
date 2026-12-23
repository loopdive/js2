---
id: 8385
title: "Prepared IR path: private methods and accessors, kept in the class's record and listed on the object"
status: done
assignee: ttraenkler/claude-es2022-class-elements
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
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
depends_on: [8336, 8356, 8480]
related: [7961, 8124, 8421]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-22 (#8385): +19 lines, the host of the private references and the two places an expression and an assignment
  # ask for one. The forms are in lowering/reference-forms.ts, the private elements in classes/private-elements.ts.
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
   captures it like any other, under a name of its own per class (`classRecordName`). A derived constructor takes it the same way; the slot #8356 gave it in the record of the
   `this` binding goes.
2. **Private elements** (`classes/private-elements.ts`, new): the record holds each private method's function object,
   made by the call that makes a public one's (`emitSourceCallableObject`). For the static ones it also holds the
   class, the only object that has them. The instance ones are the record itself, listed on each object that has them:
   the initializer unit adds it before the fields (§7.3.34 steps 2 and 3), a TypeError on a second add (§7.3.29).
   Nothing the program can reach holds either, so no property access, `Reflect.ownKeys` or Proxy trap sees a private
   name, and a frozen object can have one.
3. **Where an object lists them** (`runtime/wasmgc/values/private-element-bodies.ts`, new): one more field on the
   ordinary object, only in a program with private elements (#8480 made its slot carriers independent of that), the
   head of a list with one node per class evaluation. A function lists them on the ordinary object that holds its
   properties, a Proxy on an object of its own. The module alone knows the node's layout and where the list is; its
   two contracts are `js.object.private-elements-find` and `-add`. #8458 adds the fields' values to the same nodes.
4. **References** (`lowering/reference-forms.ts`, new): the forms of a reference (read, call, `=`, compound, `++`,
   destructuring target) that `with` lowers for its object environment serve a private reference too. Both give a
   base, a read and a write; the forms exist once.
5. **Syntax** (`shared/private-names.ts`, new; `shared/class-syntax.ts`): which member a name refers to, whether code
   refers to one, and `runsInitializer`, the one question whether a class has an initializer unit.
6. **Select** (`prepared-class-refusals.ts`): a private method or accessor is an element like a public one. Refused by
   name: a private field, an async method, a private name in a computed key, a logical assignment to a private name.

How a method is installed (public, private, static) stays apart from what kind of body it has, so the async methods of
#8423 and #8433 need no code here.

Rejected: a brand per class, a realm collection of the objects (the first version of this change). Its lookup scanned
all objects (40,000 instances took 19.6 s against 21 ms for a public method), and it kept them alive as long as the
class. Also rejected: a hidden entry in the property table, which every operation on own keys would have to skip.

The members and initializers of a class in a block, a function or another class are closures (#8421, #8336). A closure
has the contract its unit would have, so it leads with the class's record too, and its trampoline holds that record
(2026-12-23). The code of a class inside such a member captures the record under `classRecordName` as any binding.

Acceptance: the files of the first group pass where nothing else blocks, no guard file is lost, a program without a
private name keeps its bytes except a derived class with an explicit constructor and evaluated field keys (its record
is a parameter now), and `tests/issue-8385-*.test.ts` agrees with Node. Code quality: one record per class, one
lowering of reference forms, no private-only copy of a method's function value, contract or trampoline.

## Result (2026-12-22)

`scripts/ir-census/prepared-census.mts --harness real`:

| Run | Main (head) | This branch (head) |
| --- | --- | --- |
| Private methods or accessors only (1,463 files) | 0 pass, by the list's definition | 1,255 pass (before the merge of main b8631823f1) |
| Guard: every seventh of 3,876 files (554, of them 194 negative tests, skipped) | 360 pass (cf1d8e8887) | 360 pass, none lost (the source with main b7834ae670 and the last fix) |

- `scripts/prepared-byte-identity.mts`: 805 rows, identical to main b8631823f1 (4a2438a32e).
- **Receivers.** An object of each kind is given private methods, called, asked with `in` and given them again. The
  answers are Node's for 49 kinds: ordinary objects (null prototype, frozen, sealed, non-extensible, `Object.prototype`,
  `globalThis`, `Math`, `JSON`, `Reflect`), arrays, `arguments`, functions (arrows, classes, generators, built-ins,
  bound ones, `Function.prototype`, a promise's resolver), Proxies of an object and of a function, wrappers, Date,
  RegExp, Error, Map, Set, WeakMap, WeakSet, typed arrays, ArrayBuffer, DataView, promises, generator objects and
  iterators. Symbol and BigInt objects and `WeakRef` cannot be made on this path yet.
- **Time**, CPU ms without the compile, best of three:

  | n | Construct (public) | Construct and keep (public) | Call (public) | `#m in o` |
  | --- | --- | --- | --- | --- |
  | 1,000 | 0.2 (0.1) | 0.5 (0.6) | 0.2 (0.1) | 0.1 |
  | 16,000 | 0.5 (0.3) | 4.9 (4.8) | 0.5 (0.5) | 0.4 |
  | 100,000 | 2.7 (2.0) | 79.6 (44.2) | 2.5 (2.7) | 7.8 |

  Constructing 100,000 instances and keeping them costs nearly twice the public time: each has one list node more, which
  the collector keeps too. That is accepted as the price of the node.

- **For whoever adds Symbol and BigInt objects or another carrier of objects:** `js.object.private-elements-add` traps on
  a value that is no `$Object`, function or Proxy, so `holderOfObject` in `private-element-bodies.ts` must know it.
- **Bytes** for one more element (unoptimized binaries with 11 and 51 elements; 1 and 21 references):

  | | Base class | Derived class |
  | --- | --- | --- |
  | Private method (a public one) | 145 (209) | 143 (208) |
  | Private getter | 165 | 163 |
  | Call of a private method, check included; `#x in o` | 33; 50 | not measured |
  | The first private method of a class, once | 758 | 598 |

- `compact-records.ts` leaves an ordinary object with the extra field alone. That costs nothing today: a program with
  any class gets no compact record, private methods or not (checked with the fixture of `issue-7983`).
- `classHeritage` and `isDerivedConstructor` are syntax and live in `shared/class-syntax.ts`; without that move
  `class-record.ts` and `derived-constructors.ts` would import each other.

Not measured: the rest of the class cluster, the rest of the guard list, the official runner.

Still refused: a private field (#8458), an async method (#8423, #8433), a private name in a computed key, and what the
path lacks for public names too: a logical assignment (15 test262 files with a private method or accessor) and an optional
chain. `o?.#x` stops at TypeScript's own diagnostic 18030, now an error with its text instead of a warning beside a
failed compile (2 test262 files, both with a private field).
