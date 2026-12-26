---
id: 9750
title: "IR: the names of a JavaScript file's variables come from the binder's tables, not from the checker"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
complexity: S
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
language_feature: scopes
es_edition: multi
goal: ir-full-coverage
related: [9554, 9382, 4218]
depends_on: [9554]
assignee: "ttraenkler/claude-drop-typescript"
origin: "Project lead, 2026-12-25: drop the `typescript` dependency, in five steps. This is a part of the second."
---

# #9750 — the names of a JavaScript file's variables come from the binder's tables

## Problem

After #9554 the Prepared path takes the types of a JavaScript file's values from js2's own flow, but still asks
TypeScript's checker which declaration a name means. The checker finds that in the tables that TypeScript's binder leaves
at the nodes. The binder comes with the parser, which step 4 copies into the repository; the checker goes.

## Implementation Plan

- `src/checker/binder-names.ts` (new): `boundNames(checker)` answers `getSymbolAtLocation` and `resolveName` for the
  variables of JavaScript files. It walks from the name to the file over `locals`, `exports` and the names of function
  and class expressions. Everything else goes to the checker.
- `flowChecker` and `provenTypes` ask through it, so the object flow does, too.
- `src/checker/binder.ts` is not used: it has bindings of its own instead of `ts.Symbol`, which 168 places of the IR
  compare, and leaves with the legacy oracle.

### Acceptance criteria

- The same symbol as the checker's for variables in npm packages and test262's language files.
- The corpus programs compile to the same bytes.
- No analysis learns whom it asks.

## Result

Measured on 2026-12-26 on top of #9554 (5a9cc42c3), Node 22:

- 1,804 of 5,412 files of npm packages and 4,127 of 23,724 files under test262's `language`: every variable has the
  symbol the checker finds. Where the checker's `resolveName` answers one of the symbols it merges later, the new answer
  is the merged one, as `getSymbolAtLocation` always answers.
- All 529 `.js` programs of the corpus compile to the same bytes, and so does Acorn with a driver, in the same time.
- All 160 `.mjs` and `.cjs` files of those packages, under their own extension: the same symbols, too. A review with fresh
  context had found that `exports.Set = 1` in such a file was taken for a variable `Set`; that is fixed, with tests.
- A script that declares a function or class with the name of a built-in now uses its own (`function Set() { … } new Set()`,
  refused before), with tests.

## Not done

- Members (`Math.floor`), the outer names of imports and exports, the keys of patterns, labels, and `require`, `module`
  and `exports` still go to the checker, and so do globals and `arguments`.
- What the corpus still asks beyond that (222 programs, 2026-12-26): the types of annotations the compiler declares itself,
  signatures of declared functions and the types of library declarations.
- The next change is a table of the built-ins, for globals and their members.
