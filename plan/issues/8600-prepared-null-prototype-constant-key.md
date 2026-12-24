---
id: 8600
title: "Prepared: a read of `toString` or `in` on a plain object aborts"
status: done
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8463, 8434]
---

# #8600 — `"toString" in Object.create(null)` traps, and so does `"toString" in {}`

## Problem

Measured on main `059edb3e54`, 2026-12-22. node answers; the Prepared program ends at a named run-time abort. A read stops at
"member read 'toString' of an object without it: Object.prototype's own, which the realm lacks", `in` at "property presence can depend on unpopulated
realm properties". `({}).toString()` stops at the first as well. A program that mentions `Object.prototype` holds the member and answers.

| Program                                        | node         | Prepared |
| ---------------------------------------------- | ------------ | -------- |
| `"toString" in Object.create(null)`            | `false`      | trap     |
| `Object.create(null).toString`                 | `undefined`  | trap     |
| `"toString" in {}`                             | `true`       | trap     |
| `typeof ({}).toString`                         | `"function"` | trap     |
| `"x" in Object.create(null)`                   | `false`      | `false`  |
| `var k = "toString"; k in Object.create(null)` | `false`      | `false`  |

**Yield.** 2026-12-22, `prepared-census.mts --harness real` on main `059edb3e54`, over the 379 not-passing files that end at a named abort site and
have `toString` or `in` in their source: 11 stop at the `toString` read of an object (`language/types/object/S8.6.2_A3.js`,
`built-ins/Number/prototype/S15.7.4_A1.js`, …), none at `"toString" in`. The 66 that stop at the presence site ask for another key: 60 of them
`"arguments" in this` in eval code, 4 `'prototype' in` a property descriptor, 2 a Proxy's key. 14 more stop at the read of a **function's** `toString`, whose source text is a subject of its own.

## Implementation Plan

Measured on main `dfa39cd247`, 2026-12-23. `Object.prototype` was held only where a program names it, or for `"valueOf" in o`
(`valueOfPresenceTest`). So a read of `toString` found no object to answer from and ended by name.

**Structure.** One question decides it: is the name a conversion method of Object.prototype (`objectPrototypeConversion`: `toString`, `valueOf`,
`toLocaleString`)?

- `src/ir/objects/source-plain-objects.ts`: a member read of such a name (`readsConversion`), a pattern's element (`takesConversion`), or an `in` test of one, holds the `object` family. A write
  that reads no old value does not (`isStoreOnlyTarget`); a `delete` of the name does, since it uncovers the method.
- `src/ir/dynamic/source-member-owners.ts` (new, with `declaresMemberOf` out of the long contracts file): `mayReadRootOf`. A read may reach the root unless
  two things are proved: the receiver's value has its checked type (`holdsItsType`), and that type always has another member of the name
  (`hasOwnMember`). Nothing checks JavaScript's values against the inferred types, so a binding that is written or declared twice, a literal that spreads another value, a default parameter and a call's
  result prove nothing, and an optional or merely assigned member (`if (c) o.toString = f`) does not count as always there. Without any such rule
  100 of 118 control programs grew by 5.4 KB (median), because `assert.js` calls `message.toString()` behind `typeof message === "symbol"`.
- `src/ir/program/dynamic-object-statics.ts`: `in` asks `js.object.has` and then main's proof of absence (#8574) for these keys too. The separate contract
  `js.object.has-resolved`, which trapped without a name after `delete Object.prototype.valueOf`, is removed with its body and its key check.
- `src/ir/program/native-realm-requirements.ts`: the held method is the one the key of the presence test names.

**Code quality:** no second list of names, no arm per name, one contract for HasProperty.

## Acceptance criteria

- The rows above agree with node.
- A program that does not read one of the three names keeps its bytes, except one with an assignment pattern over a method's name. So
  does one that reads the name only directly on a receiver whose type is proved (made right there, or in a binding that holds nothing
  else) and whose literal or class declares it. A method that is only assigned (`o.toString = f`,
  `P.prototype.toString = f`) may not have run, so its program holds the root's.
- No test262 file that passes is lost.

## Results

2026-12-23, main `4abe773296` merged, `prepared-census.mts --harness real`.

| Files | main | This change |
|---|---|---|
| the 77 files that ended at one of these reads or tests on an earlier main | 5 pass | 15 pass; 61 need an `eval` plan, 1 calls a Proxy |
| 320 files that name one of the three methods and passed on `dfa39cd247` | not run again | 320 pass |
| 118 control programs, binaries | | all 118 byte-identical |

`print(({}).toString())`, which aborts on main, grows from 47,036 to 50,194 bytes: ten more functions with their types and names, once per program. A second call adds 178 bytes. A program that reads only the `toString` a literal or a class declares, on a receiver of a proved type, and `new Error("a").toString()`, keep their bytes. Others grow (the review's figures, in bytes):

| Program | main | This change |
|---|---|---|
| `var o = {}; o.toString = function () {…}; o.toString()` | 48,873 | 52,119 |
| `P.prototype.toString = function () {…}; new P().toString()` | 48,934 | 52,176 |
| `function show(o) { print(o.toString()); } show({ toString() { return 'z'; } })`, the parameter proves nothing | 47,766 | 50,935 |
| `for (var x of l) x.toString()`, the elements' class declares it | 61,398 | 66,060 |
| `var { a, toString: t = 5 } = { a: 1, toString: 9 }` | 49,128 | 54,030 |
| `Symbol("a").toString()` | 58,008 | 63,185 |
| `({ map: a, keys: b } = { map: 1, keys: 2 })`, no root method read | | + 609 |

The last row is the cost of reading a method's name in an assignment pattern as a read (`isCalledOrDefinedMember`); it makes
`({ map: a } = [1]); a.call(…)` answer, which aborts on main.

Seven rows of older test files pinned the abort these reads ended at (`issue-7354-m-refusals`, `-f1b-function-objects`, `-o4-member-read`,
`-p1-method-values`). They compare with node now.

## Limits

- A name that no member access or pattern spells ends by name: `const k = "toString"; ({})[k]()`, `Reflect.get({}, "toString")`, and an own method
  uncovered by `delete o[k]` or `Reflect.deleteProperty`. So does the method of a class whose constructor returns another object.
- A computed literal key in a pattern, `var { ["toString"]: a } = {}`, ends by name.
- After `Object.setPrototypeOf(a, {})` on an array, a class instance or an error, `a.toString()` ends in a trap without a name, as on main.
- After `Object.setPrototypeOf(o, p)` on a plain object the read ends in such a trap too, and so does a read of any other member.
- `new Proxy({}, {}).valueOf()` aborts, and so does a conversion that a proxy's `get` trap answers from an object of its own; the latter lost its
  name against main.
- A global replaced through `Object.defineProperty(this, "o", …)`, `Reflect.set(this, "o", {})` or `Object.assign(this, { o: {} })` keeps
  the type of its declaration, so its read ends by name. After `this.o = {}` in a sloppy function it ends in a trap without a name, as on main.
- `x instanceof C` with a `C` that is an alias of a built-in (`var E = TypeError; var E = function () {};`) still proves the built-in's
  type, so the read ends by name.
- Where a guard narrowed a parameter and a call changes it after the guard, the call of the method ends by name.
- `"toString" in f` for a function `f` ends by name once Object.prototype's is deleted: Function.prototype's own is not held.
- `x.toString()` where `x` is a number, a string or a boolean at run time ends by name as before, unless the program holds the wrapper's prototype.
  PR 8358 leaves that out as well; it is #8745, whose file comes with its own PR.
- `x.toString()` of a function is PR 8395's.
