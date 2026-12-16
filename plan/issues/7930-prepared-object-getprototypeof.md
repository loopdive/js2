---
id: 7930
title: "Object.getPrototypeOf on the Prepared path"
status: done
completed: 2026-12-09
created: 2026-12-09
updated: 2026-12-09
priority: medium
horizon: s
feasibility: easy
sprint: current
goal: ir-full-coverage
parent: 7350
related: [7354, 7915]
---

# Object.getPrototypeOf on the Prepared path

## Problem

`Object.getPrototypeOf` is not in the realm catalog's native `Object` statics (`NATIVE_OBJECT_STATICS`), so every
program that names it is the compile error "Object.getPrototypeOf is not reachable on this path yet (#7350 B3bc)".
The ES5 Prepared census of 2026-12-08/09 (main 5f97e0aa and a9df2da8, local, standalone, honest oracle) has 45 files
at that error: 36 in `built-ins/Object/getPrototypeOf`, the rest in Object/create, Number, JSON/parse, Function.

## Implementation Plan

Target structure: the static joins its siblings; no new module.

- `src/runtime/contracts/native-realm-catalog.ts`: `getPrototypeOf` joins `NATIVE_OBJECT_STATICS` (and so
  `HELD_OBJECT_STATICS`: the realm holds it as a value, `typeof` / `length` answer from the catalog row).
- `src/ir/program/dynamic-object-statics.ts`: a `getPrototypeOf` arm in `objectStatic`, the same `byKind` shape as
  `getOwnPropertyDescriptor`: an object or function asks the realm; `undefined` / `null` are ToObject's TypeError; a
  primitive answers its wrapper prototype (`heldPrototype`, reused from `dynamic-member-reads.ts`, narrowed to the
  `objects` it reads) or is the run-time abort where the realm lacks it.
- One realm callable `js.object.get-prototype-of(object) -> externref` (declaration in
  `ordinary-object-callables.ts`, manifest rows, backend row in `native-source-objects.ts`). Its body
  (`source-object-bodies.ts`) is one step of the existing heterogeneous walk, `buildBuiltinFunctionParentStep`
  (function objects through the kernel's `getPrototypeOf`, ordinary objects through their link), so no second
  [[GetPrototypeOf]] is written. A link the realm cannot name aborts.

- `tests/issue-7354-m-prototype-premise.test.ts`: the closed-world premise (no program obtains a built-in prototype
  it could not obtain before) holds, so its `Object.getPrototypeOf(1)` row moves from "refuses" to "ends at the
  run-time abort" (no wrapper prototype held).

Acceptance:

- the census files above pass or move to a later, named gap; no ES5 pass → not-pass on the measured subset;
- quality: no new helper duplicates an existing walk or kind split; the arm matches its siblings' shape.

## Result

Census of 253 files (the 53 ES5 files that name `getPrototypeOf` plus 200 random `built-ins/Object` files), branch
on main a9df2da8 against the 2026-12-08/09 main census, local, standalone, honest oracle: 41 compile errors and 9
failures now pass (some of the 9 may come from main's own progress between the two census heads), 2 compile errors
now fail at a run-time abort (the global object's link: `Object.getPrototypeOf(this)`; JSON's), 0 pass → not-pass.
`built-ins/Object/getPrototypeOf/15.2.3.2-2-28.js` stays a compile error (a function declared in a block).

Named gap: a primitive whose wrapper prototype the program never obtains (`Object.getPrototypeOf(0).constructor`
without `Number.prototype` or `new Number` in the source) is the run-time abort. Closing it means the requirement
analysis holds that wrapper prototype for the call, which reopens the #7354 M1 premise: left for its own issue.

Adversarial review (fresh context, 2026-12-09): FAIL on one blocker, the #7354 M1 premise test still expected the
refusal; fixed by moving the row to the run-time abort group (plus its stale `globalThis` row, a value since #7608,
replaced by `Object.getPrototypeOf(globalThis)`, which aborts). Coverage gap (primitive without a held wrapper
prototype) recorded above; two naming/doc nits fixed. No duplicate walk, arm matches its siblings.
