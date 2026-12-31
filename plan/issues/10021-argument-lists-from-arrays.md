---
id: 10021
title: "Copy the elements of an array into an argument list at once"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: function-apply
goal: npm-library-support
sprint: current
---

# #10021 — Copy the elements of an array into an argument list at once

## Problem

`f.apply(self, list)` and `Reflect.apply(f, self, list)` make an argument vector of `list` first (§7.3.19). For each
element the runtime calls the program's built-in caller with a boxed index and a vector that holds only this index, and
the caller reads the element. An array that is dense holds its elements in a sequence of the same type as the vector.

## Implementation Plan

- `buildArgumentListDefinition` (`builtin-caller-bodies.ts`) copies the elements of a dense array that has as many as
  the list needs, before the loop, which then has nothing left to do. No program code can run for them. Every other
  array-like, and an array with holes at its end, takes the loop as before.
- It reuses `requireDense` and `denseLocals`; the dense array types come from the realm's inventory, which now lists
  the arrays (`denseArrays`) instead of only one of their globals (`arrayCheckedKeys`).

Acceptance: same results for every kind of array-like, for getters on an array or on `Array.prototype`, and no shared
storage between the array and the callee's arguments.

## Result

Per operation in ns, one program, Node 25.9.0, main 106191a69 without and with the change (2026-12-27):

| | Node | before | after |
| --- | ---: | ---: | ---: |
| `f.apply(null, list)`, 2 elements | 9 | 60 | 36 |
| the same with 8 elements | 13 | 232 | 54 |
| `Reflect.apply(f, null, list)`, 2 elements | 9 | 55 | 30 |
| `String.fromCharCode.apply(null, list)`, 8 elements | 26 | 306 | 122 |
| `Math.max.apply(Math, list)`, 8 elements | 31 | 293 | 106 |
| `[].concat.apply([], list)`, 3 elements | 150 | 302 | 242 |

Calls with a spread and `replace` with a function build their lists the same way.

A Proxy as the list stops the program with the clear abort, on main too.
