---
id: 9429
title: "Prepared: Math.PI beside globalThis.Math = {…} stops at run time"
status: ready
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: low
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
language_feature: builtin-globals
goal: ir-full-coverage
related: [8762, 9304]
---

# #9429 — a Math constant beside a replaced Math

## Problem

Listed as still open in #8762 (done). Rechecked on main `2ccbcec4f1` (2026-12-25), Prepared path, standalone,
Node 22.23.5:

```js
var pi = Math.PI;               // still the built-in Math
globalThis.Math = { PI: 3 };
print(pi > 3);                  // node: true
print(Math.PI);                 // node: 3
```

Here the program stops with `RuntimeError: unreachable` before the first print. The same with the read inside a
function (`function f() { return Math.PI; }`, called before and after the store).

PR 9193 (#9304) fixed a regression of the same shape on its own branch only; main is unchanged.

## Implementation Plan

To be written by the owner. The constant fold of `Math.PI` must not apply where `Math` is live (#8762's
`builtinGlobalFacts`), or the read must go to the global object's property as the other reads of a live name do.

Acceptance: both programs equal node; a program that never writes `Math` keeps its folded constants (byte-identical).
