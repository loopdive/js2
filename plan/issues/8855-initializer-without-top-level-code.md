---
id: 8855
title: "Prepared path: a module of functions alone has no initializer to make its function values or the built-in caller"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: ir
language_feature: function-values
goal: ir-full-coverage
sprint: current
parent: 7557
related: [8347, 8720, 8820, 7354]
loc-budget-allow:
  - src/ir/prepared-program/program-source.ts
  - src/ir/identity.ts
---

# A module without top-level code still has work at startup

## Problem

`export function run() { return 'banana'.replace(/a/g, function () { return 'xy'; }).length; }` crashes the compiler:
"physical module construction failed: Cannot read properties of undefined (reading 'vector')". With `var q = [1]` in the
module it compiles.

The replacer's argument list is read through the realm's built-in caller, a closure that module-init installs. A source
without top-level code has no module-init. The same hole has three more forms, measured on main fb4884f5f5, 2026-12-23,
each in a module of functions alone:

| Program | main | this change |
|---|---|---|
| function replacement, `o.g(...a)`, `Reflect.apply`, `Reflect.construct` | compiler crash | right |
| `JSON.parse`, `new P()` with `P.prototype` | refused ("needs runtime function materialization") | right |
| `f.call`, `f.apply`, `f.bind`, `[…].map(String)` | run-time abort | right |
| a declaration read as a value (`x.replace(r, g)`, also imported) | refused, or an abort body ("g is not in scope") | right |
| `var x;` beside such a declaration | **wrong answer**: `g` is `null` | right |

In the last row module-init exists, but the plan calls it only for statements that evaluate something.

## Implementation Plan

- `src/ir/prepared-program/startup-prologues.ts` (new): which sources' initializers have a prologue, read from the
  contracts the lowering of that prologue already reads (`declarationValues`, `realmBuiltinCaller`).
- `buildIrUnitInventory` gives a source on the option `initializedWithoutCode` its module-init unit, the third fallback
  of the existing anchor.
- `prepareIrProgramSources` reads the facts with a unit in every source without code, then once more without those that
  have no prologue. So a program that needs none keeps its bytes.
- `IrModuleInitPlan.prologue` makes `hasStartupWork` true, the one place that decides whether an initializer runs.
- Removed: the refusal "read as a value is in a module that runs no top-level code", which cannot happen any more.

Acceptance: the table's rows answer as Node does; a program with none of them compiles to the same bytes. Quality: one
module decides, and no consumer (`replace`, spread, `Reflect`) knows about the missing initializer.

## Result

- `scripts/prepared-byte-identity.mts`: 798 of 805 outcomes are main's; the other 7 were the removed refusal and now
  compile (2026-12-23, base fb4884f5f5).
- Compile time of 800 numeric functions without top-level code, 5 runs in 2 processes each: median 6.3 s on main, 7.0 s
  here (the facts are read twice; the noise is of that order). A program whose sources all run code is not touched.
- Left: `runsTopLevelCode` of `programFacts` (#8820) is now always true. Its argument sits in
  `source-dynamic-contracts.ts`, which takes no new PR at the moment; it goes with the next change there. PR 8663 (#8720)
  answers the same programs with an abort body and is not needed for them any more.
- Left: a class in a module without top-level code is refused by its TDZ (#7842), as it is with top-level code.
