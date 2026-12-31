---
id: 9764
title: "A variable of a JavaScript file that starts as a function and later holds null or a number"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
related: [9554, 8391]
---

# #9764 — `var K = function () {}; K = null;` is refused

## Problem

```js
function make(n) { var K = function () { this.n = 7; }; if (n < 0) K = null; return K; }
// mutable binding 'K' (closure()->dynamic) has no slot representation in make
```

This worked before #9554. Since then the object flow types the values of a JavaScript file.

## Cause

A local that takes a value of another type is kept as a dynamic value. `storeRetypes`
(`src/ir/modules/heterogeneous-module-bindings.ts`) compares the type of the first value with that of each store. The flow
calls each object and each function `object`, and the oracle had no answer for that type, so the comparison found nothing.

## Implementation Plan

- `src/checker/oracle.ts`: the type `object` is some object or a function, a union of the two, which both oracles
  answer.
- `storeRetypes` compares the sets of what both may be. A function literal and the literal of a regular expression say
  which one they are, because the flow has no type for a function yet. `null` is always another type: it shares the tag of an object, but has no object's slot.

## Acceptance criteria

- 16 kinds of values, each replaced by each other one, in six forms (a local, a local without a first value, one that a
  closure writes, a module's variable, a parameter, a loop): what compiled before #9554 compiles and runs.
- The bytes of the JavaScript corpus stay the same.
- No second list of types beside the oracle's facts.

## Result

All 240 pairs in each form work but one, an object replaced by a regular expression in a local, which failed before #9554
too. An object of values replaced by `null` failed before as well and works now; one with a
method (`{ a: 1, g() {} }`) replaced by another type still stops at run time, as before. All 529 `.js` programs of the corpus have the same
bytes, and so had about 100 TypeScript programs of the review, many with a declared `object`. Tests: `tests/issue-9764-retyped-javascript-variables.test.ts`.
