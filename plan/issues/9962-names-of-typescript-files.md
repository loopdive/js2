---
id: 9962
title: "js2 knows what the names of a TypeScript file mean once its types are gone"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir, frontend
goal: ir-full-coverage
sprint: current
related: [9018, 9554, 9750, 9910]
---

# #9962 — Names of TypeScript files from the binder's tables

## Problem

`binder-names.ts` (#9750) finds what a name means without a question to TypeScript's checker, but only in files whose name
ends in `.js`. The entry that connects a program with JavaScript (`__js2b_entry.ts`) is a TypeScript file whose types js2
takes out itself, so TypeScript answered for all of its names.

Measured on 47 small programs with that entry (2026-12-27, head of #9910): 122,579 questions about a name reached
TypeScript, nearly all from that file. Import and export specifiers of any file were left to TypeScript as well.

## Implementation Plan

- `src/checker/binder-names.ts` asks for the mark that the parser gives a JavaScript file, and `withoutTypeHints` one that it
  made of a TypeScript file, not for the file's name.
- It answers for `import { a as b }` (the specifier's own symbol) and for `export { a as b }` without a module (what `a`
  means in the file) too.
- Types gone, a file can still hold enums and namespaces: code in them sees the members of all their declarations first.
- The types of such a file stay with TypeScript for now (`isInJavaScriptFile` in `flow-checker.ts`): with js2's flow, a
  parameter that a closure writes is a dynamic value on the Prepared entry, and nine kinds of functions that compile now
  were refused there: `s = s + x; x--` in an arrow function, `r = v` after `v = lo`, sums over the result of `Promise.all`.
- Acceptance: the same symbols as TypeScript's, the same bytes.

## Result

Compared with TypeScript's checker on 2026-12-27: about 400,000 answers for public compiles, the corpus and js2's own
source, all the same symbols; 70 public compiles and 805 programs of the corpus have the same bytes.
