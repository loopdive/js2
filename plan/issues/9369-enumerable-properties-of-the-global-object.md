---
id: 9369
title: "Prepared path: Object.defineProperties and Object.create read the global object"
status: done
completed: 2026-12-26
created: 2026-12-25
updated: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: low
task_type: feature
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [7354, 8045, 8718, 8897, 9011, 9254, 9394]
---

# #9369 — the properties the global object describes

## Problem

On the IR path `Object.defineProperties(o, this)` and `Object.create(p, this)` in a Script stop the program (measured on
main e1cbfe9aa6, 2026-12-26): the realm does not hold every key of its global object, and only the lists of string keys
know its table. One ES5 file of test262 needs it: `built-ins/Object/defineProperties/15.2.3.7-2-18.js`.

The first version of this issue (PR 9386) also brought `Object.keys(this)`. #9394 landed that first, so this one builds on
its walk.

## Implementation Plan

- `own-key-walk-bodies.ts`: `describedKeys` lists the keys of the global object with #9394's
  `eachGlobalObjectKey`, without the realm's own globals, which are not enumerable. The define then goes through that list with the usual `eachOwnKey`, which reads each property
  when it comes to it, so a getter that changes the object is seen as in the specification.
- `script-function-properties.ts`: all functions of the Script are stored properties where the object holds the
  descriptors of a define, which reads their values. Any other program keeps its direct calls.
- `manifest.ts`: the define joins the operations that list the names of an object (`STRING_KEY_LISTS`).
- The kernel's list of stored keys becomes an operand next to the global object, in place of two copies.

Acceptance: node's `vm` context and the program agree on each form; no file of test262 that lists keys of the global
object is lost. Code quality: no second walk over the global object's keys.

## Result

Measured 2026-12-26 on the IR path, standalone, on main e1cbfe9aa6 with this change: of 387 files of test262 that read
the global object's keys or share their code, 381 pass, `15.2.3.7-2-18.js` among them. The other 6 are among the files
that failed on main 3c14229844 too, so none is lost.

A program that never passes the global object as descriptors keeps its size where the realm holds no global object; with
a define beside a held global object it grows by 332 bytes. A function of the Script is called through its property only
in a program that spells `Object.defineProperties(o, this)` or `Object.create(p, this)`.

A review with fresh context ran 39 programs against node. It found that a key which a getter makes enumerable during the
define was left out; the list now holds every key, and each is tested when its turn comes. It also found the callee
test spelled twice; `nativeObjectStaticCall` now answers it.

Limit in the answer, as in `Object.keys(this)` (#9394): a built-in global that the program makes enumerable (`Map`) comes
after the declarations, not before them, and is missed where a getter does so during the define.

Limits: these still stop the program, as before:

- a define whose descriptors the global object holds, if the source does not spell the object there, or beside a
  loop's `var`: the value of such a name is no property;
- a list of the object's keys where it stores an array index (`this[0] = 1`).

An older test (8897) expected `Object.keys(globalThis)` to stop the program, which #9394 made wrong; its row is gone.

Tests: `tests/issue-9369-enumerable-properties-of-the-global-object.test.ts`.
