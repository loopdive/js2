---
id: 8862
title: "Prepared path: a module's top-level variable without a value"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: modules
goal: node-compatibility
sprint: current
related: [7354, 8805]
assignee: "ttraenkler/modvar"
---

# A module's top-level variable without a value

In an ES module on the Prepared path (standalone):

- `var Q; function f() { return Q === undefined; }` answered `false`, and `Q === null` answered `true`.
- `let x;` was refused ("Phase 1 requires an initializer"). A Script accepts it.

## Implementation Plan

### Cause

A dynamic global starts as a null `externref`. The module-init stores `undefined` into it first
(`legalizeDynamicGlobals`), but `hasStartupWork` asked only for evaluations and live seeds, so the init of a module of
declarations never ran. Any top-level statement or function value beside the `var` hid this.

The `let` arm of `lowerUninitializedVar` left modules out. Without that condition a lone `let x;` gives the same wrong
answer, so the two are one fix.

### Target structure

- `hasStartupWork` (`src/ir/program/startup.ts`), the one rule the plan, its check and the presentation ask: a binding
  with a global of its own is startup work.
- `lowerUninitializedVar` (`src/ir/from-ast.ts`): the module condition goes; no new arm.

### Acceptance

- `var` and `let` without a value read `undefined` in functions, before and after a write, also in an imported module.
- Reads in the temporal dead zone still throw.
- Quality: no new branch; fewer conditions than before.
- Only modules of declarations change their bytes.

## Result

- The programs above agree with Node. One pays 24 bytes for the start function.
- **Still open:** an exported variable without a type (`export let L;`) aborts at run time when it is read back, as
  `export let L = null` does on main. In a TypeScript file `let n;` stays refused.
