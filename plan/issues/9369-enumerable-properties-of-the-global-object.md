---
id: 9369
title: "Prepared path: Object.keys and Object.defineProperties read the global object"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: low
task_type: feature
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [7354, 8045, 8718, 8897, 9011, 9254]
---

# #9369 — the enumerable properties of the global object

## Problem

On the IR path (measured 2026-12-25) `Object.keys(this)`, `Object.defineProperties(o, this)` and `Object.create(p, this)`
in a Script stop the program: the realm does not hold every key of its global object, so its own-key list aborts.
`Object.getOwnPropertyNames(this)` and `for (k in this)` work, since they ask the table of the object's keys (#8718).
`Object.getOwnPropertyNames(this)` lists a Symbol key by mistake.

One ES5 file of test262 needs it: `built-ins/Object/defineProperties/15.2.3.7-2-18.js`.

## Implementation Plan

- `own-key-walk-bodies.ts`: `eachListedKey` is the realm's one own-key walk (`eachOwnKey`) for a caller that may get the
  global object. There it walks the table's keys, then the stored ones. It replaces `eachGlobalObjectName`, a walk of its
  own; the caller's string test then drops the Symbols. The realm's globals which the storage lacks are not enumerable,
  so an enumerable walk needs none of them. The program's declarations are, so `Object.keys` reads no descriptor of them.
- `realm-array-bodies.ts` (`Object.keys`) and `object-static-bodies.ts` (`Object.defineProperties`) use it.
- `script-function-properties.ts`: all functions of the Script are stored properties where the object holds the
  descriptors of a define, which reads their values. Any other program keeps its direct calls.
- `script-var-properties.ts`: a `var` named as a global that only a host has (`global`, `print`) can be a property.
- The kernel's list of stored keys becomes an operand next to the global object, in place of three copies.

Acceptance: node's `vm` context and the program agree on each form; no file of test262 that lists keys of the global
object is lost. Code quality: one walk serves every list of own keys.

## Result

Measured 2026-12-25 on the IR path, standalone, on top of #9254 (PR 9168): of 217 files of test262 that list the global
object's keys or declare a `global`, `print`, `window` or `self`, 127 pass. The other 90 fail on main 3c14229844 too: 80
need the `eval` work of other pull requests. `15.2.3.7-2-18.js` passes, and so do `getOwnPropertyDescriptor/15.2.3.3-4-9`,
`-10` and `-11`, which declare `var global`: such a host's name is now a property like any other `var`.

Speed: a function of the Script is called through its property only in a program that spells
`Object.defineProperties(o, this)` or `Object.create(p, this)`. A `var global` (or `print`, `window`, `self`) that the
program may reach by the object is now as slow as any other such `var`.

A review with fresh context ran 81 programs against node and found no wrong answer. It found that the first version took
the direct calls from programs that only define properties on the object, and that `Object.keys(this)` still stopped
beside the `var` of a loop. Both are fixed.

Limits: these still stop the program, as before:

- `Object.values`, `Object.entries`, `Object.assign` and a spread of the global object: they copy from the list of all
  names, whose built-ins the storage lacks;
- a define whose descriptors the global object holds, if the source does not spell the object there, or beside a
  loop's `var`: the value of such a name is no property;
- a list of the object's keys where it stores an array index (`this[0] = 1`).

An older test (8897) expected `Object.keys(globalThis)` to stop the program; its row is gone.

Tests: `tests/issue-9369-enumerable-properties-of-the-global-object.test.ts`.
