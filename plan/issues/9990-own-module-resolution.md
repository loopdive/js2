---
id: 9990
title: "Frontend: js2 finds imported files and reads tsconfig.json without the typescript package"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: frontend
language_feature: modules
es_edition: multi
goal: ir-full-coverage
related: [9863, 8896, 9382]
assignee: "ttraenkler/claude-typescript-parser"
origin: "Rest of step 4 of dropping the `typescript` dependency."
---

# #9990 — Module resolution without the package

## Problem

`src/resolve.ts` takes four functions of the `typescript` package: the search for an imported file, two that read a
`tsconfig.json`, and its access to the disk. They are the last use at run time beside the type checker, so the package has to be
loaded even for a program that needs no checker.

## Implementation Plan

- `scripts/import-typescript-syntax.mjs` cuts `resolveModuleName`, `readConfigFile` and `parseJsonConfigFileContent` out as well.
- The script took the name of a property for a function: in `const { build: build2 } = fields` it read `build` as TypeScript's
  build tool and would have brought all of it in. Repaired, the three functions cost 0.28 MB instead of 0.43 MB.
- The options of a project on disk (`src/checker/project-options.ts`) use the copy too.
- `ModuleResolver` reads `tsconfig.json` through the host it already has. It only wants `paths` and `baseUrl`, so the host lists
  no files, where the package's searched the whole project folder.

Acceptance: same answers as the package; `src/type-checker.ts` holds no module resolution and no reader of project files.

## Result

Compared with TypeScript 5.9.3 on 2026-12-27, tests in `tests/issue-9990-own-module-resolution.test.ts`:

| | Compared | Different |
| --- | --- | --- |
| Imports of 40,799 files (`node_modules`, npm corpus, this repository), with the lists of places tried | 140,524 | 0 |
| Options of `tsconfig*.json` files | 48 | 0 |

The copy has 1.37 MB, 1.10 MB before. Until the old compiler goes (#8896), the options of a project on disk still use TypeScript's `sys`.
