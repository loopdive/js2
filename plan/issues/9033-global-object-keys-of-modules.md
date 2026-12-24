---
id: 9033
title: "Properties created through globalThis in programs of several modules"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: global-object
es_edition: ES2020
goal: correctness
related: [8143, 8414, 8718, 9014, 8762]
---

# Properties created through `globalThis` in programs of several modules

Two gaps on the Prepared path:

1. A program of several modules aborted at run time as soon as it touched a key of `globalThis` that no built-in has:
   `globalThis.v = 1` in one module, `globalThis.v` in another, or `const g = globalThis; g.v`. Only a program with one
   source at startup planned the keys of its global object (`scriptVarProperties`).
2. The bare name of such a property was refused, in a program of one source as well: `globalThis.v = 5; v` answered
   `identifier "v" is not in scope`. That is how polyfills and test setups are used.

## Implementation Plan

- **One plan for all modules.** A module declares no property of the global object, so nothing of the plan depends on
  which module is first. `scriptVarProperties` takes the sources that run at startup (`startup`) in place of the one
  `script`; `programDynamicContracts` asks it for a program of modules too. Several Scripts stay without a plan.
- **Bare names.** A key that a source writes through `globalThis` joins the names a write creates (`implicit`), so a name
  nothing binds reads the property, and a ReferenceError answers while it is absent. The writes come from the existing
  `memberWrites`; `isExpandoSymbol` knows the symbol TypeScript declares for `globalThis.v = …`.
- Not in it: `Object.keys(globalThis)`, a built-in read through an alias (`g.Array`), indirect `eval` in a program of
  several modules, functions of a module without top-level code read as values.

### Acceptance

- The probe programs answer as Node 25 does; no test262 file that spells `globalThis` is lost.
- Programs outside the two gaps keep their bytes.
- Code quality: no second walk over the sources and no second list of the calls that define a key.
