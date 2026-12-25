---
id: 9323
title: "Prepared path: import.source() and import.defer()"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: proposal
goal: ir-full-coverage
sprint: current
related: [1315, 1512, 8894, 9089]
---

# #9323 — Import calls with a phase

## Problem

The proposals "Source Phase Imports" and "Deferred Module Evaluation" add `import.source(specifier)` and
`import.defer(specifier)`. Both pipelines refused every program that holds one, as an early error (#1315). 153 test262
files under `language/expressions/dynamic-import` fail for that alone (main 0bdbd0a569, 2026-12-25).

## Implementation Plan

- `src/shared/import-calls.ts`: the one description of an import call and its phase (`evaluation`, `defer`, `source`).
  The early errors, the module rules, the object flow and the checker's completion ask it.
- The early errors keep what the grammar forbids: `import.source` outside a call, no argument, a spread, `new`, an
  assignment. The rule for arguments was written twice, once per spelling, and becomes one.
- `src/ir/modules/dynamic-imports.ts` lists the calls of a source by phase, and each phase of a source gets its own
  shared function (`importCallHelper(source, phase)`). The request is the same: the specifier becomes a string, the
  options are read, and every throw rejects the promise.
- `import.source()` of a module of the program rejects with a SyntaxError, since a JavaScript module has no source
  object (GetModuleSource). It is not evaluated.
- `import.defer()` of a module of the program is the run-time abort until deferred namespace objects exist (next step).
- A module the program does not hold is a TypeError, as for `import()`.
- `src/checker/program-type-checker.ts`: TypeScript 5.9.3 fails an assertion when asked for the type of the
  `import.defer` of a call. The checker answers there as it does for `import`.
- The ordinary pipeline refuses both calls as before (`src/compiler/import-phase-refusal.ts`), which replaces two guards
  in its code generation.

Acceptance criteria: the files that need no deferred namespace pass; every negative file is still refused; one
description of an import call.

## Result

124 of the 153 files pass on the Prepared path. Of the other 29, 21 need a deferred namespace, 4 a module that awaits
behind an import, 4 `with (import.source(…))`. All 235 negative files of the two proposals are refused by the early
errors, all 154 valid ones pass them. Tests: `tests/issue-9323-import-phases.test.ts`, `tests/issue-1315.test.ts`,
`tests/issue-1512.test.ts`.
