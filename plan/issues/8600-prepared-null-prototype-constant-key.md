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
`toLocaleString`)? The four places that spelled `"valueOf"` ask it instead.

- `src/ir/objects/source-plain-objects.ts`: a member read of such a name, or an `in` test of one, holds the `object` family. A plain write does not; a
  `delete` of the name does, since it uncovers the method (`delete Number.prototype.toString`).
- `src/ir/dynamic/source-dynamic-contracts.ts`: `mayReadRootOf`, beside `declaresMemberOf` and over the same symbol query. The read counts only where
  the checker resolves the name to the lib's `Object`, or to nothing. So a Symbol's or an array's own `toString` and one the program declares hold nothing.
  Without this rule 100 of 118 control programs grew by 5.4 KB (median), because `assert.js` calls `message.toString()` behind `typeof message === "symbol"`.
  A type can be wrong at run time. The rule only decides what the program holds, so such a read ends by name and never answers `undefined`.
- `src/ir/program/dynamic-object-statics.ts`: `in` with such a constant key walks the held prototype.
- `src/ir/program/native-realm-requirements.ts` and `native-object-access-requirements.ts`: the held method is the one the key names, and the key
  must stay the same between the program and its projection.

**Code quality:** no second list of names, no arm per name; the four edits replace a literal by the shared predicate.

## Acceptance criteria

- The rows above agree with node.
- A program that does not read one of the three names keeps its bytes, and so does one that reads only a member it declares.
- No test262 file that passes is lost.

## Results

All on 2026-12-23, main `dfa39cd247` against the same with this change.

- **test262:** of the 77 files that ended at one of these reads or tests, 10 pass now. The others test the presence of another key, but for one that needs an `eval` plan.
- **Bytes:** 117 of 118 control programs are the same; `Error/prototype/toString/15.11.4.4-6-1.js`, which reads the method, grows from 106,513 to 112,049.
  `print(({}).toString())` grows from 46,928 to 50,086 bytes: ten more functions with their types, globals and names, once per program, and about 127 bytes
  for each further call. A literal's own method, own property, a method assigned to it and a class's method: same bytes as main.

## Limits

- Where a value is not what its type says (a name narrowed to a Symbol and then changed by a call), the read still ends by name.
- `x.toString()` where `x` is a number, a string or a boolean at run time ends by name as before, unless the program holds the wrapper's prototype.
  PR 8358 leaves that out as well; it is #8745.
- `x.toString()` of a function is PR 8395's.
