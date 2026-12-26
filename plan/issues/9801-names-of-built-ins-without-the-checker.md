---
id: 9801
title: "Names of built-ins in JavaScript files come from the library's declaration files, not from TypeScript's checker"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: checker
goal: ir-full-coverage
sprint: current
related: [9554, 9750]
---

# #9801 — Names of built-ins without the checker

## Problem

#9750 finds what a name in a JavaScript file means in the binder's tables, as far as the file declares it. For a built-in
such as `Math`, and for a global of another script, it still asks the checker. Measured on 2026-12-26 over the 529
JavaScript programs of `prepared-proving-programs.ts`: these names are the largest group of the questions left.

## Implementation Plan

- New `src/checker/global-names.ts`: `globalNames(program)` looks a name up in the tables of the program's scripts and
  declaration files, the ones the checker merges into its globals.
- `boundNames` takes the program and asks it before the checker. What no file declares stays with the checker:
  `arguments`, `undefined`, `globalThis`, and `require`, `module` and `exports` of a CommonJS file.
- `flowChecker` and `provenTypes` take the program, too, so one place gets its checker.

## Acceptance

- Each answer is the symbol that the checker gives. No change in emitted bytes.

## Result

Measured on 2026-12-26: the 14,954 answers that the table gave for all proving programs are the checker's own symbols. The
529 JavaScript programs keep their bytes.

Still asked of the checker for JavaScript files: what `Object` and `Promise` are declared as, the signatures of the
library's functions, and error messages.
