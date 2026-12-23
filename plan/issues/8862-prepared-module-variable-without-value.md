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

- `IrModuleInitPlan.storesUndefined` (`src/ir/program/startup.ts`): the source owns a dynamic global. `hasStartupWork`,
  the one rule the plan, its check and the presentation ask, counts it. The producer prepares the globals before the
  plans, so it reads the fact from them.
- `lowerUninitializedVar` (`src/ir/from-ast.ts`): the module condition goes; its two `let` arms share one test.

### Acceptance

- `var` and `let` without a value read `undefined` in functions, before and after a write, also in an imported module.
- Reads in the temporal dead zone still throw.
- Quality: no new arm; the `let` conditions are written once.
- Only modules of declarations with a dynamic variable change their bytes.

## Result

- The programs above agree with Node. One pays 24 bytes for the start function.
- **Still open:** a typed `var n: number;` reads as 0, not `undefined`, as on main. In a TypeScript file `let n;` stays
  refused. The Prepared WASI path has no dynamic variables: it refuses such a module, as on main.
- The globals are prepared earlier, so a program refused for two reasons can now name the binding instead of the
  function.

## Review

A fresh-context review (2026-12-23, about 130 programs against main) found that the first version counted typed variables
too, so WASI refused modules main compiles, and that the two `let` arms repeated their conditions. Both are changed. On
standalone it found no wrong answer and no regression.

A second fresh review of the changed version (about 220 programs) found no program that main compiles correctly and the
branch refuses or answers wrongly; two sentences were corrected. Not taken: a check of `storesUndefined` against the
globals, because the one producer derives it from those globals and the tests catch its loss.
