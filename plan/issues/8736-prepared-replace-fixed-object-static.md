---
id: 8736
title: "Prepared: a program replaces a fixed static of `Object`"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
feasibility: medium
reasoning_effort: medium
horizon: m
sprint: Backlog
task_type: implementation
area: ir
language_feature: object-statics
goal: ir-full-coverage
related: [7580, 7739, 8370, 8507]
---

# #8736 -- a program replaces a fixed static of `Object`

## Problem

Where the realm can run a static of `Object`, it holds it fixed (#7580, `NativeRealmIntrinsic.fixed`): the direct call
`Object.keys(o)` reads no member, so a write or delete of the property on the global ends in the kernel's run-time abort
(`BUILTIN_FIXED_FLAG`). Every static that becomes native takes the abort with it. `Object.assign` (#8370),
`Object.values` and `Object.entries` (#8507) did, and programs that wrote them ran before.

Measured 2026-12-23 against node, `values` and `entries` on #8507's branch, `keys` on main a70f8de88f:

| Form | `values`, `entries` | `keys` |
| --- | --- | --- |
| `if (!Object.X) { Object.X = f; }` | runs, uses the built-in | the same |
| `if (typeof Object.X !== "function") { Object.X = f; }` | runs, uses the built-in | the same |
| `Object.X = Object.X \|\| f;` | aborts, although it writes the value the property holds | the same |
| `Object.X = f;` | aborts | the same |
| `var O = Object; O.X = f;` | answers as in node | the same |

## Direction

1. **First step:** a write of the value the property already holds is no replacement and must not abort. That covers
   `Object.X = Object.X || f`, the common polyfill form that writes.
2. **General solution:** the static is an ordinary writable property. The direct call folds only while the program writes
   no such name; once it does, the call reads the member and falls back to the value.

## Acceptance

- Each form of the table agrees with node, for one static with an own-key list and for `assign`, `values` and `entries`.
- A program that writes no static of `Object` keeps its bytes.
- One rule for every fixed static, no list of names.
