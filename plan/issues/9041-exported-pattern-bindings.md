---
id: 9041
title: "exports whose binding a pattern, a loop head or a nested `var` declares"
status: done
assignee: ttraenkler/npm-corpus
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [7953, 8825, 9034]
origin: "axios on the Prepared path"
---

# #9041 — `const { a, b } = x; export { a, b }`

## Problem

An export names a binding of its module. The Prepared path planned export targets only for the plain identifiers of
top-level variable statements, and refused every other export. axios destructures its default export and re-exports the
names, so it did not compile.

## Implementation Plan

- `src/ir/modules/module-init-plan.ts`, `localExportTargets`: take the targets from `moduleBindingDeclarationOrder`, the
  list that already numbers the module's globals (pattern leaves, loop heads, nested and repeated `var`s included). Its
  own second count of the declarations goes.
- `prepared-select-refusals.ts` asks it with the Prepared path's binding model.
- `ir-program-presentation.ts` captures its export witnesses over the same list, so the entry's own pattern exports join.
  Before, they were left out of the module's exports without a word.

Code quality: one numbering of the declarations instead of two.

Acceptance: `tests/issue-9041-exported-patterns.test.ts` agrees with Node.

## Result

All programs agree with Node, live bindings and namespace objects included.
