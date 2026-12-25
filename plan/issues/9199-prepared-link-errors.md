---
id: 9199
title: "Prepared path: a program that cannot be linked is a SyntaxError of the resolution phase"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2025
goal: ir-full-coverage
sprint: current
related: [8894, 9014, 3506]
---

# #9199 — Link errors as a verdict

## Problem

Test262 has 33 files, proposals aside, whose program parses and cannot be linked (`negative: phase: resolution`): an
import names a binding no module provides or two do, a requested module has a syntax error, a JSON module holds no JSON.
On the Prepared path none of them could pass (CI row file of main 3c1422984, 2026-12-25). The refusal came from the
planning of the imports, which is no rejection by the frontend, and the report of a frontend rejection knew only the
phases `parse` and `early`. 11 of the files belong to ES2025 (import attributes, JSON modules).

## Implementation Plan

- `src/test262/prepared-module-linking.ts` says why a module cannot be linked: `moduleLinking`, which the modules loaded
  by `import()` (#8894) asked before under names of their own, and `linkError`, which walks what the entry requests.
  `prepared-importable-modules.ts` keeps only what stands for such a module.
- The strict entry asks `linkError` before anything is lowered and answers a frontend failure of the phase `resolution`.
  An entry with a syntax error of its own keeps the phase of that error.
- A requested module's early errors count only under `strictJsSyntax`, as those of a dependency are tolerated otherwise.
- `scripts/test262-prepared-request.mjs` accepts the phase `resolution`, and only for a file that expects it.
- `src/test262/import-attributes-line-break.ts`: `import "./x.js"⏎with {}` is valid and TypeScript's parser reads a
  `with` statement there. The break moves behind `with`, which keeps offsets and later lines.
- `scripts/test262-fixture-graph.mjs`: a fixture may import a test file that is not the entry
  (`instn-iee-err-circular-as.js`, the only file whose graph changes).

Acceptance criteria: the 33 files pass; no other module file changes its result; one description of "cannot be linked".

## Result

The 33 files pass. Tests: `tests/issue-9199-link-errors.test.ts`, `scripts/test262-prepared-frontend-report.test.mjs`.
