---
id: 10031
title: "Call a built-in method held in a variable directly"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: function-call
goal: npm-library-support
sprint: current
---

# #10031 — Call a built-in method held in a variable directly

## Problem

npm packages keep built-ins in variables: `var hasOwn = Object.prototype.hasOwnProperty; hasOwn.call(object, key)`,
`var toString = {}.toString`, `var isArray = Array.isArray`. A method call `list.slice(1)` tests at the site, or in a
function the program shares, whether the callee is the built-in, and runs its algorithm. A call through a value does
not know which built-in to test: it goes to the dispatcher, which makes an argument vector and calls the realm's
built-in caller, one function that compares the callee with every built-in that the program holds as a value.

## Implementation Plan

- `src/ir/analysis/borrowed-methods.ts` (new, syntax only): the method name a variable takes in its file. It is a
  guess about the callee, never a proof. `borrowed-array-methods.ts` (#9345) asked the same of a program's Array
  methods, so it now uses the new module's two questions (`methodTaken`, `methodRead`).
- The front end puts the name on the call as a hint, through the existing field for source methods
  (`prototypeMethod`, `builtinCandidate`).
- The legalization (`dynamic-prototype-methods.ts`) calls a shared function for it, `__borrowed:<arguments>:<name>`:
  the family of `__call:…` (#9600) with one more access, and the same body (`methodCallByName`), but for a `this` that
  may be any value. That body tests the callee's identity and leaves any other callee to the dispatcher.
  `Function.prototype.call` keeps its own test at the site.
- Without a built-in of that name among the program's values, nothing changes.

Acceptance: same results as Node for each kind of receiver, for wrong guesses, and for a replaced `call`; no new copy
of an algorithm's lowering; the sample calls of the npm corpus get faster on average and none slower.
