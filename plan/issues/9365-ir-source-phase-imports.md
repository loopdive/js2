---
id: 9365
title: "Prepared path: import source x from"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: low
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: proposal
goal: ir-full-coverage
sprint: current
related: [9199, 9323, 9336]
---

# #9365 — Source phase imports

## Problem

The proposal "Source Phase Imports" adds the declaration `import source x from "m"`. TypeScript 5.9 parses it as the
start of `import x = …` and refuses the file. 14 test262 files need it or `%AbstractModuleSource%`.

## Implementation Plan

- `src/test262/source-phase-imports.ts`, a sibling of `import-attributes-line-break.ts`: rewrite the declaration before
  the analysis. A JavaScript module has no source object, so linking the declaration is a SyntaxError. The import of a
  name no module exports is one too, for the same module at the same place.
- `src/test262/prepared-importable-modules.ts`: a graph loads before it links, so an `import()` of a graph with an absent
  module rejects with that error even where another module does not link.
- `tests/test262-original-harness.ts`: the host object `$262` gets `AbstractModuleSource` for the tests that name it.
- Quality: no new phase in the IR; one function per question.

## Result

10 of the 14 files pass. In 8 of them the tested object is `%AbstractModuleSource%` itself. A program reaches it only
through the source of a module, and no JavaScript module has one, so it is written in the test host's `$262` and not in
the compiler: these files test the compiler's classes, not a feature a program can use.

Open: the 4 files that import `<module source>`, a module the host has to supply with a source object.

## Tests

`tests/issue-9365-source-phase-imports.test.ts`.
