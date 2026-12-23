---
id: 8758
title: "Prepared: an array's `length` set to an object without its own `valueOf` is a wrong TypeError"
status: in-progress
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
sprint: current
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8199, 8200, 8751]
---

# #8758 — `list.length = {}`

## Problem

```js
const list = [1, 2, 3];
list.length = {}; // RangeError: Invalid array length
```

On the Prepared path (main 60e79b10b5, 2026-12-23) this is "TypeError: Cannot convert object to primitive value", and so
it is for a class instance, a Map, a Promise, an arguments object and a generator, through `Object.defineProperty` too.

ArraySetLength converts an object with a ToPrimitive of its own (`convert` in
`src/runtime/wasmgc/values/realm-array-length.ts`). It reads `valueOf` and `toString`. A realm holds these two methods of
`Object.prototype` only where the program names them, so the read ends at the root without an answer. The kernel's [[Get]]
says so (status 2, a miss at the incomplete root), but the conversion took it for an absent property.

## Implementation Plan

- `kernel-get-body.ts`: `kernelGetInto` keeps the status in a local where its caller asks for it; the number gets a name
  (`ROOT_MISS`).
- `realm-array-length.ts`: where the realm does not hold the root's `toString`, a miss of `toString` at the root is that
  method. Its text is "[object " and a tag, no number whatever the tag is, so the conversion answers NaN after the read of
  `@@toStringTag`, which a getter can observe. The root's `valueOf` answers the object, which goes on to `toString`, as
  the miss already does. A chain that does not end at the root keeps the TypeError.
- Not chosen: holding the two methods wherever a program can set a length. It would grow every such program, and the
  shared conversions decide from the source whether the root holds them.

## Acceptance criteria

- Correctness: the programs above, a null-prototype chain, an own `toString` that is not callable, and a tag getter agree
  with node. Programs that cannot set an array's length keep their bytes.
- Code quality: no second [[Get]] helper, no new local in the define, no list of object kinds.

## Not here

These abort by name, as on main: a Date and a RegExp, an array and an Error (the realm's own `toString` of each, which
the dispatcher cannot call), a function, and any object where the program itself names `Object.prototype.toString`.
