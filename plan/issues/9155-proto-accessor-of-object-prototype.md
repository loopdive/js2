---
id: 9155
title: "Prepared path: the `__proto__` accessor of Object.prototype"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [7354, 8211, 8462, 8686]
---

# #9155 — `x.__proto__` on the Prepared path

## Problem

A read or a write of `x.__proto__` stopped the program at run time: the realm's Object.prototype had no `__proto__`
property, because its two functions had no implementation. Of the 97 test262 files that name `__proto__`, 70 passed
(main 9ac24ae03, 2026-12-24, IR path, standalone).

## Implementation Plan

- `src/runtime/contracts/program-accessors.ts` (new): the realm's accessors whose functions run in the program. It takes
  `PROGRAM_ACCESSOR_HALVES` over from the Error family (#8686) and adds the two functions of `__proto__`.
- `src/ir/program/dynamic-proto-accessor.ts` (new): the getter and the setter, written with the existing
  `Object.getPrototypeOf` and `Object.setPrototypeOf` (`objectStatic`), so proxies, cycles and objects that are not
  extensible need no second implementation.
- `native-realm-catalog.ts`: both functions are native and held on their own; `native-realm-requirements.ts` holds them
  where the built-in caller has their rungs, which is where the source names `__proto__` (`source-plain-objects.ts`).
- `native-invocation-requirements.ts`: a program that names one of these functions gets the dispatchers that call it. A
  program that only lists them (`Reflect.ownKeys(Object.prototype)`) holds them without a body, as before.
- `dynamic-member-access.ts`: a constant read or write of the key takes the ordinary [[Get]] and [[Set]]. The branches for
  the missing accessor go away.

Acceptance criteria: the files that name `__proto__` win and none is lost; a program that does not name it is
byte-identical; no second [[GetPrototypeOf]] or [[SetPrototypeOf]]; no branch left for the missing accessor.

Not covered: a prototype change of a function is the existing abort of `Object.setPrototypeOf`; a key the program builds
(`"__pro" + "to__"`) is the existing abort of a computed key the realm may lack.

## Result

Measured on 2026-12-24 (IR path, standalone, main 9ac24ae03 as the base): of the 97 files that name `__proto__`, 90 pass
(70 on the base), 20 won and none lost. Of the 805 programs of `scripts/prepared-byte-identity.mts`, 803 are
byte-identical; the other two are 190 bytes smaller, because the texts of the two functions are held only where the
functions are. Still open: one proxy file (`set-cycle-shadowed.js`), one function name
(`__proto__-fn-name.js`), `iterables-iteration-inherited.js` and four ShadowRealm files.
