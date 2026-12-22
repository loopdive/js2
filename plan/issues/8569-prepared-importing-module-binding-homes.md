---
id: 8569
title: "Prepared path: top-level bindings of a module that imports other modules"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
---

# Top-level bindings of an importing module

On the Prepared path only a module that imports nothing (a leaf) got homes for its untyped top-level `var`, `let`,
`const` and function values. An entry with `import { f } from "./dep.js"; var o = { x: 1 };` was refused:
`module binding o has no exact typed storage: not-direct`. Every test262 module test that imports a fixture met it,
because the harness starts with `var print = …`.

## Measured

Census of the 151 failing positive files under `language/module-code`, `language/import` and `language/export`
(without top-level await, `import defer` and source phase), real harness, main `fa8a250c62`, 2026-12-22:
38 stop at `module binding print has no exact typed storage`. It is the first refusal only; most have another behind it.

## Implementation Plan

- **Rule.** A module's prologue may create its bindings when no other module's code can read them earlier. Modules are
  evaluated after the modules they request (ECMA-262 §16.2.1.6.1.3), so that is every module which is on no import cycle
  and which no module on a cycle requests, directly or not. `ModuleExports.mayRunBeforeItsImports` already computes
  the complement. A leaf stays accepted: the early reads of one are refused by name (`prepared-import-refusals.ts`).
- **Where.** `ModuleExports.initializesBeforeItsReaders` in `src/ir/modules/module-export-resolution.ts` is the one
  answer. `irOwnedScriptVarHome` (values) and `declarationsReadAsValues` (function objects) ask it instead of each
  testing `isLeafModule`. The driver's resolved dependencies go into `createModuleExports`, no longer into both rules.
- **Entry exports.** An exported binding of an importing entry gets the same home (a sole source's already did). The
  export join (`ir-program-presentation.ts`) accepts the dynamic carrier for a binding the checker types a number, which
  is what a binding read before its initializer needs (`instn-named-bndng-var.js`).
- **Census.** `scripts/ir-census/prepared-census.mts` compiled a module test without its `_FIXTURE.js` files, unlike the
  CI worker. It now hands over the same static graph.
- **Not here.** Modules on a cycle need an instantiation phase before any evaluation (§16.2.1.7.3.1).

### Acceptance

- Bindings of an importing module answer as in Node: hoisting, function identity, nested `var`, diamond imports.
- A cycle, and a module reached from one, is refused by name as before.
- Quality: the reachability rule exists once; neither consumer takes the dependency map any more.
- A program with one source keeps its bytes: both rules answer for it as before.

## Result

Same census, same day, main `fa8a250c62` against this change:

| files | before | after |
|---|---|---|
| 151 failing positive files | 4 pass, 38 stop at `print` | 10 pass, 10 stop at `print` (all on an import cycle) |
| 33 passing positive files and 221 negative files | | no verdict changed |

The other 22 files that stopped at `print` now stop at their next gap: most of them read a namespace import as a value
(#8162), or export a class.
