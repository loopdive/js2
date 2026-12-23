---
id: 8758
title: "Prepared: an array's `length` set to an object whose `toString` the realm does not hold is a wrong TypeError"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
sprint: current
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8199, 8200, 8751, 8783, 8784]
---

# #8758 — `list.length = {}`

## Problem

```js
const list = [1, 2, 3];
list.length = {}; // RangeError: Invalid array length
list.length = [2]; // sets the length to 2
```

On the Prepared path (main 60e79b10b5, 2026-12-23) both are "TypeError: Cannot convert object to primitive value", and so
are a class instance, a Map, a Promise, an arguments object and a generator, through `Object.defineProperty` too.

ArraySetLength converts an object with a ToPrimitive of its own (`convert` in
`src/runtime/wasmgc/values/realm-array-length.ts`). It reads `valueOf` and `toString`. The realm holds the methods of
`Object.prototype` and `Array.prototype` only where the program names them, so the read ends at the root without an
answer. The kernel's [[Get]] says so (status 2, a miss at the incomplete root), but the conversion took it for an absent
property.

## Implementation Plan

- `kernel-get-body.ts`: `kernelGetInto` keeps the status in a local where its caller asks for it; the number gets a name
  (`ROOT_MISS`).
- `realm-array-length.ts`: where the realm does not hold the root's `toString`, a miss of `toString` at the root aborts.
  A chain that does not end at the root keeps the TypeError. A missed `valueOf` goes on to `toString`, as the root's own
  does, whose answer is the object.
- The abort, not the answer. The first version took the miss for the root's `toString` and answered the RangeError, which
  is right for `{}`. The review found two programs where it is not: an array, whose own `toString` misses at the root in
  the same way, and a program that deleted the root's `toString` through `Object.getPrototypeOf({})`.
- Code quality: no second [[Get]] helper, no new local in the define.

## Acceptance criteria

- No object as a length has a wrong answer because the realm lacks a method: the programs above abort.
- The programs that agree with node today keep their answer, with one exception. A program that sets such a length and
  never looks at the error it catches was right by luck and aborts now.
- No test262 file that sets a length loses its pass.

## Result

2026-12-23, standalone, IR path, main d92547eaee against 9a08cd5213 (the later commits do not change what a program
answers):

- 428 test262 files that set a length: 417 pass before and after, and no file changes its verdict.
- Two reviews with fresh context. The first stopped the version that answered the RangeError; the second found no wrong
  answer left.

**2026-12-23, merged with main 97dabd64b6.** The merge queue found the row of a deleted root `toString` red. Since #8523
the realm holds the root's methods in a program with `delete Object.getPrototypeOf({}).toString`, so ArraySetLength calls
`%Object.prototype.valueOf%`, whose body was only the abort. Main has the fault without this change: `list.length =
{ toString() { return "2"; } }` aborts there after such a delete, and agreed with node before #8523. The method now has a
body that answers an ordinary object with itself (written for #8784, moved here). Both programs agree with node.

## Left for later issues

- #8783: the right answer for these objects.
- #8784: `Number({})` after `delete Object.getPrototypeOf({}).toString` is a wrong NaN on main too.
