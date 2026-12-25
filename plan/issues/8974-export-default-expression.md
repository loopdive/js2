---
id: 8974
title: "`export default <expression>` is evaluated whether or not a module reads it, and may define functions"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: modules
goal: npm-library-support
sprint: current
horizon: s
es_edition: ES2015
related: [8093, 8722, 8906]
assignee: "ttraenkler/npm-corpus"
origin: "#8906's cause table (eventemitter3) and three lost top-level-await tests"
---

# #8974 — Every observable `export default <expression>`

## Problem

The Prepared path evaluated `export default <expression>` only where an importer reads it (#8093) or where it awaits
(#8722), and never one that defines a function or a class. It refused `export default (x) => x`, `export default await
new Promise(function …)` and, in eventemitter3's entry, `import E from "./index.js"; export default E`.

## Implementation Plan

- `src/ir/identity.ts`: the functions and classes in the expression belong to the module's init on the Prepared path, as
  those of any other statement do. (The ordinary pipeline keeps its `export-assignment` support unit.)
- `src/ir/modules/inert-default-export.ts` (moved out of `prepared-import-refusals.ts`): whether nobody can observe the
  evaluation. `declarationsReadAsValues` gives every other `export default` a home, so the module's init evaluates it; the
  refusal asks the same question for a module on an import cycle, which has none. This replaces
  `isModuleInitDefaultExport`.
- `lowerDefaultExport` stores the value as a dynamic store does, so that a closure becomes its function object.
- A function or arrow expression nobody reads stays left out, as before: its body may have no lowering, and a module on
  an import cycle has no home for it.
- `functionInstanceName`: an anonymous class expression is named `default` too (§16.2.3.7 step 1), and what TypeScript
  erases (`(function () {}) as any`) hides no name.
- Two older gaps in the rule moved here: `+1n` throws, so it is not inert; a `var` initialized after
  `export default x` counts as a write of `x`.

Code quality: one predicate, in a module of its own, for planning and refusal; no new arm in the lowering.

Acceptance: `tests/issue-8974-export-default-expression.test.ts` agrees with Node; no test262 module test is lost.

## Result

test262 on the IR path, 2026-12-24: the 364 files of `language/module-code`, `export`, `import` and `expressions/dynamic-import`
with an `export default` or an `import … from`: 210 pass, 197 on main `be2e654e7`, none lost. The three
`top-level-await/syntax/export-dflt-assign-expr-await-expr-*` tests that main had lost are among them.

Left: a default export of a module on or reached from an import cycle whose evaluation can be observed is refused, by name.
