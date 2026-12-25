---
id: 9430
title: "Prepared: globalThis.Map = function () { this.size = … } crashes in TypeScript's checker (Debug Failure)"
status: ready
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
language_feature: builtin-globals
goal: ir-full-coverage
related: [8762]
---

# #9430 — a constructor function stored over a built-in crashes the compiler

## Problem

Listed as still open in #8762 (done). Rechecked on main `2ccbcec4f1` (2026-12-25), Prepared path, standalone:

```js
function use() { return new Map().size; }
globalThis.Map = function () { this.size = 9; };
print(use());   // node: 9
```

The compile throws instead of answering or refusing:

```
IrProgramDriverInvariantError: Debug Failure. False expression.
    at transact (src/compiler/ir-program-driver.ts:68)
    at runIrProgramDriver (src/compiler/ir-program-driver.ts:36)
    at prepareIrProgramPresentation (src/compiler/ir-program-presentation.ts:987)
```

#8762 traced the assertion to TypeScript's `getConstructorDefinedThisAssignmentTypes`: the JS expando
`globalThis.Map = function` makes the checker treat the function as a constructor of the global `Map` symbol.

## Implementation Plan

To be written by the owner. Find the type query that reaches the checker for `new Map()` here and answer it through
`ctx.oracle` without asking the checker about the expando's constructor type, or refuse the program at select with a
named reason. A compiler crash is never an acceptable outcome.

Acceptance: the program equals node or is refused by name; no `Debug Failure` from any program that stores a function
over a built-in global (also `Set`, `Promise`, `Error`).
