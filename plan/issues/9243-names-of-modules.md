---
id: 9243
title: "Three gaps with names of modules on the Prepared path"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: modules
goal: ir-full-coverage
sprint: current
es_edition: ES2015
related: [7685, 8162, 8569, 9042, 9090]
---

# #9243 - Three gaps with names of modules on the Prepared path

## Problem

Measured with the census on the head of PR 8955 (5bd4054ab8), 2026-12-25. Three ES2015 files of
`language/module-code` do not pass on the Prepared path (`TEST262_COMPILER_PATH=ir`), each for a reason of its own:

| file | reason |
| --- | --- |
| `namespace/internals/own-property-keys-binding-types.js` | a variable that the entry forwards (`export * from`, `export { x } from`) and that holds a dynamic value has no storage |
| `instn-iee-bndng-gen.js` | a name that only a module with a direct eval declares does not count as unbound in the other modules |
| `namespace/internals/define-own-property.js` | `Reflect.defineProperty(ns, "x", { value: 123 })` throws instead of answering `false` |

## Implementation Plan

- `src/ir/modules/module-binding-script-var-home.ts`: importers already read the slot of the module that declares a
  variable (#8569), whoever forwards it. The test that the entry forwards nothing (`entryExportsOnlyLocalBindings`)
  goes; the entry's own variables keep their exports.
- `src/ir/realm/builtin-global-binding.ts`, `unboundGlobal`: a module's names are visible in that module and in the
  texts of its direct evals, which are sources that are no modules (as a Script, which stays refused). They no longer
  hide a name in another module.
- `src/ir/program/descriptor-compatibility.ts`: an export of a namespace object reads as a writable data property,
  so a change of its value counts as allowed. In a program with a namespace object (`ProgramObjects.moduleNamespaces`)
  a property counts as writable only where it also takes the value it has (`takesOwnValue`): an export refuses every
  write. The write changes nothing on any other object, and needs no new runtime function.

Quality: no second copy of the descriptor rules; `allowsChange` takes the one question that differs as a parameter.

Acceptance: the three files pass, no other file of `language/module-code`, `Reflect/defineProperty` or
`Object/defineProperty` is lost, and programs without modules compile to the same bytes.

## Result

The three files pass. A forwarded variable is not among the exports of the Wasm module, as a forwarded number was not
before this change: only code inside the module graph reads it (#9256). A direct eval inside a module is still not lowered.
