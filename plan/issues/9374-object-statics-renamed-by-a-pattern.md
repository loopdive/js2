---
id: 9374
title: "Prepared path: Object.create with a function as prototype, called by names taken out of Object by a pattern"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [9007, 9353]
---

# #9374 — `var { getPrototypeOf: p } = Object`

## Problem

#9007 lets an object have a function as its prototype. A program gets the representation for it where its source shows the
need, among others where it uses `Object.create` as a value and names `getPrototypeOf` as a member. Bun writes the import
helper of its bundles with a pattern instead:

```js
var create = Object.create;
var { getPrototypeOf: protoOf, defineProperty: define } = Object;
```

The pattern was not seen, so a bundle that imports a CommonJS module exporting a function stopped with "Object.create with
a function prototype".

## Implementation Plan

`memberName` in `src/ir/objects/function-prototypes.ts` answers for an element of an object pattern too, by its key. Every
question of the survey goes through that helper, so no other code changes.

Acceptance criteria: both rows of the test print what Node prints on both memories; the proving programs keep
their bytes; no second list of names.

## Result

Both rows of `tests/issue-9374-renamed-object-statics.test.ts` pass on WasmGC and, run once by hand, on linear memory; both
stop without the change.
